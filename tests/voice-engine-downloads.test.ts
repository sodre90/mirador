import { expect, test } from "bun:test";
import { HostProblemError } from "../shared/host-problems.ts";
import { downloadStopped, isWorthAskingAgain } from "../host/voice/engine/downloads.ts";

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
