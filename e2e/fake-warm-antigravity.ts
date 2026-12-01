import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { KEEP_WARM_PROMPT } from "../host/prompt-cache-keep-alive.ts";

if (process.argv.includes("-p")) process.exit(0);

const logFile = process.env.FAKE_AGY_LOG!;
const missFile = process.env.FAKE_AGY_MISS_FILE;
const writeTranscript = process.env.FAKE_AGY_WRITE_TRANSCRIPT === "1";
let nextSession = 0;

const recordPrompt = (sessionId: string, text: string) => appendFileSync(logFile, `${JSON.stringify({ sessionId, text })}\n`);
const recordTranscript = (sessionId: string, inputTokens: number, cachedReadTokens: number, outputTokens: number) => {
  if (!writeTranscript || !process.env.HOME) return;
  const path = join(process.env.HOME, ".gemini", "antigravity-cli", "brain", sessionId, ".system_generated", "logs", "transcript.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(
    path,
    `${JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: new Date().toISOString(),
      model: "gemini-4-neon-high",
      input_tokens: inputTokens,
      cache_read_tokens: cachedReadTokens,
      output_tokens: outputTokens,
    })}\n`,
  );
};

acp
  .agent()
  .onRequest(acp.methods.agent.initialize, () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} }))
  .onRequest(acp.methods.agent.session.new, (ctx) => {
    const sessionId = `fake-agy-${process.pid}-${++nextSession}`;
    setTimeout(
      () =>
        void ctx.client.notify(acp.methods.client.session.update, {
          sessionId,
          update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Compact conversation" }] },
        }),
      20,
    );
    return {
      sessionId,
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
        },
      ],
    };
  })
  .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
    const { sessionId } = ctx.params;
    const text = ctx.params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
    recordPrompt(sessionId, text);
    if (text === "/compact") {
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Compacted conversation." } },
      });
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "usage_update", used: 20_000, size: 1_000_000 },
      });
      return { stopReason: "end_turn" as const };
    }
    if (text === KEEP_WARM_PROMPT) {
      await ctx.client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
      });
      const cacheMiss = Boolean(missFile && existsSync(missFile));
      return {
        stopReason: "end_turn" as const,
        usage: cacheMiss
          ? { inputTokens: 220_000, outputTokens: 20, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 220_020 }
          : { inputTokens: 100, outputTokens: 20, cachedReadTokens: 220_000, cachedWriteTokens: 0, totalTokens: 220_120 },
      };
    }
    await ctx.client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Answered: ${text}` } },
    });
    const usage =
      text === "cold turn"
        ? { inputTokens: 20_000, outputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 20_100 }
        : text === "cached turn"
          ? { inputTokens: 2_000, outputTokens: 100, cachedReadTokens: 78_000, cachedWriteTokens: 0, totalTokens: 80_100 }
          : { inputTokens: 220_000, outputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 220_100 };
    recordTranscript(sessionId, usage.inputTokens, usage.cachedReadTokens, usage.outputTokens);
    await ctx.client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "usage_update", used: usage.inputTokens + usage.cachedReadTokens, size: 1_000_000 },
    });
    return { stopReason: "end_turn" as const, usage };
  })
  .onNotification(acp.methods.agent.session.cancel, () => {})
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
