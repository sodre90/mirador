import { expect, test } from "bun:test";
import { CanvasMcpEndpoints } from "../host/canvas/mcp.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import { BUILT_IN_CANVAS_TOOLS, PLAN_USAGE_ALERT_TOOL, PRE_ALLOWED_CANVAS_TOOLS } from "../host/canvas/tool-names.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { PlanUsageAlertRequest } from "../shared/plan-usage-alerts.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

/** The canvas server of conversation c1, whose conversations service answers the way the test says. */
function canvasServer(answer: (request: PlanUsageAlertRequest) => { reply: string; refused: boolean }) {
  const seen: { conversationId: string; request: PlanUsageAlertRequest }[] = [];
  const conversations = {
    planUsageAlertRequest: (conversationId: string, request: PlanUsageAlertRequest) => {
      seen.push({ conversationId, request });
      return answer(request);
    },
  } as unknown as ConversationService;
  const endpoints = new CanvasMcpEndpoints({ canvas: {} as CanvasService, conversations, assetsOrigin: "http://127.0.0.1:4601", store: storeWithConversation() });
  const call = async (method: string, params: Record<string, unknown>) => {
    const response = await endpoints.handle(
      "c1",
      new Request("http://127.0.0.1/mcp/c1", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const body = await response.text();
    return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body).result;
  };
  const callAlert = async (args: Record<string, unknown>) => {
    const result = await call("tools/call", { name: PLAN_USAGE_ALERT_TOOL, arguments: args });
    return { text: result.content[0].text as string, isError: result.isError === true };
  };
  return { seen, call, callAlert };
}

const armed = () => ({ reply: "Armed.", refused: false });

test("the tool is pre-allowed and a built-in name no plugin can take", () => {
  expect(PRE_ALLOWED_CANVAS_TOOLS).toContain(PLAN_USAGE_ALERT_TOOL);
  expect(BUILT_IN_CANVAS_TOOLS).toContain(PLAN_USAGE_ALERT_TOOL);
});

test("the tool is offered, loaded on demand, and says how it works", async () => {
  const { call } = canvasServer(armed);
  const { tools } = await call("tools/list", {});
  const tool = tools.find(({ name }: { name: string }) => name === PLAN_USAGE_ALERT_TOOL);
  expect(tool._meta?.["anthropic/alwaysLoad"]).toBeUndefined();
  expect(tool.description).toContain("next-step");
  expect(tool.description).toContain("cancel: true");
});

test("a call with only a percent arms the five-hour alert with the defaults, for the calling conversation", async () => {
  const { seen, callAlert } = canvasServer(armed);
  expect(await callAlert({ percent: 80 })).toEqual({ text: "Armed.", isError: false });
  expect(seen).toEqual([{ conversationId: "c1", request: { kind: "arm", window: "fiveHour", percent: 80, deliver: "next-step", whenIdle: "next-message", message: null } }]);
});

test("blank fields count as not given, as GPT models fill in every one", async () => {
  const { seen, callAlert } = canvasServer(armed);
  await callAlert({ window: "", percent: 90, deliver: " ", whenIdle: "", message: "  " });
  expect(seen[0]!.request).toEqual({ kind: "arm", window: "fiveHour", percent: 90, deliver: "next-step", whenIdle: "next-message", message: null });
});

test("every field given is passed on", async () => {
  const { seen, callAlert } = canvasServer(armed);
  await callAlert({ window: "sevenDay", percent: 95, deliver: "interrupt", whenIdle: "wake", message: "Stop and save" });
  expect(seen[0]!.request).toEqual({ kind: "arm", window: "sevenDay", percent: 95, deliver: "interrupt", whenIdle: "wake", message: "Stop and save" });
});

test("cancel needs no percent, and a blank percent with it is no problem", async () => {
  const { seen, callAlert } = canvasServer(() => ({ reply: "Cancelled.", refused: false }));
  expect(await callAlert({ cancel: true, window: "sevenDay" })).toEqual({ text: "Cancelled.", isError: false });
  expect(seen[0]!.request).toEqual({ kind: "cancel", window: "sevenDay" });
});

test("a missing or out-of-range percent is a tool error and asks nothing of the conversation", async () => {
  const { seen, callAlert } = canvasServer(armed);
  for (const args of [{}, { percent: 0 }, { percent: 101 }, { percent: "80%" }]) {
    expect(await callAlert(args)).toMatchObject({ isError: true });
  }
  expect(seen).toEqual([]);
});

test("a refusal is a tool error carrying the reply", async () => {
  const { callAlert } = canvasServer(() => ({ reply: "Your five-hour limit is already at 91%.", refused: true }));
  expect(await callAlert({ percent: 80 })).toEqual({ text: "Your five-hour limit is already at 91%.", isError: true });
});
