import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { scratchPath } from "./test-host.ts";

type ContentBlock = { type: string; text?: string; tool_use_id?: string; content?: string | { type: string; text?: string }[]; source?: { media_type?: string } };

type MessagesRequest = {
  model: string;
  stream?: boolean;
  system?: string | { text: string }[];
  tools?: { name: string }[];
  messages: { role: string; content: string | ContentBlock[] }[];
};

type Answer =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use" | "server_tool_use"; id: string; name: string; input: Record<string, unknown> };

const systemTextOf = ({ system }: MessagesRequest) => (typeof system === "string" ? system : (system ?? []).map(({ text }) => text).join("\n"));

const textOf = (content: MessagesRequest["messages"][number]["content"]) =>
  typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("");

const imageTypesIn = (content: MessagesRequest["messages"][number]["content"]) =>
  typeof content === "string" ? [] : content.filter(({ type }) => type === "image").map(({ source }) => source?.media_type ?? "");

/** What a reply quotes: the newest text the user typed, after Claude Code's system reminders and Mirador's restart notes. */
const lastTypedText = ({ messages }: MessagesRequest) =>
  textOf(messages.findLast(({ role }) => role === "user")?.content ?? "")
    .split(/(?:<\/system-reminder>|<\/mirador-restart>)/)
    .at(-1)!
    .trim();

const asksAfterCutOff = ({ messages }: MessagesRequest) => textOf(messages.findLast(({ role }) => role === "user")?.content ?? "").includes(CUT_OFF_NOTICE);

/** A tool's result as the tool gave it: Claude Code may add its system reminders, such as how many tokens are left, after it. */
const withoutSystemReminders = (text: string) => text.replace(/\s*<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();

/** What the tools called with `CALL` gave back, when the user's newest message carries their results. */
const resultsOfCalls = ({ messages }: MessagesRequest) => {
  const content = messages.findLast(({ role }) => role === "user")?.content ?? "";
  if (typeof content === "string") return null;
  const results = content.filter(({ type, tool_use_id }) => type === "tool_result" && tool_use_id?.startsWith(CALL_ID));
  if (results.length === 0) return null;
  return results
    .map(({ content: result }) => withoutSystemReminders(typeof result === "string" ? result : (result ?? []).map(({ text }) => text ?? "").join("")))
    .join("\n");
};

const CALL = "CALL ";
const CALL_ID = "toolu_fake_call_";
const BACKGROUND = "BACKGROUND ";
const RUN = "RUN ";
const SUBAGENT = "SUBAGENT ";
const FOREGROUND_SUBAGENT = "FOREGROUND SUBAGENT ";
const ADVISOR_AFTER_BASH = "ADVISOR AFTER BASH ";
const ADVISOR_CUT_OFF = "ADVISOR CUT OFF ";
/** How Claude Code's own message, a system reminder since 2.1.331, begins when it asks again after a reply stopped streaming. */
const CUT_OFF_NOTICE = "Your response above was cut off mid-stream";
const WRITE = "WRITE ";
const KEEP_WRITING = "KEEP WRITING ";
const LIMITED_SUBAGENT = "LIMITED SUBAGENT ";
const LIMITED_SUBAGENT_RUNS_FOR_MS = 1500;

/** The background subagent `LIMITED SUBAGENT ` starts: its request is refused a moment after both it and another request have come. */
type LimitedSubagent = { prompt: string; refuse?: () => void; limitReached: boolean; refusing?: ReturnType<typeof setTimeout> };

const offersBash = ({ tools }: MessagesRequest) => (tools ?? []).some(({ name }) => name === "Bash");

const offersAgent = ({ tools }: MessagesRequest) => (tools ?? []).some(({ name }) => name === "Agent");

/** Claude Code asks for a session's title, as it reads the first prompt, with no tools offered. */
const asksForTitle = ({ tools }: MessagesRequest) => (tools ?? []).length === 0;

/** A request Claude Code makes on its own once a command it ran in the background ends. */
const answersEndedBackgroundCommand = ({ messages }: MessagesRequest) => {
  const content = messages.findLast(({ role }) => role === "user")?.content ?? "";
  return textOf(content).includes("<task-notification>") && (typeof content === "string" || content.every(({ type }) => type === "text"));
};

/**
 * Claude's Messages API for a subscription that Claude Code believes it signs in to (CLAUDE_CODE_OAUTH_TOKEN): while
 * `limited`, every request is refused the way the API refuses once a usage limit is reached; while `failing`, it fails
 * the way a gateway in front of the API does when it cannot reach it, with a 502; otherwise each reply
 * quotes the user's newest message. A message starting with `RUN ` runs the rest as a Bash command, and one starting
 * with `BACKGROUND ` runs it in the background; once a background command or subagent ends, the reply to Claude Code's
 * notification of it waits until `answerEndedCommands`, then runs `true` in Bash, so the turn Claude Code started on its
 * own asks for one more reply after it. A message starting with `ADVISOR AFTER BASH ` runs the rest in Bash and calls
 * the advisor after it in the same reply, and never answers that call, though the real API would at the start of the next
 * reply, so that call gets no result. A message starting
 * with `ADVISOR CUT OFF ` calls the advisor in a reply that only pings after the call, then goes quiet at
 * `stallAdvisorReply`, so the call gets no result; once Claude Code gives up on that reply and asks again, it runs the
 * rest in Bash. A message starting with `KEEP WRITING ` streams the rest as the reply, which then only pings and never
 * ends, until Claude Code drops it. A message
 * starting with `WRITE ` writes the file whose absolute path follows with the words after it. A message
 * starting with `SUBAGENT ` has a subagent do the rest in the background, on the model Claude Code picks for it, and one
 * starting with `FOREGROUND SUBAGENT ` has it do the rest while the agent waits for it. A message starting with
 * `CALL ` calls the tool named after it with the JSON input that follows, such as `CALL mcp__canvas__ask {"question": …}`,
 * and each further line starting with `CALL ` calls one more in the same reply; the reply to their results is
 * `Result: ` and what they gave back, or the text after a last line starting with `THEN `. While `replySuffix` is set,
 * every reply in text ends with it. While `contextTokens` is
 * set, answers report it as their input usage, so Claude Code compacts its context on the next request; a message equal
 * to `refuseAfterCompaction` is answered with a Bash call so the turn keeps going after the compaction, and every
 * request after it runs into the usage limit. A message starting with `LIMITED SUBAGENT ` starts a subagent in the
 * background that does the rest. The agent ends its turn at once, and the subagent's request waits for
 * `limitTheSubagent`, then a moment more, before it is refused with the usage limit, the way the limit reached a live
 * turn; every request after it is refused too. While `subagentWhenNotified` is set, the reply to the next such
 * notification starts a background subagent that runs it in Bash, as Claude Code does between the user's turns.
 */
/** Claude Code counts the tokens of its prompt's parts on its own; a rough count serves, and it is no message to answer. */
const countTokens = (body: string, response: ServerResponse) =>
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: Math.ceil(body.length / 4) }));

export class FakeClaudeApi {
  limited = true;
  failing = false;
  /** When set, every answer reports this many input tokens, so Claude Code thinks its context grew this big and compacts it. */
  contextTokens: number | null = null;
  /** Answers this message with a Bash call that keeps the same turn going, and refuses every request after it with the usage limit. */
  refuseAfterCompaction: string | null = null;
  /** When the limit resets, in epoch seconds; Claude Code shows it as "resets 6:20pm (Europe/Budapest)". */
  resetsAt = Math.floor(Date.now() / 1000) + 3 * 60 * 60;
  /** The plan's usage limits each answer reports, as shares of 0 to 1, and when they start over, in epoch seconds. */
  planUsage: { fiveHour: number; fiveHourResetsAt: number; sevenDay: number; sevenDayResetsAt: number } | null = null;
  /** The kind of prompt cache every answer says it wrote, as the API does: one that lives an hour, or five minutes. */
  cacheWritten: "ephemeral_1h_input_tokens" | "ephemeral_5m_input_tokens" | null = null;
  /** How much of the prompt every answer says it read from the cache, as one in a long conversation would. */
  cacheRead = 0;
  /** The text the user typed last in each request that asked for a prompt cache that lives an hour. */
  readonly oneHourCacheAsked: string[] = [];
  /** The `CALL ` message that stands for any message holding these words, as a task's do that a room quotes to an agent. */
  readonly callsWhenSaid = new Map<string, string>();
  /** The command a background subagent runs, which the reply to the next notification of an ended background command starts instead of waiting; cleared once used. */
  subagentWhenNotified: string | null = null;
  /** Ends every reply in text, e.g. with a question for the user. */
  replySuffix = "";
  readonly answered: string[] = [];
  /** What the tools called with `CALL` gave back, one entry per request that carried their results. */
  readonly callResults: string[] = [];
  /** The settings folder of a profile built with `subscriptionEnvironment`: empty, so the user's own ~/.claude stays out of the run. */
  readonly claudeConfigDir = scratchPath("claude-config");
  /** The system prompt each request carried, by the text the user typed last. */
  readonly systemPrompts = new Map<string, string>();
  /** The user's newest message as Claude Code sent it, with the context it adds, by the text the user typed. */
  readonly userMessages = new Map<string, string>();
  /** The media type of each image the user's newest message carried, by the text the user typed. */
  readonly images = new Map<string, string[]>();
  /** The tools each request but a title's offered, by name, by the text the user typed last. */
  readonly tools = new Map<string, string[]>();
  /** The model each request asked for, by the text the user typed last; a subagent's request goes by its prompt. */
  readonly models = new Map<string, string>();
  /** Every request's messages, role by role: what the agent's own history held when it answered. */
  readonly history: string[][] = [];
  readonly refused: string[] = [];
  /** The text the user typed last in each request held since `hold`. */
  readonly held: string[] = [];
  /** Every request held since `hold`, its messages role by role: what the agent's history held when it asked. */
  readonly heldRequests: string[][] = [];
  private server?: Server;
  private limitedSubagent: LimitedSubagent | null = null;
  private heldReplies: (() => void)[] | null = null;
  private heldNotificationReplies: (() => void)[] = [];
  private replies = 0;
  /** The command `ADVISOR CUT OFF ` runs once Claude Code asks again after its reply stopped streaming. */
  private runAfterCutOff: string | null = null;
  private stopPinging = () => {};
  /** The `THEN ` reply of each reply of tool calls, by the id its calls' ids start with. */
  private readonly repliesAfterCalls = new Map<string, string>();

  async start() {
    mkdirSync(this.claudeConfigDir, { recursive: true });
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (request.method !== "POST" || !request.url!.startsWith("/v1/messages")) return response.writeHead(200).end("{}");
        const body = Buffer.concat(chunks).toString();
        if (request.url!.startsWith("/v1/messages/count_tokens")) return countTokens(body, response);
        this.reply(JSON.parse(body) as MessagesRequest, response);
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
  }

  get url() {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  stop() {
    rmSync(this.claudeConfigDir, { recursive: true, force: true });
    this.server?.close();
  }

  /**
   * Keeps every reply but a title's waiting from now on, so a turn stays running until `answerHeld`. The title Claude
   * Code asks for at a first prompt quotes that prompt, so held it would pass for the turn's own request in `held`.
   */
  hold() {
    if (this.heldReplies) return;
    this.held.length = 0;
    this.heldRequests.length = 0;
    this.heldReplies = [];
  }

  /** Sends the replies held since `hold`, and answers at once again. */
  answerHeld() {
    const held = this.heldReplies ?? [];
    this.heldReplies = null;
    held.forEach((answer) => answer());
  }

  /** The reply of `ADVISOR CUT OFF ` stops pinging, so Claude Code gives up on it once its stream idle timeout passes. */
  stallAdvisorReply() {
    this.stopPinging();
  }

  /** How many replies to notifications of ended background commands wait for `answerEndedCommands`. */
  get endedCommandsWaiting() {
    return this.heldNotificationReplies.length;
  }

  answerEndedCommands() {
    this.heldNotificationReplies.splice(0).forEach((answer) => answer());
  }

  private reply(body: MessagesRequest, response: ServerResponse) {
    if (this.heldReplies && !asksForTitle(body)) {
      this.held.push(lastTypedText(body));
      this.heldRequests.push(body.messages.map(({ role, content }) => `${role}: ${textOf(content)}`));
      return void this.heldReplies.push(() => this.reply(body, response));
    }
    const typed = lastTypedText(body);
    this.systemPrompts.set(typed, systemTextOf(body));
    this.userMessages.set(typed, textOf(body.messages.findLast(({ role }) => role === "user")?.content ?? ""));
    this.images.set(typed, imageTypesIn(body.messages.findLast(({ role }) => role === "user")?.content ?? ""));
    this.history.push(body.messages.map(({ role, content }) => `${role}: ${textOf(content)}`));
    this.models.set(typed, body.model);
    if (JSON.stringify(body).includes('"ttl":"1h"')) this.oneHourCacheAsked.push(typed);
    if (!asksForTitle(body)) this.tools.set(typed, body.tools!.map(({ name }) => name));
    if (this.failing) {
      this.refused.push(typed);
      response.writeHead(502, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: "<urlopen error [Errno 8] nodename nor servname provided, or not known>" }));
    }
    const subagent = this.limitedSubagent;
    if (subagent && typed === subagent.prompt) {
      subagent.refuse = () => this.refuseLimitedSubagent(typed, response);
      return this.refuseLimitedSubagentSoon(subagent);
    }
    if (this.limited) return this.refuseWithLimit(typed, response);
    if (this.refuseAfterCompaction === typed) {
      this.refuseAfterCompaction = null;
      this.limited = true;
      this.contextTokens = null;
      this.answered.push(typed);
      return this.send(body, response, [this.bashCall("true", false)]);
    }
    if (offersAgent(body) && this.subagentWhenNotified !== null && answersEndedBackgroundCommand(body)) {
      const command = this.subagentWhenNotified;
      this.subagentWhenNotified = null;
      return this.send(body, response, [this.agentCall(`${RUN}${command}`, true)]);
    }
    if (offersBash(body) && answersEndedBackgroundCommand(body)) return void this.heldNotificationReplies.push(() => this.send(body, response, [this.bashCall("true", false)]));
    this.answered.push(typed);
    if (offersAgent(body) && typed.startsWith(LIMITED_SUBAGENT)) {
      const prompt = typed.slice(LIMITED_SUBAGENT.length);
      this.limitedSubagent = { prompt, limitReached: false };
      const agent: Answer = { type: "tool_use", id: `toolu_fake_${this.replies + 1}`, name: "Agent", input: { description: "Scripted subagent", prompt, subagent_type: "general-purpose", run_in_background: true } };
      return this.send(body, response, [agent]);
    }
    if (offersAgent(body) && typed.startsWith(SUBAGENT)) return this.send(body, response, [this.agentCall(typed.slice(SUBAGENT.length), true)]);
    if (offersAgent(body) && typed.startsWith(FOREGROUND_SUBAGENT)) return this.send(body, response, [this.agentCall(typed.slice(FOREGROUND_SUBAGENT.length), false)]);
    const results = resultsOfCalls(body);
    if (results !== null) {
      this.callResults.push(results);
      return this.send(body, response, [{ type: "text", text: this.replyAfterCalls(body) ?? `Result: ${results}` }]);
    }
    if (typed.startsWith(CALL)) return this.send(body, response, this.toolCalls(typed));
    const callsForTheseWords = [...this.callsWhenSaid].find(([words]) => typed.includes(words))?.[1];
    if (callsForTheseWords !== undefined && !asksForTitle(body)) return this.send(body, response, this.toolCalls(callsForTheseWords));
    if (offersBash(body) && typed.startsWith(ADVISOR_CUT_OFF) && this.runAfterCutOff === null) {
      this.runAfterCutOff = typed.slice(ADVISOR_CUT_OFF.length);
      return this.send(body, response, [this.advisorCall()], { pingsAfterBlocks: true });
    }
    if (this.runAfterCutOff !== null && asksAfterCutOff(body)) {
      const command = this.runAfterCutOff;
      this.runAfterCutOff = null;
      return this.send(body, response, [this.bashCall(command, false)]);
    }
    if (body.stream && typed.startsWith(KEEP_WRITING)) return this.send(body, response, [{ type: "text", text: typed.slice(KEEP_WRITING.length) }], { pingsAfterBlocks: true });
    this.send(body, response, this.answerTo(typed, offersBash(body)));
  }

  /**
   * The `LIMITED SUBAGENT` subagent runs into the limit: call it once the page shows the agent's answer, as the agent
   * has ended its own part of the turn then. A loaded Windows runner can take longer than any fixed wait to get there.
   */
  limitTheSubagent() {
    const subagent = this.limitedSubagent;
    if (!subagent) throw new Error("No LIMITED SUBAGENT subagent is running.");
    subagent.limitReached = true;
    this.refuseLimitedSubagentSoon(subagent);
  }

  /** Whichever comes first, the subagent's request or the limit, waits for the other, then a moment more. */
  private refuseLimitedSubagentSoon(subagent: LimitedSubagent) {
    if (!subagent.refuse || !subagent.limitReached || subagent.refusing) return;
    subagent.refusing = setTimeout(subagent.refuse, LIMITED_SUBAGENT_RUNS_FOR_MS);
  }

  /** The agent has ended its turn by now, and the subagent it left running is the first to run into the limit; every request after its is refused too. */
  private refuseLimitedSubagent(typed: string, response: ServerResponse) {
    this.limitedSubagent = null;
    this.limited = true;
    this.refuseWithLimit(typed, response);
  }

  private refuseWithLimit(typed: string, response: ServerResponse) {
    this.refused.push(typed);
    response.writeHead(429, { "content-type": "application/json", ...this.limitHeaders() });
    response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Rate limited" } }));
  }

  private answerTo(typed: string, bashOffered: boolean): Answer[] {
    if (bashOffered && typed.startsWith(RUN)) return [this.bashCall(typed.slice(RUN.length), false)];
    if (bashOffered && typed.startsWith(BACKGROUND)) return [this.bashCall(typed.slice(BACKGROUND.length), true)];
    if (bashOffered && typed.startsWith(ADVISOR_AFTER_BASH)) return [this.bashCall(typed.slice(ADVISOR_AFTER_BASH.length), false), this.advisorCall()];
    if (bashOffered && typed.startsWith(WRITE)) return [this.writeCall(typed.slice(WRITE.length))];
    return [{ type: "text", text: `Answered: ${typed}` }];
  }

  private replyAfterCalls({ messages }: MessagesRequest) {
    const content = messages.findLast(({ role }) => role === "user")?.content ?? "";
    const callId = typeof content === "string" ? undefined : content.find(({ tool_use_id }) => tool_use_id?.startsWith(CALL_ID))?.tool_use_id;
    return callId === undefined ? undefined : this.repliesAfterCalls.get(callId.slice(0, callId.lastIndexOf("_") + 1));
  }

  private toolCalls(typed: string): Answer[] {
    const [calls, replyAfter] = typed.split(/^THEN /m);
    if (replyAfter !== undefined) this.repliesAfterCalls.set(`${CALL_ID}${this.replies + 1}_`, replyAfter.trimEnd());
    let callIndex = 0;
    return calls!
      .split(/^(?=THINK |SAY |CALL )/m)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part): Answer => {
        if (part.startsWith("THINK ")) return { type: "thinking", thinking: part.slice("THINK ".length) };
        if (part.startsWith("SAY ")) return { type: "text", text: part.slice("SAY ".length) };
        const [, name, input] = /^CALL\s+(\S+)\s+([\s\S]*)$/.exec(part)!;
        return { type: "tool_use", id: `${CALL_ID}${this.replies + 1}_${callIndex++}`, name: name!, input: JSON.parse(input!) };
      });
  }

  private bashCall(command: string, inBackground: boolean): Answer {
    return { type: "tool_use", id: `toolu_fake_${this.replies + 1}`, name: "Bash", input: { command, description: `Run ${command}`, ...(inBackground && { run_in_background: true }) } };
  }

  private writeCall(pathAndText: string): Answer {
    const [path, ...words] = pathAndText.split(" ");
    return { type: "tool_use", id: `toolu_fake_${this.replies + 1}`, name: "Write", input: { file_path: path, content: `${words.join(" ")}\n` } };
  }

  private agentCall(prompt: string, inBackground: boolean): Answer {
    return { type: "tool_use", id: `toolu_fake_${this.replies + 1}`, name: "Agent", input: { description: "Scripted subagent", prompt, subagent_type: "general-purpose", name: "scripted-subagent", run_in_background: inBackground } };
  }

  private advisorCall(): Answer {
    return { type: "server_tool_use", id: `srvtoolu_fake_${this.replies + 1}`, name: "advisor", input: {} };
  }

  private send(body: MessagesRequest, response: ServerResponse, answers: Answer[], { pingsAfterBlocks = false } = {}) {
    const blocks = answers.map((answer) => (answer.type === "text" ? { ...answer, text: answer.text + this.replySuffix } : answer));
    const id = `msg_fake_${++this.replies}`;
    const usage = {
      input_tokens: this.contextTokens ?? 10,
      output_tokens: 5,
      ...(this.cacheWritten && { cache_creation: { [this.cacheWritten]: 20 } }),
      ...(this.cacheRead > 0 && { cache_read_input_tokens: this.cacheRead }),
    };
    const stopReason = blocks.some(({ type }) => type === "tool_use") ? "tool_use" : "end_turn";
    if (pingsAfterBlocks && !body.stream) return;
    if (!body.stream) {
      response.writeHead(200, { "content-type": "application/json", ...this.planUsageHeaders() });
      return response.end(JSON.stringify({ id, type: "message", role: "assistant", model: body.model, content: blocks, stop_reason: stopReason, stop_sequence: null, usage }));
    }
    response.writeHead(200, { "content-type": "text/event-stream", ...this.planUsageHeaders() });
    const send = (event: { type: string } & Record<string, unknown>) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    send({ type: "message_start", message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    blocks.forEach((block, index) => {
      const started =
        block.type === "text"
          ? { type: "text", text: "" }
          : block.type === "thinking"
            ? { type: "thinking", thinking: "" }
            : { ...block, input: {} };
      const delta =
        block.type === "text"
          ? { type: "text_delta", text: block.text }
          : block.type === "thinking"
            ? { type: "thinking_delta", thinking: block.thinking }
            : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
      send({ type: "content_block_start", index, content_block: started });
      send({ type: "content_block_delta", index, delta });
      send({ type: "content_block_stop", index });
    });
    if (pingsAfterBlocks) return this.pingUntilStalled(response, () => send({ type: "ping" }));
    send({ type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
    send({ type: "message_stop" });
    response.end();
  }

  private pingUntilStalled(response: ServerResponse, ping: () => void) {
    const pinging = setInterval(ping, 1000);
    this.stopPinging = () => clearInterval(pinging);
    response.on("close", this.stopPinging);
  }

  private planUsageHeaders(): Record<string, string> {
    if (!this.planUsage) return {};
    const { fiveHour, fiveHourResetsAt, sevenDay, sevenDayResetsAt } = this.planUsage;
    return {
      "anthropic-ratelimit-unified-status": "allowed",
      "anthropic-ratelimit-unified-reset": String(fiveHourResetsAt),
      "anthropic-ratelimit-unified-representative-claim": "five_hour",
      "anthropic-ratelimit-unified-5h-status": "allowed",
      "anthropic-ratelimit-unified-5h-reset": String(fiveHourResetsAt),
      "anthropic-ratelimit-unified-5h-utilization": String(fiveHour),
      "anthropic-ratelimit-unified-7d-status": "allowed",
      "anthropic-ratelimit-unified-7d-reset": String(sevenDayResetsAt),
      "anthropic-ratelimit-unified-7d-utilization": String(sevenDay),
    };
  }

  private limitHeaders() {
    const reset = String(this.resetsAt);
    return {
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-reset": reset,
      "anthropic-ratelimit-unified-representative-claim": "five_hour",
      "anthropic-ratelimit-unified-5h-status": "rejected",
      "anthropic-ratelimit-unified-5h-reset": reset,
    };
  }
}

/** Claude Code signs in with a made-up subscription token and gives up at the first refusal instead of retrying. */
export const subscriptionEnvironment = (api: FakeClaudeApi) =>
  [
    "-u ANTHROPIC_API_KEY",
    "-u ANTHROPIC_AUTH_TOKEN",
    "-u ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "-u ANTHROPIC_DEFAULT_SONNET_MODEL",
    "-u ANTHROPIC_DEFAULT_OPUS_MODEL",
    "-u ANTHROPIC_DEFAULT_FABLE_MODEL",
    `ANTHROPIC_BASE_URL=${api.url}`,
    "CLAUDE_CODE_OAUTH_TOKEN=e2e-subscription-token",
    "CLAUDE_CODE_MAX_RETRIES=0",
    `CLAUDE_CONFIG_DIR=${api.claudeConfigDir}`,
  ].join("\n");

/**
 * A test host's own Claude Code on this API, instead of the owner's model server: `new TestHost({ environment: () =>
 * fakeClaudeEnvironment(api) })`, read once the API has started. Every tool is offered up front, so `CALL` reaches
 * Mirador's MCP tools without a tool search first.
 */
export const fakeClaudeEnvironment = (api: FakeClaudeApi) => ({
  ANTHROPIC_BASE_URL: api.url,
  CLAUDE_CODE_OAUTH_TOKEN: "e2e-subscription-token",
  CLAUDE_CODE_MAX_RETRIES: "0",
  ENABLE_TOOL_SEARCH: "false",
});
