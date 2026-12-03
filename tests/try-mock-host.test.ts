import { describe, expect, test } from "bun:test";
import { canvasContentSecurityPolicy } from "../shared/canvas-document.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { createMockHost, SCENARIO_CONVERSATION_IDS } from "../site/try/mock-host.ts";
import { en } from "../site/words/en.ts";
import { Connection } from "../web/connection.ts";

describe("interactive /try/ playground transport and CSP", () => {
  test("canvasContentSecurityPolicy appends a trailing slash to subpath asset prefixes without changing bare origins", () => {
    expect(canvasContentSecurityPolicy(["https://assets.example"])).toContain("script-src 'unsafe-inline' 'unsafe-eval' blob: https://assets.example;");
    expect(canvasContentSecurityPolicy(["https://mirador.sodre90.com/try-assets"])).toContain(
      "script-src 'unsafe-inline' 'unsafe-eval' blob: https://mirador.sodre90.com/try-assets/;",
    );
  });

  test("Connection.useTransport delivers the mock host snapshot and answers Canvas Ask interactively", async () => {
    const conn = new Connection();
    const { transport } = createMockHost(en.try, "https://mirador.sodre90.com/try-assets");
    const received: ServerMessage[] = [];
    conn.onMessage((msg) => received.push(msg));
    conn.useTransport(transport);
    conn.connect();

    expect(conn.status).toBe("open");
    const snapshot = received.find((m): m is Extract<ServerMessage, { type: "snapshot" }> => m.type === "snapshot");
    expect(snapshot).toBeDefined();
    expect(snapshot!.conversations.some((c) => c.id === SCENARIO_CONVERSATION_IDS.ask)).toBe(true);
    expect(snapshot!.conversations.some((c) => c.id === SCENARIO_CONVERSATION_IDS.delegate)).toBe(true);

    conn.send({
      type: "ask.answer",
      itemId: "item-ask-1",
      label: en.try.ask.q1Options.split.label,
      answers: [
        { label: en.try.ask.q1Options.split.label },
        { label: en.try.ask.q2Options.livePreview.label, picked: { options: [en.try.ask.q2Options.livePreview.label] } },
      ],
    });

    const answered = received.find((m) => m.type === "canvas.upserted" && m.item.id === "item-ask-1" && m.item.status === "answered");
    expect(answered).toBeDefined();
  });
});
