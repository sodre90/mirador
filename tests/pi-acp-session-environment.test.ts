import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fakeProgram } from "./fake-program.ts";
import { removeOnceFree } from "./remove-once-free.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-acp-session-environment-")));
afterAll(() => removeOnceFree(scratch));

const piAcpEntry = join(dirname(Bun.resolveSync("pi-acp/package.json", import.meta.dir)), "dist/index.js");
const startsLog = join(scratch, "starts.log");

/** Stands in for pi: notes the variable it started with, and answers each of pi-acp's commands as done. */
const standInPi = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) { console.log("1.0.0"); process.exit(0); }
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

/**
 * Mirador starts pi-acp without its startup notes and its check for a newer pi (piAcpEnvironment in
 * host/acp/harnesses.ts): each would run another program, pi --version or npm, while a session starts.
 */
const asMiradorStartsIt = { PI_ACP_QUIET_STARTUP: "true", PI_ACP_UPDATE_CHECK: "off" };

/** Well under the test's own timeout, so a call left unanswered fails naming its method, and pi-acp is stopped. */
const answerWithinMs = 20_000;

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
    const answered = new Promise<Answer>((resolve, reject) => {
      const giveUp = setTimeout(() => reject(new Error(`pi-acp gave no answer to ${method} in ${answerWithinMs} ms`)), answerWithinMs);
      waiting.set(id, (answer) => {
        clearTimeout(giveUp);
        resolve(answer);
      });
    });
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answered;
  };
  const stop = async () => {
    if (agent.exitCode !== null || agent.signalCode !== null) return;
    const exited = new Promise((resolve) => agent.once("exit", resolve));
    agent.kill();
    await Promise.race([exited, Bun.sleep(5_000)]);
    if (agent.exitCode === null && agent.signalCode === null) {
      agent.kill("SIGKILL");
      await Promise.race([exited, Bun.sleep(2_000)]);
    }
  };
  return { call, stop };
}

test(
  "pi-acp starts pi with the variables a session's _meta.env gives, as the session starts and as it is loaded again, and with none where it gives none",
  async () => {
    const cwd = join(scratch, "work");
    mkdirSync(cwd);
    const agent = piAcpWith({ ...process.env, ...asMiradorStartsIt, HOME: scratch, USERPROFILE: scratch, PI_ACP_PI_COMMAND: fakeProgram(scratch, "pi", standInPi) });
    try {
      await agent.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const started = await agent.call("session/new", { cwd, mcpServers: [], _meta: { env: { MIRADOR_GIVEN: "as it started" } } });
      const sessionId = started.result?.sessionId;
      expect(sessionId).toBeString();
      expect((await agent.call("session/load", { sessionId, cwd, mcpServers: [], _meta: { env: { MIRADOR_GIVEN: "as it was loaded" } } })).error).toBeUndefined();
      expect((await agent.call("session/new", { cwd, mcpServers: [] })).error).toBeUndefined();
    } finally {
      await agent.stop();
    }
    const givenAtEachStart = readFileSync(startsLog, "utf8").trim().split("\n").map((line) => JSON.parse(line).given);
    expect(givenAtEachStart).toEqual(["as it started", "as it was loaded", null]);
  },
  60_000,
);
