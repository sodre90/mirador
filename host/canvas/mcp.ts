import { createMcpHandler, McpServer, type McpHttpHandler, type RegisteredTool, type ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { ConversationService } from "../conversations.ts";
import { CANVAS_SERVER_NAME } from "../acp/harnesses.ts";
import { BACKGROUNDED_COMMAND_NEEDS_NO_WAIT, JobWaitRefused, jobWaitToolDescription, jobWaitToolRequest } from "../job-waits.ts";
import {
  canvasInstructions,
  canvasUseGuidance,
  getsPluginLinesInSystemPrompt,
  namesItsOwnConversation,
  NO_CANVAS_PLUGINS,
  titleGuidance,
  withoutPluginLines,
  type CanvasPluginGuidance,
  type EnableablePlugin,
} from "./guidance.ts";
import { TITLE_CONVERSATION_TOOL } from "./tool-names.ts";
import { registerPluginGuideTool } from "./plugin-guide-tool.ts";
import type { PluginGuide } from "../apps/plugins.ts";
import type { CanvasPlugins } from "./plugins.ts";
import { waitSetUpReply } from "../../shared/job-waits.ts";
import { errorList } from "./notes.ts";
import { answerAsToolResult, severalQuestionsRequest, withSomethingElse, withTakenBackAsks, type AnswerWaitGivenUp, type CanvasService, type RenderOutcome } from "./service.ts";
import { ANTIGRAVITY_ASK_WAIT_MS, DEEPSEEK_ASK_WAIT_MS } from "../config.ts";
import { keepWarmAskWaitMs } from "../prompt-cache-keep-alive.ts";
import { MIRADOR_VERSION } from "../../shared/version.ts";
import { worksForARoom, type AskItem, type CanvasUse, type HarnessId, type ShowItem } from "../../shared/model.ts";
import type { AppDocuments } from "../apps/documents.ts";
import { appToolsGuidance, registerAppTools } from "../apps/tools.ts";
import type { PluginCatalog } from "../plugin-catalog.ts";
import { registerPluginInstallTool } from "./plugin-install-tool.ts";
import { registerPluginEnableTool } from "./plugin-enable-tool.ts";
import type { Store } from "../store.ts";
import { registerUsageStatsTool } from "./usage-stats-tool.ts";
import { registerPlanUsageAlertTool } from "./plan-usage-alert-tool.ts";
import { registerPlanUsageTool } from "./plan-usage-tool.ts";
import { registerProfilesTool } from "./profiles-tool.ts";
import { registerLandTool } from "./land-tool.ts";
import { registerRoomTools, type RoomTools } from "./room-tools.ts";
import { registerRoomWorkspaceTools, type RoomsWorkspaces } from "./room-workspace-tools.ts";
import { registerBroughtPluginTools, type BroughtRoomPlugins } from "./brought-plugin-tools.ts";
import { withProgressHeartbeat } from "./progress-heartbeat.ts";
import { belongsToSandbox, sandboxOfConversation } from "../sandbox/sandboxes.ts";
import { workspaceSandbox } from "../../shared/sandbox.ts";
import type { ApproveHostAction } from "../rooms.ts";

const optionShape = {
  label: z.string().min(1),
  description: z.string().optional(),
  html: z.string().optional(),
  recommended: z.boolean().optional(),
};

const askQuestionShape = {
  html: z.string().optional(),
  multiple: z.boolean().optional(),
  // Use min(1) rather than positive(): Zod v4 emits Draft 2020-12 numeric exclusiveMinimum for positive(), which drops the tool on Gemini/Antigravity.
  optionWidth: z.number().int().min(1).optional(),
};

/** Ask's fields are described once, where the single question takes them, so the agent doesn't read each text twice. */
const describedFields = <Shape extends Record<string, z.ZodType>>(shape: Shape, descriptions: Record<keyof Shape, string>): Shape =>
  Object.fromEntries(Object.entries(shape).map(([field, schema]) => [field, schema.describe(descriptions[field as keyof Shape])])) as Shape;

const describedOptionSchema = z.object(
  describedFields(optionShape, {
    label: "Short name of the option; returned verbatim when chosen.",
    description: "One or two sentences on the trade-off.",
    html: "Optional HTML preview of this option (mockup, diagram drawn in HTML and CSS, inline SVG or Mermaid rather than ASCII art, code sample).",
    recommended:
      "True on the option you recommend, rather than a mark in its label; with multiple, on each option you recommend ticking. The user sees it marked, and hears it recommended in a spoken conversation.",
  }),
);

const describedAskQuestionShape = describedFields(askQuestionShape, {
  html: "Optional HTML shown above the options: the explanation or mockup the question is about, with any diagram drawn in HTML and CSS, inline SVG or Mermaid, not ASCII art. Put it here rather than in a show call just before.",
  multiple:
    "Let the user tick several options, as for \"tick all that apply\"; without it they choose exactly one. Their answer comes back as the ticked labels, each in quotes, with any words of their own on a line after them.",
  optionWidth:
    "Optional least width of each answer box in CSS pixels, for options whose descriptions need more room. Boxes still sit side by side while they fit and never get wider than the canvas. Without it they are at least 200px, or as wide as the widest preview.",
});

export function describeRender(itemId: string, render: RenderOutcome) {
  if (render === "no-viewer") {
    return `Saved to the canvas as item ${itemId}. Nobody is viewing this conversation right now, so rendering was not verified; if the page reports errors when the user opens it, you will hear of them with their next message.`;
  }
  if (render === "no-report") {
    return `Shown to the user as canvas item ${itemId}, but it has not finished rendering yet; if it reports errors, you will hear of them with the user's next message.`;
  }
  const { errors, spills } = render;
  if (errors.length > 0) {
    const alsoSpills = spills && spills.lines.length > 0 ? `\nLaid out ${spills.width}px wide, ${SPILLING} too:\n${errorList(spills.lines)}` : "";
    return `Shown to the user as canvas item ${itemId}, but the page reported errors:\n${errorList(errors)}${alsoSpills}`;
  }
  if (!spills || spills.lines.length === 0) return `Shown to the user as canvas item ${itemId}; it rendered without script errors.`;
  return `Shown to the user as canvas item ${itemId}; it rendered without script errors, but laid out ${spills.width}px wide, ${SPILLING}:\n${errorList(spills.lines)}\nIf that looks wrong, fix it and show the page again.`;
}

const SPILLING = "some of its content reaches past the edge of the box it sits in";

const withPageSpills = (text: string, spills: string[], advice: string) =>
  spills.length > 0 ? `${text}\n\nSome content on the question's pages reaches past the edge of the box it sits in; ${advice}:\n${errorList(spills)}` : text;

const FOR_NEXT_PAGES = "keep that in mind for the pages you show next";

export function describeAsk(pageErrors: string[], spills: string[]) {
  if (pageErrors.length === 0) {
    return withPageSpills("The question is now showing in the user's browser. Their answer will arrive as their next message. End your turn now without assuming an answer.", spills, FOR_NEXT_PAGES);
  }
  return withPageSpills(
    `The question is now showing in the user's browser, but its pages reported errors:\n${errorList(pageErrors)}\nFix them and ask again: the new question takes this one's place. If the question reads well enough as it is, end your turn now instead, without assuming an answer: it will arrive as their next message.`,
    spills,
    "fix that too if you ask again",
  );
}

/**
 * With tool search on, Claude Code hides MCP tools until the agent searches for them, and an agent
 * that doesn't know the canvas exists rarely does. This marks the canvas tools as always loaded.
 */
const loadedUpFront = { "anthropic/alwaysLoad": true };

/**
 * Codex's auto review spends a model call on each tool call that may change the user's machine, before running it. The
 * canvas tools only show things in Mirador, so Codex conversations hear so and skip that review.
 */
const SHOWS_ONLY_IN_MIRADOR = { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } };

const reviewFreeFor = (harness: HarnessId | undefined) => (harness === "codex" ? SHOWS_ONLY_IN_MIRADOR : {});

/** Read in the turn that asked when a time limit cuts the wait short, but only in a later one when that turn ended first. */
const ANSWER_COMES_LATER: Record<Extract<AnswerWaitGivenUp, string>, string> = {
  "time-up":
    "The user hasn't answered yet. The question stays open in their browser, and their answer will arrive as their next message. End your turn now without assuming an answer.",
  "turn-ended":
    "The turn that asked this question ended before the user answered, so their answer comes as a message of theirs instead. Go by that message.",
};

const ONE_RECOMMENDED_WHERE_ONE_IS_PICKED = "Recommend at most one option of a question the user picks one option of; only a question with multiple can recommend several.";

const recommendsMoreThanCanBePicked = ({ multiple, options }: { multiple?: boolean; options: { recommended?: boolean }[] }) =>
  !multiple && options.filter(({ recommended }) => recommended).length > 1;

const ONE_OPTION_EACH_IN_A_ROOM =
  "People in a room vote for one option of a question, so multiple doesn't work here. Ask about each option in a question of its own, with questions.";

const whyNoAnswerYet = (givenUp: AnswerWaitGivenUp, spills: string[]) => (typeof givenUp === "string" ? ANSWER_COMES_LATER[givenUp] : describeAsk(givenUp.pageErrors, spills));

const isGivenUp = (answer: Awaited<ReturnType<CanvasService["waitForAnswerDuringTurn"]>>): answer is AnswerWaitGivenUp => typeof answer === "string" || "pageErrors" in answer;

const withPageErrors = (text: string, pageErrors: string[]) => (pageErrors.length > 0 ? `${text}\n\nThe question's pages reported errors:\n${errorList(pageErrors)}` : text);

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

const CALLER_UNKNOWN = "Mirador knows no conversation of the session this call came from, so the canvas ran nothing.";
const CALLER_ELSEWHERE = "This canvas server serves only its own conversation, and this call came from another, so the canvas ran nothing.";

type ToolCallbackOfAnyKind = (...args: unknown[]) => unknown;

/** Each tool first finds the conversation that called it, so that a call that finds none, or not one this server serves, is refused by every tool, whether or not the tool reads its caller. */
function everyToolFindingItsCallerFirst(server: McpServer, callingConversation: (ctx: ServerContext) => Promise<string>) {
  const register = server.registerTool.bind(server) as unknown as (name: string, config: unknown, callback: ToolCallbackOfAnyKind) => RegisteredTool;
  const afterFindingTheCaller =
    (callback: ToolCallbackOfAnyKind): ToolCallbackOfAnyKind =>
    async (...args) => {
      await callingConversation(args.at(-1) as ServerContext);
      return callback(...args);
    };
  server.registerTool = ((name: string, config: unknown, callback: ToolCallbackOfAnyKind) => register(name, config, afterFindingTheCaller(callback))) as unknown as typeof server.registerTool;
}

/** opencode 2 names the session that calls a tool, its subagents' included. */
const OPENCODE_SESSION_META = "ai.opencode/sessionID";

/** Claude Code names the tool call each MCP call is for, by the id its ACP adapter reports that tool call under. */
const CLAUDE_CODE_TOOL_USE_META = "claudecode/toolUseId";

const reportedToolCallOf = ({ mcpReq }: ServerContext) => {
  const toolUseId = mcpReq._meta?.[CLAUDE_CODE_TOOL_USE_META];
  return typeof toolUseId === "string" ? toolUseId : undefined;
};

const hasApps = (apps: AppDocuments | null): apps is AppDocuments => apps !== null && apps.installed().length > 0;

const hasAllowedApps = (apps: AppDocuments | null, allowedApps?: readonly string[]): apps is AppDocuments =>
  hasApps(apps) && (!allowedApps || (typeof apps.installedFor === "function" ? apps.installedFor(allowedApps).length > 0 : apps.installed().some(({ name }) => allowedApps.includes(name))));

const taglineIn = (catalog: PluginCatalog | null) => (app: string) => catalog?.all.find(({ name }) => name === app)?.tagline ?? null;

const withAppTools = (guidance: CanvasPluginGuidance, apps: AppDocuments | null, catalog: PluginCatalog | null, onlyNames?: readonly string[]): CanvasPluginGuidance =>
  hasAllowedApps(apps, onlyNames)
    ? { ...guidance, instructions: [...guidance.instructions, appToolsGuidance(apps, taglineIn(catalog), onlyNames)] }
    : guidance;

/** A plugin with an app and canvas tools has one guide, whichever part brings it. */
const onePerPlugin = (guides: PluginGuide[]) => [...new Map(guides.map((guide) => [guide.plugin, guide])).values()];

const installedGuides = ({ apps = null, canvasPlugins = null }: CanvasServerParts) => onePerPlugin([...(apps?.guides() ?? []), ...(canvasPlugins?.guides() ?? [])]);

/** The guides of the plugins a conversation gets, asked at each call: a profile, room or sandbox may have turned one off since. */
const guidesOf =
  ({ apps = null, canvasPlugins = null }: CanvasServerParts) =>
  (conversationId: string) =>
    onePerPlugin([...(apps?.guidesFor(conversationId) ?? []), ...(canvasPlugins?.guidesFor(conversationId) ?? [])]);

const CLAUDE_CODE_KEEPS_OF_INSTRUCTIONS = 4096;

/** Warns once, as the canvas server is built for each request. */
class CutInstructionsWarning {
  private warned = false;

  check(harness: HarnessId | undefined, instructions: string) {
    if (this.warned || harness !== "claude" || instructions.length <= CLAUDE_CODE_KEEPS_OF_INSTRUCTIONS) return;
    this.warned = true;
    console.warn(`The canvas server's instructions run to ${instructions.length} characters, and Claude Code keeps only the first ${CLAUDE_CODE_KEEPS_OF_INSTRUCTIONS}.`);
  }
}

/**
 * Copilot and DeepSeek Harness have no system prompt Mirador can append to, so the canvas use guidance Claude Code,
 * pi, Codex and Antigravity get there comes in the canvas server's instructions.
 */
export function canvasServerInstructions(harness: HarnessId | undefined, canvasUse: CanvasUse, assetsOrigin: string, plugins: CanvasPluginGuidance) {
  const parts = [canvasInstructions(assetsOrigin, plugins)];
  if ((harness === "copilot" || harness === "deepseek") && canvasUse === "often") parts.push(canvasUseGuidance(plugins));
  if (!namesItsOwnConversation(harness)) parts.push(titleGuidance());
  return parts.join("\n\n");
}

/** Forwards pages and questions made by brought agents on this computer to the room's host. */
export interface BroughtCanvasForwarder {
  forwardShow(conversationId: string, item: ShowItem): boolean;
  forwardAsk(conversationId: string, item: AskItem): boolean;
}

/** What the conversations' canvas servers are built from; a part left out is null, and Antigravity's ask wait its default. */
export interface CanvasServerParts {
  canvas: CanvasService;
  conversations: ConversationService;
  assetsOrigin: string;
  apps?: AppDocuments | null;
  canvasPlugins?: CanvasPlugins | null;
  catalog?: PluginCatalog | null;
  store?: Store | null;
  rooms?: RoomTools | null;
  roomsWorkspaces?: RoomsWorkspaces | null;
  broughtCanvas?: BroughtCanvasForwarder | null;
  broughtPlugins?: BroughtRoomPlugins | null;
  approveHostAction?: ApproveHostAction | null;
  antigravityAskWaitMs?: number;
  deepseekAskWaitMs?: number;
  keepWarmAskWaitMs?: number;
}

/**
 * A room's agent's conversation here, or that of an agent of yours brought into a room elsewhere, which gets only the
 * canvas's show and ask, the room's own tools for a room here, and those for a room's workspace elsewhere for an agent that works there.
 */
const worksForARoomHere = (store: Store | null, conversationId: string) => {
  const conversation = store?.findConversation(conversationId);
  return conversation !== undefined && worksForARoom(conversation);
};

/** A conversation of a room or workspace whose sandbox is on, whose agent runs in that sandbox's VM. */
const runsInASandboxHere = (store: Store | null, conversationId: string) => {
  const conversation = store?.findConversation(conversationId);
  return store !== null && conversation !== undefined && sandboxOfConversation(store, conversation) !== null;
};

/** Where a canvas request came from: this computer, or a sandbox's VM through its canvas socket. */
export type CanvasRequestFrom = "this-computer" | "sandbox";

function registerShowAndAskTools(
  server: McpServer,
  parts: CanvasServerParts,
  callingConversation: (ctx: ServerContext) => Promise<string>,
  {
    harness,
    roomId,
    reviewFree,
  }: {
    harness: HarnessId | undefined;
    roomId: string | undefined;
    reviewFree: ReturnType<typeof reviewFreeFor>;
  },
) {
  const {
    canvas,
    conversations,
    store = null,
    broughtCanvas = null,
    antigravityAskWaitMs = ANTIGRAVITY_ASK_WAIT_MS,
    deepseekAskWaitMs = DEEPSEEK_ASK_WAIT_MS,
    keepWarmAskWaitMs: warmAskWaitMs = keepWarmAskWaitMs(),
  } = parts;

  server.registerTool(
    "show",
    {
      description:
        "Render an HTML page in the user's browser canvas (diagrams, mockups, comparisons, charts, 3D). Prefer this over ASCII art or long text explanations, and draw diagrams on the page with HTML and CSS, inline SVG or Mermaid, never as ASCII art in a <pre>. The page runs sandboxed without network access; three.js, D3 and Mermaid are available (see the server instructions).",
      inputSchema: z.object({
        title: z.string().min(1).describe("Short title shown above the page."),
        html: z.string().min(1).describe("A complete HTML document or an HTML fragment with inline CSS/JS."),
      }),
      _meta: loadedUpFront,
      ...reviewFree,
    },
    async ({ title, html }, ctx) => {
      const caller = await callingConversation(ctx);
      const { item, render } = await canvas.show(caller, { title, html });
      const forwarded = item.kind === "show" && broughtCanvas?.forwardShow(caller, item) === true;
      return { content: [{ type: "text", text: forwarded ? `Shown on the room's canvas as item ${item.id}.` : describeRender(item.id, render) }] };
    },
  );

  server.registerTool(
    "ask",
    {
      description:
        "Ask the user to choose between options in their browser, optionally with an HTML preview per option and a shared HTML context page. The user can also type an answer of their own, so don't add an option such as \"Other\" for it. Use this instead of asking multiple-choice questions in plain text. Depending on the user's setting, the choice is returned as this tool's result or arrives as the user's next message (the result tells you which). When you have two or more things to ask, pass questions instead of question and options, one entry per question with its own options: the user answers them page by page, and all their answers come back together. Never fold several questions into one question, and never offer options such as \"Accept all\" or \"Change some answers\" that stand for several answers: the user then has no way to say which.",
      inputSchema: z.object({
        ...describedAskQuestionShape,
        question: z.string().optional().describe("The question, when you ask just one."),
        options: z.array(describedOptionSchema).max(8).optional().describe("The choices to the question, when you ask just one."),
        questions: z
          .array(z.object({ ...askQuestionShape, question: z.string().min(1), options: z.array(z.object(optionShape)).min(2).max(8) }))
          .max(10)
          .optional()
          .describe(
            "Two or more questions in the order to ask them, each with its own options; give these instead of question and options whenever you have more than one thing to ask. Leave empty or omit when asking just one question. Their fields mean what the single question's do.",
          ),
      }),
      _meta: loadedUpFront,
      ...reviewFree,
    },
    async ({ questions, question, options, ...rest }, ctx) => {
      const hasQuestions = questions !== undefined && questions.length > 0;
      if (!hasQuestions && (!question?.trim() || !options || options.length < 2)) return toolError("Give question and at least two options, or questions.");
      const request = hasQuestions ? severalQuestionsRequest(questions, rest.html) : { question: question!, options: options!, ...rest };
      const askedQuestions = "questions" in request ? request.questions : [request];
      if (askedQuestions.some(recommendsMoreThanCanBePicked)) return toolError(ONE_RECOMMENDED_WHERE_ONE_IS_PICKED);
      const caller = await callingConversation(ctx);
      const inRoom = Boolean(roomId || worksForARoomHere(store, caller));
      if (inRoom && askedQuestions.some(({ multiple }) => multiple)) return toolError(ONE_OPTION_EACH_IN_A_ROOM);
      canvas.takeBackBrokenAsks(caller);
      const takenBack = canvas.takeBackTurnAsks(caller);
      const noteTakenBack = (text: string, stillOpen: boolean) => (inRoom ? text : withTakenBackAsks(text, takenBack, { stillOpen }));
      const waitsForAnswer = conversations.get(caller).askMode !== "next-message";
      const item = canvas.openAsk(caller, withSomethingElse(request), { awaitsToolResult: waitsForAnswer });
      broughtCanvas?.forwardAsk(caller, item);
      if (!waitsForAnswer) {
        const pageErrors = await canvas.errorsOfOpeningPages(item);
        return { content: [{ type: "text", text: noteTakenBack(describeAsk(pageErrors, canvas.takeAskSpills(item.id)), true) }] };
      }
      const askLimits = [
        ...(harness === "antigravity" ? [antigravityAskWaitMs] : []),
        ...(harness === "deepseek" ? [deepseekAskWaitMs] : []),
        ...(conversations.keepsCacheWarm?.(caller) ? [warmAskWaitMs] : []),
      ];
      const askWaitLimitMs = askLimits.length > 0 ? Math.min(...askLimits) : null;
      const toolUseId = reportedToolCallOf(ctx);
      const answer = await withProgressHeartbeat(ctx, "Waiting for the user's choice", () => canvas.waitForAnswerDuringTurn(item, ctx.mcpReq.signal, askWaitLimitMs, toolUseId));
      if (!isGivenUp(answer) && toolUseId) canvas.keepClassifierNote(caller, toolUseId, item, answer);
      const spills = canvas.takeAskSpills(item.id);
      const text = isGivenUp(answer)
        ? noteTakenBack(whyNoAnswerYet(answer, spills), true)
        : noteTakenBack(withPageSpills(withPageErrors(answerAsToolResult(answer), canvas.takeAskErrors(item.id)), spills, FOR_NEXT_PAGES), false);
      return { content: [{ type: "text", text }] };
    },
  );
}

function registerOwnerTools(
  server: McpServer,
  parts: CanvasServerParts,
  callingConversation: (ctx: ServerContext) => Promise<string>,
  {
    reviewFree,
    registerPlugins,
    includeLand,
    allowedApps,
    enableableFor,
    includePluginEnable = false,
  }: {
    reviewFree: ReturnType<typeof reviewFreeFor>;
    registerPlugins: () => void;
    includeLand: boolean;
    allowedApps?: readonly string[];
    enableableFor?: (conversationId: string) => EnableablePlugin[];
    includePluginEnable?: boolean;
  },
) {
  const { canvas, conversations, apps = null, canvasPlugins = null, catalog = null, store = null } = parts;

  server.registerTool(
    "when_done",
    {
      description: jobWaitToolDescription(),
      inputSchema: z.object({
        pid: z.number().optional().describe(`The process to wait for, by the pid \`$!\` gave right after you started it. ${BACKGROUNDED_COMMAND_NEEDS_NO_WAIT}`),
        container: z.string().optional().describe("Or the Docker or Podman container to wait for, by its name or id."),
        host: z.string().optional().describe("For a job on another machine: user@host, or a name from your ssh config. Mirador checks on it over ssh."),
        message: z.string().optional().describe("Your instruction for picking up the work once the job ends. Without one, the message says the job ended."),
        resume: z
          .boolean()
          .optional()
          .describe("false when the user should decide what happens next: Mirador then only tells them, and you get nothing. True by default."),
      }),
      _meta: loadedUpFront,
      ...reviewFree,
    },
    async (input, ctx) => {
      const request = jobWaitToolRequest(input);
      if (typeof request === "string") return toolError(request);
      try {
        return { content: [{ type: "text", text: waitSetUpReply(await conversations.waitForJob(await callingConversation(ctx), request)) }] };
      } catch (error) {
        if (error instanceof JobWaitRefused) return toolError(error.message);
        throw error;
      }
    },
  );

  server.registerTool(
    TITLE_CONVERSATION_TOOL,
    {
      description:
        "Name this conversation in Mirador's sidebar, which otherwise shows the first line of the user's message. Call it once, when the first turn's work is done, with a few words saying what the conversation is about. A name the user gives the conversation always stays.",
      inputSchema: z.object({
        title: z.string().min(1).describe("A few words saying what this conversation is about, in the language the user writes in."),
      }),
      _meta: loadedUpFront,
      ...reviewFree,
    },
    async ({ title }, ctx) => {
      const named = conversations.retitleFromAgent(await callingConversation(ctx), title);
      const text = named === null ? "The user has named this conversation; their name stays." : `This conversation is now titled “${named}”.`;
      return { content: [{ type: "text", text }] };
    },
  );

  if (hasAllowedApps(apps, allowedApps)) {
    registerAppTools(server, apps, conversations, callingConversation, allowedApps);
  }
  registerPlugins();
  if (installedGuides(parts).length > 0) registerPluginGuideTool(server, guidesOf(parts), callingConversation, { _meta: loadedUpFront, ...reviewFree });
  if (includePluginEnable && enableableFor) registerPluginEnableTool(server, canvas, store, enableableFor, callingConversation);
  if (catalog && catalog.notInstalled().length > 0) registerPluginInstallTool(server, catalog, canvas, callingConversation);
  if (store) registerUsageStatsTool(server, store, callingConversation, () => canvasPlugins?.toolTitles() ?? {}, reviewFree);
  if (store) registerPlanUsageTool(server, store, conversations, callingConversation, reviewFree);
  if (store) registerPlanUsageAlertTool(server, conversations, callingConversation, reviewFree);
  if (store) registerProfilesTool(server, store, conversations, callingConversation, reviewFree);
  if (includeLand) registerLandTool(server, conversations, callingConversation, loadedUpFront);
}

function buildOpencodeProfileCanvasServer(profileId: string, worktree: boolean, parts: CanvasServerParts, cutInstructionsWarning: CutInstructionsWarning) {
  const { conversations, assetsOrigin, apps = null, canvasPlugins = null, catalog = null, store = null } = parts;
  const plugins = canvasPlugins?.guidanceForProfile(profileId) ?? NO_CANVAS_PLUGINS;
  const instructions = canvasServerInstructions("opencode", store?.canvasUse() ?? "often", assetsOrigin, withAppTools(plugins, apps, catalog));
  cutInstructionsWarning.check("opencode", instructions);
  const server = new McpServer({ name: CANVAS_SERVER_NAME, version: MIRADOR_VERSION }, { instructions });

  const callingConversation = async ({ mcpReq }: ServerContext) => {
    const sessionId = mcpReq._meta?.[OPENCODE_SESSION_META];
    const caller = typeof sessionId === "string" ? await conversations.conversationOfSession(sessionId) : undefined;
    if (caller === undefined) throw new Error(CALLER_UNKNOWN);
    const target = store?.findConversation(caller);
    if (
      !target ||
      target.harness !== "opencode" ||
      target.profileId !== profileId ||
      worksForARoom(target) ||
      runsInASandboxHere(store, caller) ||
      (worktree && !target.worktree)
    ) {
      throw new Error(CALLER_ELSEWHERE);
    }
    return caller;
  };
  everyToolFindingItsCallerFirst(server, callingConversation);
  registerShowAndAskTools(server, parts, callingConversation, { harness: "opencode", roomId: undefined, reviewFree: {} });
  const enableableOf = (callerId: string) =>
    canvasPlugins?.enableableFor(callerId) ?? (apps && typeof apps.enableableFor === "function" ? apps.enableableFor(callerId) : []);
  registerOwnerTools(server, parts, callingConversation, {
    reviewFree: {},
    registerPlugins: () => canvasPlugins?.registerToolsForProfile(server, profileId, callingConversation),
    includeLand: worktree,
    enableableFor: enableableOf,
    includePluginEnable: Boolean(
      (canvasPlugins?.enableableForProfile(profileId).length ?? 0) > 0 ||
        (store && Object.values(store.pluginWorkspaceDefaults()).includes("chosen")) ||
        (apps && typeof apps.manifestWorkspaceDefaults === "function" && Object.values(apps.manifestWorkspaceDefaults()).includes("chosen")),
    ),
  });
  return server;
}

function buildCanvasServer(conversationId: string, parts: CanvasServerParts, cutInstructionsWarning: CutInstructionsWarning, from: CanvasRequestFrom) {
  const {
    conversations,
    assetsOrigin,
    apps = null,
    canvasPlugins = null,
    catalog = null,
    store = null,
    rooms = null,
    roomsWorkspaces = null,
    broughtPlugins = null,
    approveHostAction = null,
  } = parts;
  const conversation = store?.findConversation(conversationId);
  const harness = conversation?.harness;
  const reviewFree = reviewFreeFor(harness);
  const { roomId, worksInRoomsWorkspace, broughtIntoRoom } = conversation ?? {};
  const inHostRoom = typeof roomId === "string";
  const roomPlugins = inHostRoom ? (store?.findRoom(roomId)?.plugins ?? []) : [];
  const roomHasApps = inHostRoom && hasApps(apps) && apps.installedFor(roomPlugins).length > 0;
  const inWorkspaceSandbox = !inHostRoom && !worksForARoomHere(store, conversationId) && runsInASandboxHere(store, conversationId);
  const workspaceSandboxPlugins = inWorkspaceSandbox && conversation ? (store?.findWorkspace(conversation.workspaceId)?.sandboxPlugins ?? []) : [];
  const workspaceSandboxHasApps = inWorkspaceSandbox && hasApps(apps) && apps.installedFor(workspaceSandboxPlugins).length > 0;
  const broughtCatalog = broughtIntoRoom === true && from === "this-computer" ? (broughtPlugins?.pluginCatalogFor(conversationId) ?? null) : null;
  const showAndAskAlone = worksForARoomHere(store, conversationId) || from === "sandbox" || runsInASandboxHere(store, conversationId);
  const plugins = canvasPlugins?.guidanceFor(conversationId) ?? NO_CANVAS_PLUGINS;
  const pluginsHere = getsPluginLinesInSystemPrompt(harness) ? withoutPluginLines(plugins) : plugins;
  const broughtGuidance: CanvasPluginGuidance = broughtCatalog
    ? { ...NO_CANVAS_PLUGINS, instructions: broughtCatalog.instructions, toolNames: broughtCatalog.tools.map(({ name }) => name) }
    : NO_CANVAS_PLUGINS;
  const workspaceApps =
    !inHostRoom && !inWorkspaceSandbox && !showAndAskAlone && conversation && apps && typeof apps.enabledInWorkspace === "function"
      ? apps.enabledInWorkspace(conversation.workspaceId)
      : undefined;
  const instructions = inHostRoom
    ? canvasInstructions(assetsOrigin, roomHasApps ? withAppTools(pluginsHere, apps, catalog, roomPlugins) : pluginsHere)
    : inWorkspaceSandbox
      ? canvasInstructions(assetsOrigin, workspaceSandboxHasApps ? withAppTools(pluginsHere, apps, catalog, workspaceSandboxPlugins) : pluginsHere)
      : broughtCatalog
        ? canvasInstructions(assetsOrigin, broughtGuidance)
        : showAndAskAlone
          ? canvasInstructions(assetsOrigin)
          : canvasServerInstructions(harness, store?.canvasUse() ?? "often", assetsOrigin, withAppTools(pluginsHere, apps, catalog, workspaceApps));
  cutInstructionsWarning.check(harness, instructions);
  const server = new McpServer({ name: CANVAS_SERVER_NAME, version: MIRADOR_VERSION }, { instructions });

  /**
   * The conversations on one opencode agent process each add their canvas server under the same name, and opencode keeps
   * only the last one added: every call reaches that conversation's address, whichever conversation made it. opencode 2
   * names the session that calls, which finds its conversation; a session that finds none is refused. A conversation
   * that works for a room, or runs in a sandbox, runs on an agent process of its own, so its address serves it alone,
   * and no other conversation's address serves one that works for a room.
   */
  const sharesOpencodeProcess = (callerId: string) => {
    if (harness !== "opencode") return false;
    const caller = store?.findConversation(callerId);
    return (
      caller !== undefined &&
      caller.harness === "opencode" &&
      caller.profileId === conversation?.profileId &&
      !worksForARoom(caller) &&
      !runsInASandboxHere(store, callerId)
    );
  };
  const callingConversation = async ({ mcpReq }: ServerContext) => {
    const sessionId = mcpReq._meta?.[OPENCODE_SESSION_META];
    const caller = sessionId === undefined ? conversationId : typeof sessionId === "string" ? await conversations.conversationOfSession(sessionId) : undefined;
    if (caller === undefined) throw new Error(CALLER_UNKNOWN);
    if (caller !== conversationId && (showAndAskAlone || !sharesOpencodeProcess(caller))) throw new Error(CALLER_ELSEWHERE);
    return caller;
  };
  everyToolFindingItsCallerFirst(server, callingConversation);
  registerShowAndAskTools(server, parts, callingConversation, { harness, roomId, reviewFree });

  if (showAndAskAlone) {
    if (inHostRoom && rooms) registerRoomTools(server, rooms, callingConversation, { _meta: loadedUpFront, ...reviewFree });
    if (inHostRoom && roomHasApps && apps) registerAppTools(server, apps, conversations, callingConversation, roomPlugins, approveHostAction ?? undefined);
    if (inHostRoom) canvasPlugins?.registerTools(server, conversationId, callingConversation, reviewFree);
    if (inWorkspaceSandbox && workspaceSandboxHasApps && apps) registerAppTools(server, apps, conversations, callingConversation, workspaceSandboxPlugins);
    if (inWorkspaceSandbox && workspaceSandboxPlugins.length > 0) canvasPlugins?.registerTools(server, conversationId, callingConversation, reviewFree);
    if ((inHostRoom || inWorkspaceSandbox) && guidesOf(parts)(conversationId).length > 0) registerPluginGuideTool(server, guidesOf(parts), callingConversation, { _meta: loadedUpFront, ...reviewFree });
    if (worksInRoomsWorkspace && roomsWorkspaces && from === "this-computer") registerRoomWorkspaceTools(server, roomsWorkspaces, callingConversation, { _meta: loadedUpFront, ...reviewFree });
    if (broughtIntoRoom === true && broughtPlugins && from === "this-computer") registerBroughtPluginTools(server, broughtPlugins, conversationId, callingConversation, { _meta: loadedUpFront, ...reviewFree });
    return server;
  }

  const enableableOf = (callerId: string) =>
    canvasPlugins?.enableableFor(callerId) ?? (apps && typeof apps.enableableFor === "function" ? apps.enableableFor(callerId) : []);
  registerOwnerTools(server, parts, callingConversation, {
    reviewFree,
    registerPlugins: () => canvasPlugins?.registerTools(server, conversationId, callingConversation, reviewFree),
    includeLand: Boolean(store?.findConversation(conversationId)?.worktree),
    allowedApps: workspaceApps,
    enableableFor: enableableOf,
    includePluginEnable: enableableOf(conversationId).length > 0,
  });

  return server;
}

/**
 * Each conversation's canvas server, built anew for each request, so what it offers follows the conversation's room and
 * workspace as they are then. A sandbox's VM reaches its own handlers, whose agents get show and ask alone, and the room's
 * own tools in a room, whatever their room or workspace says by then: nothing that acts on this computer.
 */
export class CanvasMcpEndpoints {
  private readonly handlers: Record<CanvasRequestFrom, Map<string, McpHttpHandler>> = { "this-computer": new Map(), sandbox: new Map() };
  /** Shared canvas servers for non-room, non-sandbox opencode processes, keyed by `${profileId}:${worktree ? "worktree" : "main"}`. */
  private readonly opencodeProfiles = new Map<string, McpHttpHandler>();
  private readonly cutInstructionsWarning = new CutInstructionsWarning();

  constructor(private readonly parts: CanvasServerParts) {}

  handle(conversationId: string, request: Request) {
    return this.handlerFor(conversationId, "this-computer").fetch(request);
  }

  handleFromSandbox(conversationId: string, request: Request) {
    return this.handlerFor(conversationId, "sandbox").fetch(request);
  }

  handleOpencodeProfile(profileId: string, worktree: boolean, request: Request) {
    return this.opencodeProfileHandlerFor(profileId, worktree).fetch(request);
  }

  forget(conversationId: string) {
    Object.values(this.handlers).forEach((handlers) => handlers.delete(conversationId));
  }

  forgetDeletedOpencodeProfiles() {
    for (const key of [...this.opencodeProfiles.keys()]) {
      const profileId = key.slice(0, key.lastIndexOf(":"));
      if (!this.parts.store?.findProfile(profileId)) this.opencodeProfiles.delete(key);
    }
  }

  /** The profile's conversations list their tools again, once a save turned one of its plugins on or off; Claude Code does at once. */
  toolsChangedForProfile(profileId: string) {
    for (const handlers of Object.values(this.handlers)) {
      for (const [conversationId, handler] of handlers) {
        if (this.parts.store?.findConversation(conversationId)?.profileId === profileId) handler.notify.toolsChanged();
      }
    }
    this.opencodeProfiles.get(`${profileId}:main`)?.notify.toolsChanged();
    this.opencodeProfiles.get(`${profileId}:worktree`)?.notify.toolsChanged();
  }

  /** The room's conversations list their tools again, on this computer and in its sandbox, once its enabled plugins change. */
  toolsChangedForRoom(roomId: string) {
    for (const handlers of Object.values(this.handlers)) {
      for (const [conversationId, handler] of handlers) {
        if (this.parts.store?.findConversation(conversationId)?.roomId === roomId) handler.notify.toolsChanged();
      }
    }
  }

  /** The workspace sandbox's conversations list their tools again once its opted-in plugins change. */
  toolsChangedForWorkspaceSandbox(workspaceId: string) {
    const owner = workspaceSandbox(workspaceId);
    for (const handlers of Object.values(this.handlers)) {
      for (const [conversationId, handler] of handlers) {
        const conversation = this.parts.store?.findConversation(conversationId);
        if (conversation && belongsToSandbox(conversation, owner)) handler.notify.toolsChanged();
      }
    }
  }

  /** The workspace's normal conversations list their tools again once its enabled plugins change. */
  toolsChangedForWorkspace(workspaceId: string) {
    for (const handlers of Object.values(this.handlers)) {
      for (const [conversationId, handler] of handlers) {
        const conversation = this.parts.store?.findConversation(conversationId);
        if (conversation && conversation.workspaceId === workspaceId && !worksForARoom(conversation) && !runsInASandboxHere(this.parts.store ?? null, conversationId)) {
          handler.notify.toolsChanged();
        }
      }
    }
    for (const handler of this.opencodeProfiles.values()) handler.notify.toolsChanged();
  }

  /** Every normal conversation lists its tools again once a plugin's global workspace default changes. */
  toolsChangedForAllWorkspaces() {
    for (const handlers of Object.values(this.handlers)) {
      for (const [conversationId, handler] of handlers) {
        const conversation = this.parts.store?.findConversation(conversationId);
        if (conversation && !worksForARoom(conversation) && !runsInASandboxHere(this.parts.store ?? null, conversationId)) {
          handler.notify.toolsChanged();
        }
      }
    }
    for (const handler of this.opencodeProfiles.values()) handler.notify.toolsChanged();
  }

  /** One conversation (e.g. a brought agent whose remote room's plugins changed) lists its tools again. */
  toolsChangedForConversation(conversationId: string) {
    this.handlers["this-computer"].get(conversationId)?.notify.toolsChanged();
  }

  private handlerFor(conversationId: string, from: CanvasRequestFrom) {
    const handlers = this.handlers[from];
    let handler = handlers.get(conversationId);
    if (!handler) {
      handler = createMcpHandler(() => buildCanvasServer(conversationId, this.parts, this.cutInstructionsWarning, from));
      handlers.set(conversationId, handler);
    }
    return handler;
  }

  private opencodeProfileHandlerFor(profileId: string, worktree: boolean) {
    const key = `${profileId}:${worktree ? "worktree" : "main"}`;
    let handler = this.opencodeProfiles.get(key);
    if (!handler) {
      handler = createMcpHandler(() => buildOpencodeProfileCanvasServer(profileId, worktree, this.parts, this.cutInstructionsWarning));
      this.opencodeProfiles.set(key, handler);
    }
    return handler;
  }
}
