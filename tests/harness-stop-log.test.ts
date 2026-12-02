import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessProcess, type HarnessSpec } from "../host/acp/harness.ts";

const agentAnswering = (reply: string) => `
process.stdin.on("data", (chunk) => {
  for (const line of chunk.toString().split("\\n")) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ${reply} }) + "\\n");
  }
});
process.stdin.resume();
`;
const answeringAgent = agentAnswering(`result: { protocolVersion: request.params.protocolVersion, agentCapabilities: {} }`);
const refusingAgent = agentAnswering(`error: { code: -32603, message: "no thanks" }`);

const SECRET = "s3cr3t-gateway-key";

function harnessRunning(agentSource: string, spec: Partial<HarnessSpec> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "mirador-harness-stop-log-"));
  const script = join(directory, "agent.js");
  writeFileSync(script, agentSource);
  return new HarnessProcess(
    {
      id: "pi",
      label: "pi (Gateway)",
      logName: "pi-gateway-0115288e",
      command: [process.execPath, script],
      environment: { ...(process.env as Record<string, string>), GATEWAY_KEY: SECRET },
      prelaunch: "",
      startsOneAtATime: false,
      ...spec,
    },
    {
      onSessionUpdate: () => {},
      onPermissionRequest: async () => ({ outcome: { outcome: "cancelled" } }) as never,
      onElicitationRequest: async () => ({ action: "cancel" }),
      onExit: () => {},
    },
    directory,
  );
}

async function stopLinesWhile(run: () => Promise<unknown>) {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await run();
    return log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("stopping the "));
  } finally {
    log.mockRestore();
  }
}

async function leaveTheProcess(harness: HarnessProcess) {
  await harness.stop({ kind: "stopped" });
}

describe.skipIf(process.platform === "win32")("each stop of an agent process", () => {
  test("logs one line: which process, how far it had started, why, and the code path that stopped it, never its environment", async () => {
    const harness = harnessRunning(answeringAgent);
    await harness.start();
    const lines = await stopLinesWhile(() => leaveTheProcess(harness));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith("stopping the pi (Gateway) agent process (pi-gateway-0115288e, its process running): stopped, from leaveTheProcess harness-stop-log.test.ts:");
    expect(lines.join("\n")).not.toContain(SECRET);
  }, 15_000);

  test("says when the start it ends had no process yet, or the process was not running at all", async () => {
    const starting = harnessRunning(answeringAgent, { prelaunch: "sleep 1" });
    const startingLines = await stopLinesWhile(async () => {
      const start = starting.start().catch(() => {});
      await Bun.sleep(100);
      await leaveTheProcess(starting);
      await start;
    });
    const idle = harnessRunning(answeringAgent);
    const idleLines = await stopLinesWhile(() => leaveTheProcess(idle));
    expect(startingLines).toEqual([expect.stringContaining("(pi-gateway-0115288e, starting, no process yet): stopped, from leaveTheProcess")]);
    expect(idleLines).toEqual([expect.stringContaining("(pi-gateway-0115288e, not running): stopped, from leaveTheProcess")]);
  }, 15_000);

  test("names the code that decided the stop past the helper and the callback it ran in", async () => {
    const harness = harnessRunning(answeringAgent);
    async function killAgent(process: HarnessProcess) {
      await process.stop({ kind: "stopped" });
    }
    function leaveEveryProcess() {
      [harness].forEach((process) => void killAgent(process));
    }
    const lines = await stopLinesWhile(async () => leaveEveryProcess());
    expect(lines).toEqual([expect.stringMatching(/from killAgent harness-stop-log\.test\.ts:\d+ < <anonymous> harness-stop-log\.test\.ts:\d+ < leaveEveryProcess harness-stop-log\.test\.ts:\d+/)]);
  }, 15_000);

  test("an agent that refuses to start is stopped as one that could not start, from its initialize", async () => {
    const harness = harnessRunning(refusingAgent);
    const lines = await stopLinesWhile(() => harness.start().catch(() => {}));
    expect(lines).toEqual([expect.stringMatching(/\(pi-gateway-0115288e, its process running\): could-not-start, from initialize harness\.ts:\d+/)]);
  }, 15_000);
});
