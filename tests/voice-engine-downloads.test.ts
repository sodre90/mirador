import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostProblemError } from "../shared/host-problems.ts";
import { downloadFile, downloadStopped, isWorthAskingAgain } from "../host/voice/engine/downloads.ts";

const url = "https://huggingface.co/m/model.safetensors";

test("a download that stops for a full disk says so and isn't asked for again, as the disk stays full", () => {
  const stopped = downloadStopped(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }), url);
  expect(stopped).toEqual(new HostProblemError({ code: "engine-disk-full" }));
  expect(stopped.message).toBe("This Mac's disk is full, so the download stopped. Free up space and try again.");
  expect(isWorthAskingAgain(stopped)).toBe(false);
});

test("a download that stops for anything else broke off, and is asked for again", () => {
  const stopped = downloadStopped(new Error("socket hang up"), url);
  expect(stopped.problem).toEqual({ code: "engine-download-broke-off", url });
  expect(isWorthAskingAgain(stopped)).toBe(true);
});

test("ENOSPC from mkdir or opening the .part file reports engine-disk-full rather than a raw filesystem error", async () => {
  const root = mkdtempSync(join(tmpdir(), "voice-downloads-enospc-"));
  const server = Bun.serve({ port: 0, fetch: () => new Response("abc") });
  const enospc = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  const spec = { url: `http://127.0.0.1:${server.port}/file`, destination: join(root, "sub", "model.bin"), size: 3, checksum: { sha256: "0".repeat(64) } };
  try {
    await expect(
      downloadFile(spec, new AbortController().signal, () => {}, 1, {
        mkdir: async () => {
          throw enospc();
        },
        open: async () => {
          throw new Error("should not reach open");
        },
        rename: async () => {},
      }),
    ).rejects.toEqual(new HostProblemError({ code: "engine-disk-full" }));

    await expect(
      downloadFile(spec, new AbortController().signal, () => {}, 1, {
        mkdir: async () => undefined,
        open: async () => {
          throw enospc();
        },
        rename: async () => {},
      }),
    ).rejects.toEqual(new HostProblemError({ code: "engine-disk-full" }));
  } finally {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});
