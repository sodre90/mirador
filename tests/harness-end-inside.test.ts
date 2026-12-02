import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessProcess } from "../host/acp/harness.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const GRACE_MS = 3000;
const END_INSIDE_WITHIN_MS = 5000;

/**
 * An agent as one in a sandbox's VM looks from this computer, wedged in a turn: its process hears no signal (it notes a
 * SIGTERM, and goes on), nor the end of its input, unless told to end at it. It says its pid, which `endInside` ends.
 */
const agentOutOfReach = (folder: string, endsWithItsInput: boolean) => `
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(join(folder, "pid"))}, String(process.pid));
process.on("SIGTERM", () => fs.writeFileSync(${JSON.stringify(join(folder, "got-sigterm"))}, ""));
setInterval(() => {}, 1000);
process.stdin.on("end", () => ${endsWithItsInput ? "process.exit(0)" : "{}"});
process.stdin.on("data", (chunk) => {
  for (const line of chunk.toString().split("\\n")) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    if (request.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params.protocolVersion, agentCapabilities: {} } }) + "\\n");
  }
});
`;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function harnessOutOfReach({ endsWithItsInput, endInside }: { endsWithItsInput: boolean; endInside: (pid: number) => Promise<void> }) {
  const folder = mkdtempSync(join(tmpdir(), "mirador-harness-end-inside-"));
  const script = join(folder, "agent.js");
  writeFileSync(script, agentOutOfReach(folder, endsWithItsInput));
  const pid = () => Number(readFileSync(join(folder, "pid"), "utf8"));
  const endsInside: number[] = [];
  const harness = new HarnessProcess(
    {
      id: "claude",
      label: "Sandboxed agent",
      logName: "sandboxed",
      command: [],
      environment: {},
      prelaunch: "",
      startsOneAtATime: false,
      launching: async () => ({
        command: [process.execPath, script],
        environment: {},
        endInside: () => {
          endsInside.push(Date.now());
          return endInside(pid());
        },
      }),
    },
    { onSessionUpdate: () => {}, onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as never, onElicitationRequest: async () => ({ action: "cancel" }), onExit: () => {} },
    folder,
  );
  return { harness, pid, endsInside, gotSigterm: () => existsSync(join(folder, "got-sigterm")) };
}

describe.skipIf(!RUNS_SANDBOXES)("HarnessProcess.stop of an agent out of reach of its process's signals", () => {
  test("asks it to stop by the end of its input alone, ends it where it runs once the grace is up, and settles only once it ended", async () => {
    const { harness, pid, endsInside, gotSigterm } = harnessOutOfReach({ endsWithItsInput: false, endInside: async (agent) => void process.kill(agent, "SIGKILL") });
    await harness.start();
    const agent = pid();
    const stopped = Date.now();
    expect(await harness.stop({ kind: "force-stopped" })).toEqual({ kind: "force-stopped" });

    expect(endsInside).toHaveLength(1);
    expect(endsInside[0]! - stopped).toBeGreaterThanOrEqual(GRACE_MS - 50);
    expect(gotSigterm()).toBe(false);
    expect(isRunning(agent)).toBe(false);
  }, 15_000);

  test("leaves one that ends at the end of its input be", async () => {
    const { harness, endsInside, gotSigterm } = harnessOutOfReach({ endsWithItsInput: true, endInside: async () => {} });
    await harness.start();
    const stopped = Date.now();
    await harness.stop({ kind: "stopped" });
    expect(Date.now() - stopped).toBeLessThan(GRACE_MS);
    await Bun.sleep(GRACE_MS + 200);
    expect([endsInside, gotSigterm()]).toEqual([[], false]);
  }, 15_000);

  test("kills its process all the same where ending it inside never comes back", async () => {
    const { harness, pid, endsInside } = harnessOutOfReach({ endsWithItsInput: false, endInside: () => new Promise(() => {}) });
    await harness.start();
    const agent = pid();
    const stopped = Date.now();
    expect(await harness.stop({ kind: "force-stopped" })).toEqual({ kind: "force-stopped" });
    expect(endsInside).toHaveLength(1);
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(GRACE_MS + END_INSIDE_WITHIN_MS - 50);
    expect(isRunning(agent)).toBe(false);
  }, 20_000);
});
