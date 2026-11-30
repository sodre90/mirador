import { CString, dlopen, FFIType, read } from "bun:ffi";
import { closeSync, constants as fsConstants, openSync, readdirSync, writeSync } from "node:fs";
import { lstat, mkdir, readdir, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { dirname, join, relative, sep } from "node:path";

const { ENOENT, EEXIST, EISDIR, EPERM, ENOTDIR, ELOOP } = osConstants.errno;
const O_CLOEXEC = process.platform === "darwin" ? 0x1000000 : 0x80000;
const AT_REMOVEDIR = process.platform === "darwin" ? 0x0080 : 0x0200;
const OPEN_DIR_NOFOLLOW = fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW | O_CLOEXEC;
const CREATE_FILE_NOFOLLOW = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW | O_CLOEXEC;
/** Byte offset of `d_name` in Darwin's 64-bit `struct dirent` (d_ino[8], d_seekoff[8], d_reclen[2], d_namlen[2], d_type[1]). */
const DARWIN_DIRENT_NAME_OFFSET = 21;

const cstr = (text: string) => Buffer.from(`${text}\0`, "utf8");

interface PosixAt {
  openat(dirfd: number, path: Buffer, flags: number, mode: number): number;
  mkdirat(dirfd: number, path: Buffer, mode: number): number;
  unlinkat(dirfd: number, path: Buffer, flags: number): number;
  symlinkat(target: Buffer, dirfd: number, linkpath: Buffer): number;
  errno(): number;
  listDir(fd: number): string[];
}

function loadPosixAt(): PosixAt {
  if (process.platform === "darwin") {
    const readdirSym = process.arch === "x64" ? "readdir$INODE64" : "readdir";
    const { symbols } = dlopen("libSystem.B.dylib", {
      // __openat is the non-variadic syscall stub; openat() is variadic and reads mode from the stack on arm64.
      __openat: { args: [FFIType.i32, FFIType.cstring, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      mkdirat: { args: [FFIType.i32, FFIType.cstring, FFIType.u32], returns: FFIType.i32 },
      unlinkat: { args: [FFIType.i32, FFIType.cstring, FFIType.i32], returns: FFIType.i32 },
      symlinkat: { args: [FFIType.cstring, FFIType.i32, FFIType.cstring], returns: FFIType.i32 },
      __error: { args: [], returns: FFIType.ptr },
      dup: { args: [FFIType.i32], returns: FFIType.i32 },
      fdopendir: { args: [FFIType.i32], returns: FFIType.ptr },
      [readdirSym]: { args: [FFIType.ptr], returns: FFIType.ptr },
      closedir: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const readEntry = symbols[readdirSym] as (dirp: ReturnType<typeof symbols.fdopendir>) => ReturnType<typeof symbols.fdopendir>;
    return {
      openat: (dirfd, path, flags, mode) => symbols.__openat(dirfd, path, flags, mode),
      mkdirat: (dirfd, path, mode) => symbols.mkdirat(dirfd, path, mode),
      unlinkat: (dirfd, path, flags) => symbols.unlinkat(dirfd, path, flags),
      symlinkat: (target, dirfd, linkpath) => symbols.symlinkat(target, dirfd, linkpath),
      errno: () => read.i32(symbols.__error()!, 0),
      listDir(fd) {
        const dupFd = symbols.dup(fd);
        if (dupFd < 0) throw new Error(`dup failed (errno ${read.i32(symbols.__error()!, 0)})`);
        const dirp = symbols.fdopendir(dupFd);
        if (!dirp) {
          closeSync(dupFd);
          throw new Error(`fdopendir failed (errno ${read.i32(symbols.__error()!, 0)})`);
        }
        try {
          const names: string[] = [];
          for (let ent = readEntry(dirp); ent; ent = readEntry(dirp)) {
            const name = new CString(ent, DARWIN_DIRENT_NAME_OFFSET).toString();
            if (name !== "." && name !== "..") names.push(name);
          }
          return names;
        } finally {
          symbols.closedir(dirp);
        }
      },
    };
  }
  const { symbols } = dlopen("libc.so.6", {
    openat: { args: [FFIType.i32, FFIType.cstring, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    mkdirat: { args: [FFIType.i32, FFIType.cstring, FFIType.u32], returns: FFIType.i32 },
    unlinkat: { args: [FFIType.i32, FFIType.cstring, FFIType.i32], returns: FFIType.i32 },
    symlinkat: { args: [FFIType.cstring, FFIType.i32, FFIType.cstring], returns: FFIType.i32 },
    __errno_location: { args: [], returns: FFIType.ptr },
  });
  return {
    openat: (dirfd, path, flags, mode) => symbols.openat(dirfd, path, flags, mode),
    mkdirat: (dirfd, path, mode) => symbols.mkdirat(dirfd, path, mode),
    unlinkat: (dirfd, path, flags) => symbols.unlinkat(dirfd, path, flags),
    symlinkat: (target, dirfd, linkpath) => symbols.symlinkat(target, dirfd, linkpath),
    errno: () => read.i32(symbols.__errno_location()!, 0),
    listDir: (fd) => readdirSync(`/proc/self/fd/${fd}`),
  };
}

let cachedPosix: PosixAt | undefined;
const posix = () => (cachedPosix ??= loadPosixAt());

/**
 * Writes, symlinks and deletes files inside a workspace folder without ever following a symlink on any parent segment
 * or at the target itself. On POSIX every step walks open directory descriptors via `*at` syscalls so a concurrent
 * sandbox VM swapping a file or parent folder for a link cannot redirect a write or delete outside the workspace.
 */
export interface WorkspaceWriter {
  writeFile(relativePath: string, bytes: Uint8Array, mode: number): Promise<void>;
  writeSymlink(relativePath: string, target: string): Promise<void>;
  deleteFile(relativePath: string): Promise<void>;
  close(): void;
}

export function openWorkspaceWriter(root: string): WorkspaceWriter {
  if (process.platform === "win32") return new PathWorkspaceWriter(root);
  return new PosixWorkspaceWriter(root);
}

class PosixWorkspaceWriter implements WorkspaceWriter {
  private readonly rootFd: number;
  private closed = false;

  constructor(private readonly root: string) {
    this.rootFd = openSync(root, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | O_CLOEXEC);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.rootFd);
  }

  async writeFile(relativePath: string, bytes: Uint8Array, mode: number) {
    const parts = relativePath.split("/").filter(Boolean);
    const leaf = parts.at(-1)!;
    const parentFd = this.ensureParentDir(parts.slice(0, -1));
    try {
      this.removeEntryAt(parentFd, leaf);
      const fd = posix().openat(parentFd, cstr(leaf), CREATE_FILE_NOFOLLOW, mode);
      if (fd < 0) throw new Error(`Refused to write ${relativePath} in ${this.root} (errno ${posix().errno()})`);
      try {
        let offset = 0;
        while (offset < bytes.byteLength) offset += writeSync(fd, bytes, offset, bytes.byteLength - offset);
      } finally {
        closeSync(fd);
      }
    } finally {
      if (parentFd !== this.rootFd) closeSync(parentFd);
    }
  }

  async writeSymlink(relativePath: string, target: string) {
    const parts = relativePath.split("/").filter(Boolean);
    const leaf = parts.at(-1)!;
    const parentFd = this.ensureParentDir(parts.slice(0, -1));
    try {
      this.removeEntryAt(parentFd, leaf);
      if (posix().symlinkat(cstr(target), parentFd, cstr(leaf)) < 0) {
        throw new Error(`Refused to create link ${relativePath} in ${this.root} (errno ${posix().errno()})`);
      }
    } finally {
      if (parentFd !== this.rootFd) closeSync(parentFd);
    }
  }

  async deleteFile(relativePath: string) {
    const parts = relativePath.split("/").filter(Boolean);
    const leaf = parts.at(-1)!;
    const parents = parts.slice(0, -1);
    const opened: { parentFd: number; name: string; fd: number; closed: boolean }[] = [];
    let current = this.rootFd;
    try {
      for (const name of parents) {
        const fd = posix().openat(current, cstr(name), OPEN_DIR_NOFOLLOW, 0);
        if (fd < 0) return;
        opened.push({ parentFd: current, name, fd, closed: false });
        current = fd;
      }
      const unlinked = posix().unlinkat(current, cstr(leaf), 0);
      if (unlinked < 0) {
        const err = posix().errno();
        if (err !== ENOENT && err !== EISDIR && err !== EPERM) {
          throw new Error(`Refused to delete ${relativePath} in ${this.root} (errno ${err})`);
        }
      }
      for (const step of opened.toReversed()) {
        closeSync(step.fd);
        step.closed = true;
        if (posix().unlinkat(step.parentFd, cstr(step.name), AT_REMOVEDIR) < 0) break;
      }
    } finally {
      for (const step of opened) if (!step.closed) closeSync(step.fd);
    }
  }

  private ensureParentDir(segments: string[]): number {
    let current = this.rootFd;
    for (const name of segments) {
      const encoded = cstr(name);
      let fd = posix().openat(current, encoded, OPEN_DIR_NOFOLLOW, 0);
      if (fd < 0) {
        const err = posix().errno();
        if (err === ENOTDIR || err === ELOOP) {
          if (posix().unlinkat(current, encoded, 0) < 0 && posix().errno() !== ENOENT) {
            if (current !== this.rootFd) closeSync(current);
            throw new Error(`Refused to clear ${name} in ${this.root} (errno ${posix().errno()})`);
          }
        } else if (err !== ENOENT) {
          if (current !== this.rootFd) closeSync(current);
          throw new Error(`Refused to open folder ${name} in ${this.root} (errno ${err})`);
        }
        if (posix().mkdirat(current, encoded, 0o777) < 0 && posix().errno() !== EEXIST) {
          if (current !== this.rootFd) closeSync(current);
          throw new Error(`Refused to create folder ${name} in ${this.root} (errno ${posix().errno()})`);
        }
        fd = posix().openat(current, encoded, OPEN_DIR_NOFOLLOW, 0);
        if (fd < 0) {
          const retryErr = posix().errno();
          if (current !== this.rootFd) closeSync(current);
          throw new Error(`Refused to open folder ${name} in ${this.root} (errno ${retryErr})`);
        }
      }
      if (current !== this.rootFd) closeSync(current);
      current = fd;
    }
    return current;
  }

  private removeEntryAt(dirfd: number, name: string) {
    const encoded = cstr(name);
    if (posix().unlinkat(dirfd, encoded, 0) === 0) return;
    const err = posix().errno();
    if (err === ENOENT) return;
    if (err !== EISDIR && err !== EPERM) throw new Error(`Refused to remove ${name} in ${this.root} (errno ${err})`);
    const subFd = posix().openat(dirfd, encoded, OPEN_DIR_NOFOLLOW, 0);
    if (subFd < 0) {
      const openErr = posix().errno();
      if (openErr === ENOENT) return;
      if (openErr === ENOTDIR || openErr === ELOOP) {
        if (posix().unlinkat(dirfd, encoded, 0) === 0 || posix().errno() === ENOENT) return;
      }
      throw new Error(`Refused to remove folder ${name} in ${this.root} (errno ${openErr})`);
    }
    try {
      for (const child of posix().listDir(subFd)) this.removeEntryAt(subFd, child);
    } finally {
      closeSync(subFd);
    }
    if (posix().unlinkat(dirfd, encoded, AT_REMOVEDIR) < 0 && posix().errno() !== ENOENT) {
      throw new Error(`Refused to remove folder ${name} in ${this.root} (errno ${posix().errno()})`);
    }
  }
}

/** Windows fallback: no sandbox VM runs on Windows, and `flag: "wx"` still guards against replacing an existing file. */
class PathWorkspaceWriter implements WorkspaceWriter {
  constructor(private readonly root: string) {}

  close() {}

  async writeFile(relativePath: string, bytes: Uint8Array, mode: number) {
    const full = join(this.root, relativePath);
    await this.makeFoldersUpTo(dirname(full));
    await rm(full, { recursive: true, force: true });
    await writeFile(full, bytes, { flag: "wx", mode });
  }

  async writeSymlink(relativePath: string, target: string) {
    const full = join(this.root, relativePath);
    await this.makeFoldersUpTo(dirname(full));
    await rm(full, { recursive: true, force: true });
    await symlink(target, full);
  }

  async deleteFile(relativePath: string) {
    const full = join(this.root, relativePath);
    await rm(full, { force: true });
    for (let directory = dirname(full); directory !== this.root && directory.startsWith(this.root); directory = dirname(directory)) {
      if ((await readdir(directory).catch(() => [""])).length > 0) return;
      await rmdir(directory).catch(() => {});
    }
  }

  private async makeFoldersUpTo(folder: string) {
    let at = this.root;
    for (const name of relative(this.root, folder).split(sep).filter(Boolean)) {
      at = join(at, name);
      const found = await lstat(at).catch(() => null);
      if (found?.isDirectory()) continue;
      if (found) await rm(at, { force: true });
      await mkdir(at);
    }
  }
}
