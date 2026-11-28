import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { SANDBOX_FILE } from "../../shared/sandbox.ts";
import { SANDBOX_FILE_MOST, sandboxFileIn, type SandboxFileRead } from "../../shared/sandbox-file.ts";

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/**
 * What a workspace's folder holds as mirador-sandbox.json, null for nothing: what it describes, where it is a file of
 * no more than a sandbox file may be. A link is never followed, and a pipe never waited on.
 */
export function readSandboxFile(folder: string): SandboxFileRead | null {
  let fd: number;
  try {
    fd = openSync(join(folder, SANDBOX_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return { problem: { kind: code === "ELOOP" ? "not-a-file" : "unreadable" } };
  }
  try {
    return readOpened(fd);
  } catch {
    return { problem: { kind: "unreadable" } };
  } finally {
    closeSync(fd);
  }
}

function readOpened(fd: number): SandboxFileRead {
  const stat = fstatSync(fd);
  if (!stat.isFile()) return { problem: { kind: "not-a-file" } };
  if (stat.size > SANDBOX_FILE_MOST) return { problem: { kind: "too-big", most: SANDBOX_FILE_MOST } };
  const buffer = Buffer.alloc(stat.size + 1);
  const length = readSync(fd, buffer, 0, buffer.length, 0);
  if (length > SANDBOX_FILE_MOST) return { problem: { kind: "too-big", most: SANDBOX_FILE_MOST } };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } catch {
    return { problem: { kind: "not-json" } };
  }
  return sandboxFileIn(text);
}
