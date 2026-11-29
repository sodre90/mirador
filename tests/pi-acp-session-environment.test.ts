import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-acp-session-environment-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const piAcpEntry = join(dirname(Bun.resolveSync("pi-acp/package.json", import.meta.dir)), "dist/index.js");
const startsLog = join(scratch, "starts.log");

/** Stands in for pi: notes the variable it started with, and answers each of pi-acp's commands as done. */
const standInPi = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(startsLog)}, JSON.stringify({ given: process.env.MIRADOR_GIVEN ?? null }) + "\\n");
const answers = {
  get_state: { sessionId: "pi-session-" + process.pid, sessionFile: ${JSON.stringify(scratch)} + "/session-" + process.pid + ".jsonl", isStreaming: false, messageCount: 0, thinkingLevel: "medium" },
  get_messages: { messages: [] },
  get_entries: { entries: [] },
  get_available_models: { models: [{ provider: "test", id: "model", name: "Test" }] },
  get_available_thinking_levels: { levels: ["medium"] },
  get_commands: { commands: [] },
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, type } = JSON.parse(line);
  process.stdout.write(JSON.stringify({ type: "response", id, command: type, success: true, data: answers[type] ?? {} }) + "\\n");
});
`;

function piStandingIn() {
  const script = join(scratch, "stand-in-pi.ts");
  const pi = join(scratch, "pi");
  writeFileSync(script, standInPi);
  writeFileSync(pi, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
  chmodSync(pi, 0o755);
  return pi;
}

type Answer = { result?: { sessionId?: string }; error?: unknown };

/** pi-acp over its stdio, as a client calls it: each call answered by its id. */
function piAcpWith(environment: Record<string, string | undefined>) {
  const agent = spawn(process.execPath, [piAcpEntry], { stdio: ["pipe", "pipe", "ignore"], env: environment });
  const waiting = new Map<number, (answer: Answer) => void>();
  createInterface({ input: agent.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Answer & { id?: number };
    if (message.id !== undefined && ("result" in message || "error" in message)) waiting.get(message.id)?.(message);
  });
  let lastId = 0;
  const call = (method: string, params: object) => {
    const id = ++lastId;
    const answered = new Promise<Answer>((resolve) => waiting.set(id, resolve));
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answered;
  };
  return { call, stop: () => agent.kill() };
}

test("pi-acp starts pi with the variables a session's _meta.env gives, as the session starts and as it is loaded again, and with none where it gives none", async () => {
  const cwd = join(scratch, "work");
  mkdirSync(cwd);
  const agent = piAcpWith({ ...process.env, HOME: scratch, PI_ACP_PI_COMMAND: piStandingIn() });
  try {
    await agent.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const started = await agent.call("session/new", { cwd, mcpServers: [], _meta: { env: { MIRADOR_GIVEN: "as it started" } } });
    const sessionId = started.result?.sessionId;
    expect(sessionId).toBeString();
    expect((await agent.call("session/load", { sessionId, cwd, mcpServers: [], _meta: { env: { MIRADOR_GIVEN: "as it was loaded" } } })).error).toBeUndefined();
    expect((await agent.call("session/new", { cwd, mcpServers: [] })).error).toBeUndefined();
  } finally {
    agent.stop();
  }
  const givenAtEachStart = readFileSync(startsLog, "utf8").trim().split("\n").map((line) => JSON.parse(line).given);
  expect(givenAtEachStart).toEqual(["as it started", "as it was loaded", null]);
});
