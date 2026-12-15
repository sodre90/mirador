import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Store } from "../store.ts";
import { PLUGIN_ENABLE_TOOL, type EnableablePlugin } from "./guidance.ts";
import { enableAnswerFor, withSomethingElse, withTakenBackAsks, type CanvasService } from "./service.ts";

const escaped = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

const aboutEnableablePlugin = (plugin: EnableablePlugin, workspaceName: string, reason: string) => {
  const summary = plugin.description ?? plugin.tagline;
  return [
    `<h3>${escaped(plugin.title)}</h3>`,
    summary ? `<p>${escaped(summary)}</p>` : "",
    `<p><b>Why:</b> ${escaped(reason)}</p>`,
    `<p>Already installed on this machine, currently off by default in <b>${escaped(workspaceName)}</b>. Enabling it turns on its tab and tools immediately with no restart.</p>`,
  ]
    .filter(Boolean)
    .join("");
};

/**
 * The agent asks to enable an already-installed plugin that is off by its "chosen workspaces only" default in this
 * workspace; Mirador turns it on live (no restart needed) only if the user approves on the canvas.
 */
export function registerPluginEnableTool(
  server: McpServer,
  canvas: CanvasService,
  store: Store | null,
  enableableFor: (conversationId: string) => EnableablePlugin[],
  callingConversation: (ctx: ServerContext) => Promise<string>,
) {
  server.registerTool(
    PLUGIN_ENABLE_TOOL,
    {
      description:
        "Ask the user to enable an already-installed Mirador plugin that is off by default in this workspace, by its name from the list in the canvas instructions. The user sees a question on the canvas; if they approve, Mirador turns it on immediately with no restart needed. Their answer, and the plugin's instructions and tools if enabled, arrive as their next message: end your turn after calling this.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The plugin's name from the enableable plugins list, e.g. stage."),
        reason: z.string().min(1).describe("One sentence on why enabling it helps with what the user is doing now."),
      }),
    },
    async ({ name, reason }, ctx) => {
      try {
        const conversationId = await callingConversation(ctx);
        const conversation = store?.findConversation(conversationId);
        const workspace = conversation ? store?.findWorkspace(conversation.workspaceId) : undefined;
        if (!conversation || !workspace || workspace.forBroughtAgents) {
          return { isError: true, content: [{ type: "text" as const, text: "This conversation has no workspace where plugins can be enabled." }] };
        }
        const candidates = enableableFor(conversationId);
        const plugin = candidates.find((each) => each.name === name);
        if (!plugin) {
          const available = candidates.map((each) => each.name).join(", ") || "none";
          return {
            isError: true,
            content: [{ type: "text" as const, text: `${name} isn't available to enable in ${workspace.name} (available: ${available}).` }],
          };
        }
        canvas.takeBackBrokenAsks(conversationId);
        const takenBack = canvas.takeBackTurnAsks(conversationId);
        canvas.openAsk(
          conversationId,
          withSomethingElse({
            question: `Enable ${plugin.title} for ${workspace.name}?`,
            html: aboutEnableablePlugin(plugin, workspace.name, reason),
            options: [
              { label: enableAnswerFor(workspace.name), description: "Turn it on in this workspace right away — no restart needed.", recommended: true },
              { label: "Not now", description: "Keep it off in this workspace." },
            ],
          }),
          { enablesWorkspacePlugin: { workspaceId: workspace.id, plugin: plugin.name, title: plugin.title }, awaitsToolResult: false },
        );
        return {
          content: [
            {
              type: "text" as const,
              text: withTakenBackAsks(
                "The question is showing in the user's browser. Their answer, and whether the plugin was enabled, arrive as their next message. End your turn now.",
                takenBack,
                { stillOpen: true },
              ),
            },
          ],
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
      }
    },
  );
}
