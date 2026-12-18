import { readFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";

if (process.argv.includes("-p")) process.exit(0);

const sessionsFile = process.env.FAKE_AGY_SESSIONS!;

acp
  .agent()
  .onRequest(acp.methods.agent.initialize, () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  }))
  .onRequest(acp.methods.agent.session.list, () => ({
    sessions: JSON.parse(readFileSync(sessionsFile, "utf8")),
  }))
  .connect(
    acp.ndJsonStream(
      Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
    ),
  );
