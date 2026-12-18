import type { McpServer, ServerContext, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { readPlanUsageAlertRequest } from "../../shared/plan-usage-alerts.ts";
import type { ConversationService } from "../conversations.ts";
import { PLAN_USAGE_ALERT_TOOL } from "./tool-names.ts";

const PLAN_USAGE_ALERT_DESCRIPTION =
  "Have Mirador tell you when your plan's five-hour or weekly usage limit reaches a percent, so you can wrap up before it runs out (the same as `mirador when-usage`). It fires once, when a reading is at or over the percent, also when the window has started over by then; arm it again after it fires if you want another. Only this conversation hears it. " +
  "deliver says how it reaches you while you work: next-step (the default) joins your running turn at your next step, waiting for a running tool call of your own to end; after-turn comes once your turn ends; interrupt stops your turn, cutting off a running command. " +
  "whenIdle says what happens if you are idle then: wake starts a turn for you; next-message (the default) lets it go with the next message you get. " +
  "message is what you want to be told when it fires; without one, you are told to wrap up. Arming the same window again replaces the alert; cancel: true removes it. " +
  "If the limit is already at or over the percent, nothing is armed and you hear so. Only Claude Code and Codex report their limits, and not when signed in with an API key or going through a model server; read them with plan_usage.";

/** Blank text counts as not given: GPT models fill in every field. */
const givenOnly = (input: Record<string, unknown>) => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined && !(typeof value === "string" && value.trim() === "")));

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

/** Loaded on demand like plan_usage, as few turns need it. */
export function registerPlanUsageAlertTool(
  server: McpServer,
  conversations: Pick<ConversationService, "planUsageAlertRequest">,
  callingConversation: (ctx: ServerContext) => Promise<string>,
  reviewFree: { annotations?: ToolAnnotations } = {},
) {
  server.registerTool(
    PLAN_USAGE_ALERT_TOOL,
    {
      description: PLAN_USAGE_ALERT_DESCRIPTION,
      inputSchema: z.object({
        window: z.string().optional().describe("fiveHour (the default) or sevenDay, the weekly limit."),
        percent: z.number().optional().describe("The percent used to hear at, from 1 to 100, without a % sign. Not needed with cancel."),
        deliver: z.string().optional().describe("next-step (the default), after-turn or interrupt."),
        whenIdle: z.string().optional().describe("wake or next-message (the default)."),
        message: z.string().optional().describe("What you want to be told when it fires. Without one, you are told to wrap up."),
        cancel: z.boolean().optional().describe("true to remove this window's armed alert."),
      }),
      ...reviewFree,
    },
    async (input, ctx) => {
      const request = readPlanUsageAlertRequest(givenOnly(input));
      if (typeof request === "string") return toolError(request);
      const { reply, refused } = conversations.planUsageAlertRequest(await callingConversation(ctx), request);
      return refused ? toolError(reply) : { content: [{ type: "text" as const, text: reply }] };
    },
  );
}
