import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyWarningsAndErrorsTo } from "../desktop/src/core/desktop-log.ts";

const directory = mkdtempSync(join(tmpdir(), "mirador-desktop-log-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const AT = new Date("2026-12-10T12:00:00Z");

function printingConsole() {
  const printed: string[] = [];
  const target = {
    warn: (...args: unknown[]) => void printed.push(`warn ${args.join(" ")}`),
    error: (...args: unknown[]) => void printed.push(`error ${args.join(" ")}`),
  };
  return { target, printed };
}

test("warnings and errors are still printed, and also kept in the desktop log with when they were written", () => {
  const logPath = join(directory, "logs", "desktop.log");
  const { target, printed } = printingConsole();
  copyWarningsAndErrorsTo(logPath, target, () => AT);

  target.warn("Mirador refused the update to 0.6.0:", "its signature is not valid");
  target.error("Dock badge unavailable:", new Error("no dock"));

  expect(printed).toEqual(["warn Mirador refused the update to 0.6.0: its signature is not valid", "error Dock badge unavailable: Error: no dock"]);
  const log = readFileSync(logPath, "utf8");
  expect(log).toStartWith("2026-12-10T12:00:00.000Z Mirador refused the update to 0.6.0: its signature is not valid\n2026-12-10T12:00:00.000Z Dock badge unavailable: Error: no dock\n");
  expect(log.split("\n").filter(Boolean).every((line) => line.startsWith("2026-12-10T12:00:00.000Z "))).toBe(true);
});

test("a log that cannot be written leaves the warning printed and the app going", () => {
  const notAFolder = join(directory, "not-a-folder");
  writeFileSync(notAFolder, "");
  const { target, printed } = printingConsole();
  copyWarningsAndErrorsTo(join(notAFolder, "desktop.log"), target, () => AT);

  target.warn("still told");

  expect(printed).toEqual(["warn still told"]);
  expect(existsSync(join(notAFolder, "desktop.log"))).toBe(false);
});
