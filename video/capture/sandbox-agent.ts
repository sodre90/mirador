import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";

/**
 * Minimal ACP agent run inside the trailer's sandbox stand-in (`sandbox-container.ts`) so the Sandboxes chapter
 * displays natural user messages, realistic tool calls, and clean pacing while Mirador's real web proxy and
 * held-config guard run live on the host.
 */
const startedFile = process.env.SANDBOX_TURN_STARTED;
const mayEndFile = process.env.SANDBOX_TURN_MAY_END;
const sessionFolders = new Map<string, string>();
let nextSession = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const notify = (client: acp.AgentContext, sessionId: string, update: acp.SessionUpdate) =>
  client.notify(acp.methods.client.session.update, { sessionId, update });

async function streamText(client: acp.AgentContext, sessionId: string, text: string) {
  for (const chunk of text.match(/\S+\s*|\s+/g) ?? [text]) {
    await notify(client, sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
    await sleep(32);
  }
}

async function waitForFile(path: string | undefined) {
  while (path && !existsSync(path)) await sleep(80);
}

acp
  .agent()
  .onRequest(acp.methods.agent.initialize, () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: {},
  }))
  .onRequest(acp.methods.agent.session.new, (ctx) => {
    const sessionId = `sandbox-session-${process.pid}-${++nextSession}`;
    sessionFolders.set(sessionId, ctx.params.cwd);
    return { sessionId };
  })
  .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
    const { sessionId } = ctx.params;
    const folder = sessionFolders.get(sessionId) ?? process.cwd();
    const clusterTf = join(folder, "postgres", "cluster.tf");
    const tfText = existsSync(clusterTf) ? readFileSync(clusterTf, "utf8") : "";

    await sleep(350);
    await streamText(ctx.client, sessionId, "Checking the Postgres 18 module inside the sandbox. ");

    const readId = `toolu_sandbox_read_${Date.now()}`;
    await notify(ctx.client, sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: readId,
      title: "Read postgres/cluster.tf",
      kind: "read",
      status: "completed",
      locations: [{ path: clusterTf }],
      rawInput: { file_path: clusterTf },
      content: [{ type: "content", content: { type: "text", text: tfText } }],
    });

    await sleep(250);
    const bashId = `toolu_sandbox_init_${Date.now()}`;
    await notify(ctx.client, sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: bashId,
      title: "terraform init -upgrade",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "terraform init -upgrade", description: "Upgrade the Terraform provider" },
    });

    if (startedFile) writeFileSync(startedFile, String(Date.now()));
    await waitForFile(mayEndFile);

    await notify(ctx.client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: bashId,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Upgraded hashicorp/aws to 5.84.0\nTerraform has been successfully initialized!" } }],
    });

    await sleep(250);
    await streamText(ctx.client, sessionId, "Verified the Postgres 18 module inside the sandbox — API keys stayed outside.");
    return { stopReason: "end_turn" as const };
  })
  .onNotification(acp.methods.agent.session.cancel, () => {})
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
