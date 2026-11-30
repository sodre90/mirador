import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { showsFilesItself } from "../host/hub.ts";
import { MAX_IMAGE_BYTES } from "../host/images.ts";
import { attachmentDisposition, bytesOf, FileGrants, grantedFileResponse, MAX_PDF_BYTES, openRegularFile, viewOf, type ReadHandle } from "../host/shown-files.ts";
import { MAX_SHOWN_TEXT_BYTES, type ShownFileView } from "../shared/shown-file.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-shown-files-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folder = "";
let made = 0;
beforeEach(() => {
  folder = join(root, String(made++));
  mkdirSync(folder);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function file(name: string, content: string | Uint8Array = "text\n") {
  const path = join(folder, name);
  writeFileSync(path, content);
  return path;
}

async function viewed(path: string): Promise<ShownFileView> {
  const opened = await openRegularFile(path);
  if (!opened) throw new Error(`${path} is no regular file`);
  try {
    return await viewOf(path, opened);
  } finally {
    await opened.handle.close();
  }
}

const isWindows = process.platform === "win32";

describe("how a file shows", () => {
  test("follows its name for text, Markdown and HTML that hold text", async () => {
    expect(await viewed(file("app.ts"))).toEqual({ kind: "text" });
    expect(await viewed(file("no-extension"))).toEqual({ kind: "text" });
    expect(await viewed(file("empty.txt", ""))).toEqual({ kind: "text" });
    expect(await viewed(file("README.md"))).toEqual({ kind: "markdown" });
    expect(await viewed(file("NOTES.MARKDOWN"))).toEqual({ kind: "markdown" });
    expect(await viewed(file("page.html", "<h1>Hi</h1>"))).toEqual({ kind: "html" });
    expect(await viewed(file("page.htm", "<h1>Hi</h1>"))).toEqual({ kind: "html" });
  });

  test("follows its bytes for images and PDFs, whatever its name says", async () => {
    expect(await viewed(file("shot.txt", PNG))).toEqual({ kind: "image", mimeType: "image/png" });
    expect(await viewed(file("plan.pdf", "%PDF-1.4\n"))).toEqual({ kind: "pdf" });
    expect(await viewed(file("plan", "%PDF-1.4\n"))).toEqual({ kind: "pdf" });
    expect(await viewed(file("late.pdf", `\n\n${" ".repeat(100)}%PDF-1.4\n`))).toEqual({ kind: "pdf" });
    expect(await viewed(file("fake.pdf", "not one"))).toEqual({ kind: "text" });
    expect(await viewed(file("fake.png", "not one"))).toEqual({ kind: "text" });
    expect(await viewed(file("about-pdf.txt", "A PDF starts with %PDF-1.4"))).toEqual({ kind: "text" });
  });

  test("is an image of its own type for an SVG", async () => {
    expect(await viewed(file("logo.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>"))).toEqual({ kind: "image", mimeType: "image/svg+xml" });
  });

  test("is a download for other bytes, and for Markdown, HTML and SVG names over them", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]);
    for (const name of ["data.zip", "data.md", "data.html", "data.svg"]) expect(await viewed(file(name, bytes))).toEqual({ kind: "download", because: "no-view" });
  });

  test("is a download past each kind's size", async () => {
    const sized = (name: string, start: string | Uint8Array, size: number) => {
      const path = file(name, start);
      truncateSync(path, size);
      return path;
    };
    const tooLarge = { kind: "download", because: "too-large" } as const;
    expect(await viewed(file("most.txt", "x".repeat(MAX_SHOWN_TEXT_BYTES)))).toEqual({ kind: "text" });
    for (const name of ["more.txt", "more.md", "more.html", "more.svg"]) expect(await viewed(file(name, "x".repeat(MAX_SHOWN_TEXT_BYTES + 1)))).toEqual(tooLarge);
    expect(await viewed(sized("most.pdf", "%PDF-1.4", MAX_PDF_BYTES))).toEqual({ kind: "pdf" });
    expect(await viewed(sized("more.pdf", "%PDF-1.4", MAX_PDF_BYTES + 1))).toEqual(tooLarge);
    expect(await viewed(sized("more.png", PNG, MAX_IMAGE_BYTES + 1))).toEqual(tooLarge);
  });

  test("is a download for a program, and text for a script, even one that may be run", async () => {
    expect(await viewed(file(isWindows ? "tool.exe" : "tool.jar", "x"))).toEqual({ kind: "download", because: "program" });
    const script = file("run.sh", "#!/bin/sh\n");
    chmodSync(script, 0o755);
    expect(await viewed(script)).toEqual({ kind: "text" });
    if (isWindows) return;
    const executable = file("tool", "#!/bin/sh\n");
    chmodSync(executable, 0o755);
    expect(await viewed(executable)).toEqual({ kind: "download", because: "program" });
  });
});

describe("what is opened", () => {
  test("is regular files only: no folder, missing file or link", async () => {
    expect(await openRegularFile(folder)).toBeNull();
    expect(await openRegularFile(join(folder, "missing"))).toBeNull();
    symlinkSync(file("target.txt"), join(folder, "link.txt"));
    expect(await openRegularFile(join(folder, "link.txt"))).toBeNull();
  });

  test.if(!isWindows)("is no FIFO or device, which neither hangs nor is read", async () => {
    execFileSync("mkfifo", [join(folder, "pipe")]);
    expect(await openRegularFile(join(folder, "pipe"))).toBeNull();
    expect(await openRegularFile("/dev/zero")).toBeNull();
  });

  test.if(!isWindows)("is no file under a folder that became a link", async () => {
    mkdirSync(join(folder, "docs"));
    const path = file(join("docs", "guide.md"), "guide");
    mkdirSync(join(folder, "secrets"));
    file(join("secrets", "guide.md"), "secret");
    renameSync(join(folder, "docs"), join(folder, "was-docs"));
    symlinkSync(join(folder, "secrets"), join(folder, "docs"));
    expect(await openRegularFile(path)).toBeNull();
  });

  test("is refused when the host may not read it", async () => {
    if (isWindows || process.getuid?.() === 0) return;
    const path = file("private.txt");
    chmodSync(path, 0);
    await expect(openRegularFile(path)).rejects.toThrow();
  });
});

describe("grants", () => {
  const HOUR = 60 * 60 * 1000;
  let now = 0;
  const grantsLasting = (options: { lifetimeMs?: number; most?: number } = {}) => new FileGrants({ now: () => now, ...options });

  const textOf = async (grants: FileGrants, conversationId: string, id: string) => {
    const response = await grantedFileResponse(grants, conversationId, id);
    return response.status === 200 ? response.text() : response.status;
  };

  test("serve the granted file, again and as it is by then, under an id nobody guesses", async () => {
    const grants = grantsLasting();
    const path = file("notes.md", "one");
    const id = grants.grant("c1", path);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await textOf(grants, "c1", id)).toBe("one");
    writeFileSync(path, "two, longer");
    expect(await textOf(grants, "c1", id)).toBe("two, longer");
    unlinkSync(path);
    writeFileSync(path, "");
    expect(await textOf(grants, "c1", id)).toBe("");
  });

  test("serve no other conversation, unknown id, or file granted too long ago", async () => {
    const grants = grantsLasting({ lifetimeMs: HOUR });
    const id = grants.grant("c1", file("notes.md"));
    expect(await textOf(grants, "c2", id)).toBe(404);
    expect(await textOf(grants, "c1", "unknown")).toBe(404);
    now += HOUR - 1;
    expect(await textOf(grants, "c1", id)).toBe("text\n");
    now += 1;
    expect(await textOf(grants, "c1", id)).toBe(404);
  });

  test("are the same for a file granted again in its conversation, and another's elsewhere", () => {
    const grants = grantsLasting();
    const [path, another] = [file("notes.md"), file("other.md")];
    const id = grants.grant("c1", path);
    expect(grants.grant("c1", path)).toBe(id);
    expect(grants.grant("c2", path)).not.toBe(id);
    expect(grants.grant("c1", another)).not.toBe(id);
    expect(grants.held).toBe(3);
  });

  test("last from the latest time the file was granted, and are new once they expired", async () => {
    const grants = grantsLasting({ lifetimeMs: HOUR });
    const path = file("notes.md");
    const id = grants.grant("c1", path);
    now += HOUR - 1;
    grants.grant("c1", path);
    now += HOUR - 1;
    expect(await textOf(grants, "c1", id)).toBe("text\n");
    now += 1;
    expect(await textOf(grants, "c1", id)).toBe(404);
    expect(grants.grant("c1", path)).not.toBe(id);
  });

  test("are bounded: the one granted longest ago goes for a new one", async () => {
    const grants = grantsLasting({ most: 2 });
    const [one, two, three] = ["one", "two", "three"].map((name) => file(name, name)) as [string, string, string];
    const [first, second] = [grants.grant("c1", one), grants.grant("c1", two)];
    grants.grant("c1", one);
    const third = grants.grant("c1", three);
    expect(await textOf(grants, "c1", first)).toBe("one");
    expect(await textOf(grants, "c1", second)).toBe(404);
    expect(await textOf(grants, "c1", third)).toBe("three");
  });

  test("that expired are dropped as another file is granted", () => {
    const grants = grantsLasting({ lifetimeMs: HOUR });
    ["one", "two"].forEach((name) => grants.grant("c1", file(name)));
    now += HOUR;
    grants.grant("c1", file("three"));
    expect(grants.held).toBe(1);
  });

  test("of a deleted conversation go with it, and no other's", async () => {
    const grants = grantsLasting();
    const path = file("notes.md");
    const [gone, kept] = [grants.grant("c1", path), grants.grant("c2", path)];
    grants.forgetConversation("c1");
    expect(await textOf(grants, "c1", gone)).toBe(404);
    expect(await textOf(grants, "c2", kept)).toBe("text\n");
    expect(grants.held).toBe(1);
  });

  test("serve nothing once the file became a link, a folder, or went, meanwhile", async () => {
    const grants = grantsLasting();
    const path = file("notes.md");
    const secret = file("secret.txt", "secret");
    const id = grants.grant("c1", path);
    unlinkSync(path);
    expect(await textOf(grants, "c1", id)).toBe(404);
    symlinkSync(secret, path);
    expect(await textOf(grants, "c1", id)).toBe(404);
    unlinkSync(path);
    mkdirSync(path);
    expect(await textOf(grants, "c1", id)).toBe(404);
  });

  test("are served so that a browser only ever downloads them, and runs nothing of them", async () => {
    const grants = grantsLasting();
    const { headers } = await grantedFileResponse(grants, "c1", grants.grant("c1", file("page.html", "<script>alert(1)</script>")));
    expect(Object.fromEntries(headers)).toMatchObject({
      "cache-control": "private, no-store",
      "content-disposition": `attachment; filename="page.html"; filename*=UTF-8''page.html`,
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
    });
  });

  test.if(!isWindows)("name the download safely", async () => {
    const grants = grantsLasting();
    const name = 'a"b\\c\r\nSet-Cookie: x=1; é (1).html';
    const { headers } = await grantedFileResponse(grants, "c1", grants.grant("c1", file(name)));
    expect(headers.get("set-cookie")).toBeNull();
    expect(headers.get("content-disposition")).toBe(attachmentDisposition(name));
  });
});

test("a download's name keeps its letters in the encoded form, with nothing that ends the header or its quotes", () => {
  expect(attachmentDisposition('a"b\\c\r\nd%é\u{1F600}.txt')).toBe(`attachment; filename="a_b_c__d___.txt"; filename*=UTF-8''a%22b%5Cc%0D%0Ad%25%C3%A9%F0%9F%98%80.txt`);
  expect(attachmentDisposition("it's (1)*.txt")).toBe(`attachment; filename="it's (1)*.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`);
  expect(attachmentDisposition("lone\ud800.txt")).toContain("filename*=UTF-8''lone%EF%BF%BD.txt");
});

describe("the bytes of an opened file close it exactly once", () => {
  /** A handle whose reads wait to be answered, and which counts how often it is closed. */
  function waitingHandle() {
    const answers: ((bytesRead: number | Error) => void)[] = [];
    const counted = { closes: 0 };
    const handle: ReadHandle = {
      read: (buffer) =>
        new Promise((resolve, reject) => {
          answers.push((read) => (read instanceof Error ? reject(read) : resolve({ buffer, bytesRead: read })));
        }),
      close: async () => {
        counted.closes += 1;
      },
    };
    return { handle, answers, counted };
  }

  const aMomentLater = () => Bun.sleep(5);

  test("at the end", async () => {
    const { handle, answers, counted } = waitingHandle();
    const reading = new Response(bytesOf({ handle, size: 4 })).arrayBuffer();
    await aMomentLater();
    answers[0]!(4);
    expect((await reading).byteLength).toBe(4);
    await aMomentLater();
    expect(counted.closes).toBe(1);
  });

  test("when reading fails, or the file became shorter", async () => {
    const failing = waitingHandle();
    const reading = new Response(bytesOf({ handle: failing.handle, size: 4 })).arrayBuffer();
    await aMomentLater();
    failing.answers[0]!(new Error("EIO"));
    await expect(reading).rejects.toThrow("EIO");
    const shorter = waitingHandle();
    const cut = new Response(bytesOf({ handle: shorter.handle, size: 4 })).arrayBuffer();
    await aMomentLater();
    shorter.answers[0]!(0);
    expect((await cut).byteLength).toBe(0);
    await aMomentLater();
    expect([failing.counted.closes, shorter.counted.closes]).toEqual([1, 1]);
  });

  test("when nobody asks any more while a read is under way, whatever that read gives", async () => {
    for (const given of [4, 2, 0, new Error("EIO")]) {
      const { handle, answers, counted } = waitingHandle();
      const reader = bytesOf({ handle, size: 4 }).getReader();
      const pending = reader.read();
      await aMomentLater();
      await reader.cancel();
      answers[0]!(given);
      expect((await pending).done).toBe(true);
      await aMomentLater();
      expect(counted.closes).toBe(1);
    }
  });
});

test("a file shows on the page when it is elsewhere, or says it is, and opens on the host otherwise", () => {
  const here = { deviceId: null, from: { fromAddress: "127.0.0.1", tailscaleUser: null } };
  const onNetwork = { deviceId: null, from: { fromAddress: "192.168.1.4", tailscaleUser: null } };
  expect(showsFilesItself(here, {})).toBe(false);
  expect(showsFilesItself(here, { addressedElsewhere: false })).toBe(false);
  expect(showsFilesItself(here, { addressedElsewhere: true })).toBe(true);
  expect(showsFilesItself({ ...here, deviceId: "phone" }, {})).toBe(true);
  expect(showsFilesItself({ ...here, deviceId: "phone" }, { addressedElsewhere: false })).toBe(true);
  expect(showsFilesItself(onNetwork, { addressedElsewhere: false })).toBe(true);
  expect(showsFilesItself({ ...here, from: { fromAddress: "127.0.0.1", tailscaleUser: "me@example.com" } }, { addressedElsewhere: false })).toBe(true);
});
