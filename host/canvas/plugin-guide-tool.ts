import type { McpServer, ServerContext, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { messageOf, type PluginGuide } from "../apps/plugins.ts";
import { PLUGIN_GUIDE_TOOL } from "./tool-names.ts";

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

/**
 * One tool for every plugin's guide, so guides cost one tool's context however many plugins have one. Its definition
 * names no plugin, so it is the same in every session and the prompt cache holds.
 */
export function registerPluginGuideTool(
  server: McpServer,
  guidesFor: (conversationId: string) => PluginGuide[],
  callingConversation: (ctx: ServerContext) => Promise<string>,
  extras: { _meta?: Record<string, unknown>; annotations?: ToolAnnotations } = {},
) {
  server.registerTool(
    PLUGIN_GUIDE_TOOL,
    {
      description:
        "Read a plugin's guide: how to work with it, at more length than its line of the canvas instructions, and for an app its document's format and the operations it takes. Read it once, before you first work with a plugin whose instructions, tool descriptions or tool results point to its guide.",
      inputSchema: z.object({ plugin: z.string().describe("The plugin's name, as what pointed you to its guide gave it.") }),
      ...extras,
    },
    async ({ plugin }, ctx) => {
      const guides = guidesFor(await callingConversation(ctx));
      const guide = guides.find((each) => each.plugin === plugin);
      if (!guide) return toolError(`No plugin called ${plugin} has a guide in this conversation; those that do: ${guides.map((each) => each.plugin).join(", ") || "none"}.`);
      try {
        return { content: [{ type: "text" as const, text: guide.read() }] };
      } catch (error) {
        return toolError(`${guide.title}'s guide can't be read: ${messageOf(error)}`);
      }
    },
  );
}
