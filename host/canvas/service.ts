import { answersSummary, askPageName, asksSecret, withoutSecretAnswers, NONE_OF_THE_OPTIONS, pagesOnOpening, pickedIn, pickedOnOneLine, questionsOf, writtenPast, type AskPage } from "../../shared/ask.ts";
import type { PluginOffer } from "../../shared/apps.ts";
import type {
  AskAnswerEntry,
  AskItem,
  AskOption,
  AskQuestion,
  CanvasAnswer,
  CanvasItem,
  CanvasItemBase,
  MadeInRoom,
  PickedSeveral,
  ShowItem,
} from "../../shared/model.ts";
import { worksForARoom } from "../../shared/model.ts";
import type { ConversationService } from "../conversations.ts";
import type { Hub } from "../hub.ts";
import type { Store } from "../store.ts";
import type { SystemNotifications } from "../system-notifications.ts";
import type { PageLibraries } from "../../shared/canvas-export.ts";
import type { PageSpills } from "../../shared/canvas-document.ts";
import { standalonePage } from "./export.ts";
import { saveIntoWorkspace } from "./save-to-project.ts";
import { noteOfPageErrors, type CanvasNote } from "./notes.ts";
import { OpeningPages } from "./opening-pages.ts";
import { HostProblemError } from "../../shared/host-problems.ts";
import { workingCopyOf } from "../worktrees.ts";
import { authorLine, quotedLines, roomMessageAnswered, shownOnRoomCanvas, type FramedAuthor } from "../../shared/rooms.ts";

const RENDER_REPORT_TIMEOUT_MS = 6000;

export interface ShowRequest {
  title: string;
  html: string;
}

/** One question, or several that the user answers page by page and the agent hears all at once. */
export type AskRequest = AskQuestion | { questions: AskQuestion[] };

const offeringSomethingElse = (question: AskQuestion): AskQuestion => ({ ...question, allowOther: true });

/**
 * What the agent asks on the canvas: each of its questions offers "Something else…" for the user's own answer, whatever
 * `allowOther` the agent passed. Elicitation forms don't come this way: they take only their schema's values.
 */
export const withSomethingElse = (request: AskRequest): AskRequest =>
  "questions" in request ? { questions: request.questions.map(offeringSomethingElse) } : offeringSomethingElse(request);

const sameOption = (a: AskOption, b: AskOption) =>
  a.label.trim() === b.label.trim() &&
  (a.description ?? "").trim() === (b.description ?? "").trim() &&
  (a.html ?? "").trim() === (b.html ?? "").trim() &&
  Boolean(a.recommended) === Boolean(b.recommended);

const repeatsQuestion = (kept: AskQuestion, candidate: AskQuestion) => {
  const candidateHtml = (candidate.html ?? "").trim();
  const sameOrOmittedHtml = candidateHtml === "" || candidateHtml === (kept.html ?? "").trim();
  return (
    sameOrOmittedHtml &&
    kept.question.trim() === candidate.question.trim() &&
    Boolean(kept.multiple) === Boolean(candidate.multiple) &&
    kept.options.length === candidate.options.length &&
    kept.options.every((option, index) => sameOption(option, candidate.options[index]!))
  );
};

/**
 * GPT models fill in every field a tool takes, so a call with questions can carry a single question's fields beside
 * them, or repeat the one question it had to ask to fill `questions`. Duplicate copies drop, a context page given only
 * beside them goes to the first question, and one question left becomes a single-question request.
 */
export function severalQuestionsRequest(questions: AskQuestion[], htmlBesideThem: string | undefined): AskRequest {
  const unique: AskQuestion[] = [];
  for (const entry of questions) {
    if (!unique.some((kept) => repeatsQuestion(kept, entry))) unique.push(entry);
  }
  const [first, ...rest] = unique;
  if (first === undefined) return { questions: [] };
  const firstWithHtml = !first.html && !!htmlBesideThem ? { ...first, html: htmlBesideThem } : first;
  return rest.length === 0 ? firstWithHtml : { questions: [firstWithHtml, ...rest] };
}

export interface RenderReport {
  errors: string[];
  /** What reaches past the edge of its box; a phone's canvas from before the check sends none. */
  spills?: PageSpills;
}

/** How a page rendered, or why that is not known: nobody is viewing it, or the page took too long to say. */
export type RenderOutcome = RenderReport | "no-viewer" | "no-report";

/** Told of each change to a question an agent asks in a room, and whether it just began to wait for its answer. */
export type RoomQuestionListener = (roomId: string, item: AskItem, startsWaiting: boolean) => void;

/** Why a tool call stopped waiting for its question's answer, whose answer then goes as the user's next message. */
export type AnswerWaitGivenUp = "turn-ended" | "time-up" | { pageErrors: string[] };

const hasErrorsForAgent = (item: CanvasItem): item is ShowItem | AskItem => item.kind !== "plugin" && item.status !== "cancelled" && (item.errorsForAgent?.length ?? 0) > 0;

/** Someone other than the owner who confirmed the answer for a room: their role and name there, and which of the answers are in their own words. */
export interface RoomAnswerer {
  author: FramedAuthor;
  ownWords: boolean[];
}

/** An answer as it goes to the agent: what was chosen, and who chose it where that was not the owner. */
export type GivenAnswer = Pick<CanvasAnswer, "label" | "picked" | "note" | "answers"> & { answerer?: RoomAnswerer };

interface AnswerWaiter {
  answered(answer: GivenAnswer): void;
  withdrawn(): void;
}

export class CanvasService {
  private readonly answerWaiters = new Map<string, AnswerWaiter>();
  private readonly askingTurns = new Map<string, { conversationId: string; turnEnded: AbortController }>();
  private readonly renderWaiters = new Map<string, (report: RenderReport) => void>();
  private roomQuestionChanged: RoomQuestionListener = () => {};
  private askCancelled: (conversationId: string, itemId: string) => void = () => {};
  private readonly openingPages = new Map<string, OpeningPages>();
  private readonly brokenAsksOfTurn = new Map<string, string[]>();
  /** What a question's pages have reaching past the edge of their boxes, by question, until its tool result tells of it. */
  private readonly askSpills = new Map<string, string[]>();
  /** The tool calls waiting on a question that have been given no result yet, by the id the agent reports each call by. */
  private readonly unansweredToolCalls = new Map<string, { conversationId: string; itemId: string }>();
  /** Notes for Claude Code's auto mode classifier on the owner's answers given as tool results, by conversation and tool call, until the agent asks for them. */
  private readonly classifierNotes = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly conversations: ConversationService,
    private readonly notifications: SystemNotifications,
    /** Every address the canvas libraries are served at, as a page may name any of them; the first is the one agents were given. */
    readonly assetsOrigins: string[],
  ) {}

  hearRoomQuestionsWith(listener: RoomQuestionListener) {
    this.roomQuestionChanged = listener;
  }

  hearAskCancelledWith(listener: (conversationId: string, itemId: string) => void) {
    this.askCancelled = listener;
  }

  hasWaiter(itemId: string): boolean {
    return this.answerWaiters.has(itemId);
  }

  list(conversationId: string): CanvasItem[] {
    return this.store.listCanvasItems(conversationId);
  }

  async show(conversationId: string, request: ShowRequest): Promise<{ item: CanvasItem; render: RenderOutcome }> {
    const item = this.save({
      id: crypto.randomUUID(),
      conversationId,
      kind: "show",
      title: request.title,
      html: request.html,
      status: "shown",
      createdAt: Date.now(),
      ...this.madeInRoom(conversationId),
    });
    const render = await this.waitForRenderReport(item);
    if (render === "no-viewer" || render === "no-report") this.awaitFirstView(item.id);
    return { item, render };
  }

  openAsk(
    conversationId: string,
    request: AskRequest,
    {
      installsPluginOffer,
      enablesWorkspacePlugin,
      answerFillsForm = false,
      awaitsToolResult,
    }: {
      installsPluginOffer?: string;
      enablesWorkspacePlugin?: { workspaceId: string; plugin: string; title: string };
      answerFillsForm?: boolean;
      awaitsToolResult?: boolean;
    } = {},
  ): AskItem {
    const shownBefore = this.pagesShownSinceUserSpoke(conversationId).map(({ id }) => id);
    const asked = "questions" in request ? severalQuestionsAsked(request.questions) : singleQuestionAsked(request);
    const item = this.save({
      id: crypto.randomUUID(),
      conversationId,
      kind: "ask",
      ...asked,
      ...(shownBefore.length > 0 && { shownBefore }),
      ...(installsPluginOffer && { installsPluginOffer }),
      ...(enablesWorkspacePlugin && { enablesWorkspacePlugin }),
      ...(awaitsToolResult !== undefined && { awaitsToolResult }),
      status: "waiting",
      createdAt: Date.now(),
      ...this.madeInRoom(conversationId, answerFillsForm),
    });
    this.notifications.notify(conversationId, { kind: "question", question: item.title });
    return item;
  }

  /** A page from the history of a session Mirador continues, back on its canvas as it was shown. */
  restorePage(conversationId: string, request: ShowRequest): ShowItem {
    return this.save({ ...this.restoredBase(conversationId), kind: "show", title: request.title, html: request.html, status: "shown" });
  }

  /** A question from the history of a session Mirador continues, with the answer the history holds; one it holds none for is closed. */
  restoreAsk(conversationId: string, request: AskRequest, { shownBefore, toolResult, nextUserMessage }: PastAsk): AskItem {
    const asked: AskItem = {
      ...this.restoredBase(conversationId),
      kind: "ask",
      ...("questions" in request ? severalQuestionsAsked(request.questions) : singleQuestionAsked(request)),
      ...(shownBefore.length > 0 && { shownBefore }),
      status: "cancelled",
    };
    const answer = pastAnswerOf(asked, toolResult, nextUserMessage);
    return this.save(answer ? { ...asked, status: "answered", answer } : asked);
  }

  /**
   * Another conversation's items, as they were, on this one's canvas: under their own ids for the conversation that
   * continues theirs, under new ones for a fork. A question still waiting there waits for no one here.
   */
  restoreItems(conversationId: string, items: CanvasItem[], { sameIds }: { sameIds: boolean }) {
    const idOf = new Map(items.map(({ id }) => [id, sameIds ? id : crypto.randomUUID()]));
    items.forEach((item) => {
      const moved = { ...item, id: idOf.get(item.id)!, conversationId };
      if (moved.kind === "ask" && moved.shownBefore) moved.shownBefore = moved.shownBefore.map((id) => idOf.get(id) ?? id);
      this.save(moved.status === "waiting" ? { ...moved, status: "cancelled" } : moved);
    });
  }

  private lastRestoredAt = 0;

  /** Restored items keep the order the agent made them in, however fast they are saved. */
  private restoredBase(conversationId: string) {
    this.lastRestoredAt = Math.max(Date.now(), this.lastRestoredAt + 1);
    return { id: crypto.randomUUID(), conversationId, createdAt: this.lastRestoredAt };
  }

  /** Resolves with the user's answer, or rejects when `signal` aborts first; a later answer then arrives as the next message. */
  waitForAnswer(item: CanvasItem, signal: AbortSignal): Promise<GivenAnswer> {
    return new Promise((resolve, reject) => {
      const stopWaiting = () => {
        this.answerWaiters.delete(item.id);
        this.conversations.questionsChanged(item.conversationId);
        this.closeAsksWrittenPast(item.conversationId);
        reject(signal.reason ?? new Error("aborted"));
      };
      if (signal.aborted) return stopWaiting();
      signal.addEventListener("abort", stopWaiting, { once: true });
      this.answerWaiters.set(item.id, {
        answered: (answer) => {
          signal.removeEventListener("abort", stopWaiting);
          resolve(answer);
        },
        withdrawn: () => {
          signal.removeEventListener("abort", stopWaiting);
          reject(new Error("The user withdrew the question."));
        },
      });
    });
  }

  /**
   * The answer, or why the wait gave up first: the pages the question opens with are broken, the turn that asked ended,
   * or `limitMs` passed. The question stays open, and an answer given later goes to the agent as the user's next message.
   * A wait that throws leaves its `toolCallId` unanswered, for `toolCallFinished` to take the question back.
   */
  async waitForAnswerDuringTurn(
    item: AskItem,
    signal: AbortSignal,
    limitMs: number | null = null,
    toolCallId?: string,
  ): Promise<GivenAnswer | AnswerWaitGivenUp> {
    if (toolCallId) this.unansweredToolCalls.set(toolCallId, { conversationId: item.conversationId, itemId: item.id });
    const outcome = await this.answerOrWhyNotDuringTurn(item, signal, limitMs);
    if (toolCallId) this.unansweredToolCalls.delete(toolCallId);
    if (typeof outcome === "string" || "pageErrors" in outcome) this.answerWillComeAsNextMessage(item.id);
    return outcome;
  }

  private answerWillComeAsNextMessage(itemId: string) {
    const latest = this.store.findCanvasItem(itemId);
    if (latest?.kind === "ask" && latest.status === "waiting" && latest.awaitsToolResult) this.save({ ...latest, awaitsToolResult: false });
  }

  /**
   * Claude Code can stop waiting on a question's tool call without its canvas server hearing of it: its idle watchdog
   * gives up on the call once the computer wakes from sleep, and the cancel it sends reaches a server instance of another
   * request. The agent was told the call failed, so a question its call ended without an answer to waits for no one.
   * A call Claude Code ended because Mirador stopped its turn, as for a restart or a switch to another profile, leaves
   * its question open: the turn rests on it, and the answer takes the turn on as the user's next message.
   */
  toolCallFinished(conversationId: string, toolCallId: string, { cutShortByStop }: { cutShortByStop: boolean }) {
    const unanswered = this.unansweredToolCalls.get(toolCallId);
    if (unanswered?.conversationId !== conversationId) return;
    this.unansweredToolCalls.delete(toolCallId);
    if (!cutShortByStop) this.cancelAsk(unanswered.itemId);
  }

  private async answerOrWhyNotDuringTurn(item: AskItem, signal: AbortSignal, limitMs: number | null): Promise<GivenAnswer | AnswerWaitGivenUp> {
    const turnEnded = new AbortController();
    const pagesBroke = new AbortController();
    this.askingTurns.set(item.id, { conversationId: item.conversationId, turnEnded });
    const timeUp = limitMs === null ? [] : [AbortSignal.timeout(limitMs)];
    this.hearOpeningPages(item, (errors) => {
      if (errors.length > 0) pagesBroke.abort();
    });
    try {
      return await this.waitForAnswer(item, AbortSignal.any([signal, turnEnded.signal, pagesBroke.signal, ...timeUp]));
    } catch (error) {
      if (signal.aborted) throw error;
      if (pagesBroke.signal.aborted) return { pageErrors: this.tellOfBrokenPages(item) };
      if (turnEnded.signal.aborted) return "turn-ended";
      if (timeUp.some((time) => time.aborted)) return "time-up";
      throw error;
    } finally {
      this.askingTurns.delete(item.id);
      this.stopHearingOpeningPages(item);
    }
  }

  /** The errors the pages a question opens with report to someone viewing it, for an agent that doesn't wait for the answer. */
  async errorsOfOpeningPages(item: AskItem): Promise<string[]> {
    if (pagesOnOpening(item).length === 0 || !this.hub.isShown(item.conversationId)) return [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, RENDER_REPORT_TIMEOUT_MS);
      this.hearOpeningPages(item, () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (this.store.findCanvasItem(item.id)?.status === "waiting") return this.tellOfBrokenPages(item);
    this.stopHearingOpeningPages(item);
    return [];
  }

  /** An agent that asks again in the turn it heard a question's pages are broken has fixed them: the new question takes the broken one's place. */
  takeBackBrokenAsks(conversationId: string) {
    this.brokenAsksOfTurn.get(conversationId)?.forEach((itemId) => this.cancelAsk(itemId));
    this.brokenAsksOfTurn.delete(conversationId);
  }

  /**
   * Outside rooms, the user sees one question at a time, so asking again closes every older waiting question that no
   * tool call is waiting on — including one left open from an earlier turn, as after a queued message written before
   * it. In rooms (and for brought agents), only questions asked since the last user message are taken back, because
   * votes from other threads stay open at once.
   */
  takeBackTurnAsks(conversationId: string): AskItem[] {
    const conversation = this.store.findConversation(conversationId);
    const since = conversation && !worksForARoom(conversation) ? 0 : (this.store.lastUserMessageAt(conversationId) ?? 0);
    const taken = this.store
      .listCanvasItems(conversationId)
      .filter((item): item is AskItem => item.kind === "ask" && item.status === "waiting" && !this.answerWaiters.has(item.id) && item.createdAt >= since);
    taken.forEach((item) => this.cancelAsk(item.id));
    return taken;
  }

  /** The errors a question's pages reported that the agent has not heard of, for the tool result that tells it of them. */
  takeAskErrors(itemId: string): string[] {
    const item = this.store.findCanvasItem(itemId);
    if (item?.kind !== "ask" || !item.errorsForAgent) return [];
    this.heardErrorsOf(itemId);
    return item.errorsForAgent;
  }

  /**
   * A turn can end while a tool call of its own still waits on a question: Codex's code mode hands the model back the
   * script running the ask after 30 s, and the model may end its turn there. Nobody would read that tool call's answer.
   */
  turnEnded(conversationId: string) {
    this.brokenAsksOfTurn.delete(conversationId);
    this.askingTurns.forEach(({ conversationId: askedIn, turnEnded }) => {
      if (askedIn === conversationId) turnEnded.abort();
    });
  }

  /** Marks a waiting question answered without sending a follow-up message, returning the message text that would be sent. */
  recordAnswer(itemId: string, answer: AskAnswerEntry, answers?: AskAnswerEntry[], answerer?: RoomAnswerer): string {
    const item = this.store.findCanvasItem(itemId);
    if (!item || item.kind !== "ask") throw new HostProblemError({ code: "unknown-question" });
    if (item.status !== "waiting") throw new HostProblemError({ code: "question-already-answered" });
    const chosen = answersFor(item, answer, answers);
    const given: GivenAnswer = answerer ? { ...chosen, answerer } : chosen;
    this.takeBackSecretUnlessAwaitedBy(undefined, item);
    this.answerWaiters.delete(itemId);
    this.askSpills.delete(itemId);
    this.save({ ...item, status: "answered", answer: { ...chosen, deliveredAs: "next-message" } });
    return answerAsMessage(item, given);
  }

  /**
   * An answer the agent no longer waits on goes to it as the next message, written by the person who answered. A room's
   * agent hears it after the turn it may be in, as going on with the room message whose turn asked, so that its answer
   * goes into that message's thread. One a person other than the owner confirmed for a room tells the agent who they are.
   */
  answer(itemId: string, answer: AskAnswerEntry, answers?: AskAnswerEntry[], authorId?: string, answerer?: RoomAnswerer, broughtTaskId?: string) {
    const item = this.store.findCanvasItem(itemId);
    if (!item || item.kind !== "ask") throw new HostProblemError({ code: "unknown-question" });
    if (item.status !== "waiting") throw new HostProblemError({ code: "question-already-answered" });
    const chosen = answersFor(item, answer, answers);
    const given: GivenAnswer = answerer ? { ...chosen, answerer } : chosen;
    const waiter = this.answerWaiters.get(itemId);
    this.takeBackSecretUnlessAwaitedBy(waiter, item);
    this.answerWaiters.delete(itemId);
    if (!waiter) this.askSpills.delete(itemId);
    this.save({ ...item, status: "answered", answer: { ...withoutSecretAnswers(item, chosen), deliveredAs: waiter ? "tool-result" : "next-message", ...(authorId && { answeredBy: authorId }) } });
    if (waiter) waiter.answered(given);
    else if (item.installsPluginOffer) void this.installThenTell(item, item.installsPluginOffer, given, authorId);
    else if (item.enablesWorkspacePlugin) void this.enableThenTell(item, item.enablesWorkspacePlugin, given, authorId);
    else
      this.conversations
        .send(item.conversationId, answerAsMessage(item, given), [], {
          authorId,
          answersQuestion: item.id,
          ...this.roomMessageAsking(item),
          ...(broughtTaskId && { fromScript: true as const, fromMirador: true as const, afterTurn: true as const, broughtTaskId }),
        })
        .catch(() => {});
  }

  /** A secret answer goes to the agent only as its form's result: as a message it would be kept and shown in the conversation. */
  private takeBackSecretUnlessAwaitedBy(waiter: AnswerWaiter | undefined, item: AskItem) {
    if (waiter || !asksSecret(item)) return;
    this.cancelAsk(item.id);
    throw new HostProblemError({ code: "question-already-answered" });
  }

  private roomMessageAsking({ madeInRoom }: AskItem) {
    return madeInRoom ? { roomMessageId: madeInRoom.answering, afterTurn: true } : {};
  }

  /** In a room, the message the agent's turn answers as it makes the item, and how far the room had got by then. */
  private madeInRoom(conversationId: string, answerFillsForm = false): { madeInRoom?: MadeInRoom } {
    const roomId = this.store.findConversation(conversationId)?.roomId;
    const turn = roomId ? roomMessageAnswered(this.store.listEventsOfTypes(conversationId, ["user-message"])) : undefined;
    if (!roomId || !turn) return {};
    return { madeInRoom: { answering: turn.answering, afterSeq: this.store.lastRoomSeq(roomId), ...((turn.promptedOutsideRoom || answerFillsForm) && { ownerAloneAnswers: true }) } };
  }

  private pluginInstaller: PluginInstaller = {
    offer: async () => {
      throw new Error("Mirador can't install plugins here.");
    },
    settle: async () => "Mirador can't install plugins here.",
  };

  /** How an official plugin is offered to the user, and installed once they say so. */
  installsPluginsWith(installer: PluginInstaller) {
    this.pluginInstaller = installer;
  }

  /** Clones the official plugin for the user to see what it brings; nothing of it runs until they answer Install. */
  offerPlugin(name: string): Promise<PluginOffer> {
    return this.pluginInstaller.offer(name);
  }

  private pluginEnabler: WorkspacePluginEnabler = {
    enable: async () => "Mirador can't enable plugins here.",
  };

  /** How an installed plugin off by default is enabled live for a workspace once the user approves. */
  enablesPluginsWith(enabler: WorkspacePluginEnabler) {
    this.pluginEnabler = enabler;
  }

  private async installThenTell(item: AskItem, offerId: string, given: GivenAnswer, authorId?: string) {
    const outcome = await this.pluginInstaller.settle(offerId, given.label === INSTALL_ANSWER);
    await this.conversations.send(item.conversationId, `${outcome}\n\n${answerAsMessage(item, given)}`, [], { authorId, answersQuestion: item.id }).catch(() => {});
  }

  private async enableThenTell(item: AskItem, target: { workspaceId: string; plugin: string; title: string }, given: GivenAnswer, authorId?: string) {
    const workspace = this.store.findWorkspace(target.workspaceId);
    const accepted = workspace !== undefined && given.label === enableAnswerFor(workspace.name);
    const outcome = await this.pluginEnabler.enable(target.workspaceId, target.plugin, item.conversationId, accepted);
    await this.conversations.send(item.conversationId, `${outcome}\n\n${answerAsMessage(item, given)}`, [], { authorId, answersQuestion: item.id }).catch(() => {});
  }

  /** What the canvas has for the agent to hear of with the user's next message. */
  notesForAgent(conversationId: string): CanvasNote[] {
    return [this.pageErrorsNote(conversationId)].filter((note) => note !== null);
  }

  /** A page the agent showed, as a file of its own that draws outside Mirador. */
  async exportPage(itemId: string, libraries: PageLibraries) {
    const page = this.store.findCanvasItem(itemId);
    if (page?.kind !== "show" || page.html === undefined) throw new HostProblemError({ code: "only-shown-pages-saved" });
    return { page, html: await standalonePage({ title: page.title, html: page.html }, this.assetsOrigins, libraries) };
  }

  /** Writes the page into the conversation's workspace, at a path inside it; the path it was saved at comes back. The page is built here from its HTML, or comes as a PNG its viewer's frame drew. */
  async saveIntoProject(itemId: string, path: string, replace: boolean, content: PageLibraries | Uint8Array) {
    const page = this.store.findCanvasItem(itemId);
    if (page?.kind !== "show" || page.html === undefined) throw new HostProblemError({ code: "only-shown-pages-saved" });
    const file = typeof content === "string" ? (await this.exportPage(itemId, content)).html : content;
    const conversation = this.conversations.get(page.conversationId);
    const workspace = this.store.findWorkspace(conversation.workspaceId);
    if (!workspace) throw new HostProblemError({ code: "workspace-gone" });
    return saveIntoWorkspace(workingCopyOf(workspace, conversation).path, path, file, { replace });
  }

  /** Takes back a question no one waits for any more, so that a late answer doesn't arrive as a message. */
  cancelAsk(itemId: string) {
    const item = this.store.findCanvasItem(itemId);
    if (item?.status !== "waiting") return;
    const waiter = this.answerWaiters.get(itemId);
    this.answerWaiters.delete(itemId);
    this.askSpills.delete(itemId);
    this.save({ ...item, status: "cancelled" });
    this.askCancelled(item.conversationId, itemId);
    waiter?.withdrawn();
  }

  /**
   * Takes back the questions the user wrote past in chat, as `writtenPast` tells them: a later answer would reach the
   * agent as a message about a turn gone by, and the question would come back on the canvas once a newer one is answered.
   */
  closeAsksWrittenPast(conversationId: string) {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) return;
    const userWroteAt = this.store.userWroteInChatAt(conversationId);
    this.store
      .listCanvasItems(conversationId)
      .filter((item): item is AskItem => item.kind === "ask" && item.status === "waiting")
      .filter((item) => writtenPast(item, userWroteAt, { inRoom: worksForARoom(conversation), answerAwaited: this.answerWaiters.has(item.id) }))
      .forEach((item) => this.cancelAsk(item.id));
  }

  withdrawWaitingAsks(conversationId: string) {
    this.store
      .listCanvasItems(conversationId)
      .filter((item) => item.status === "waiting")
      .forEach((item) => {
        const waiter = this.answerWaiters.get(item.id);
        this.answerWaiters.delete(item.id);
        this.save({ ...item, status: "cancelled" });
        this.askCancelled(conversationId, item.id);
        waiter?.withdrawn();
      });
  }

  reportRender(itemId: string, report: RenderReport) {
    const waiter = this.renderWaiters.get(itemId);
    if (waiter) waiter(report);
    else this.keepFirstViewForAgent(itemId, report);
  }

  /** How one of a question's pages rendered; a question no longer open has nothing left to fix. */
  reportAskPage(itemId: string, page: AskPage, report: RenderReport) {
    const item = this.store.findCanvasItem(itemId);
    if (item?.kind !== "ask" || item.status !== "waiting") return;
    const errors = report.errors.map((error) => `${askPageName(item, page)}: ${error}`);
    this.keepAskSpills(itemId, (report.spills?.lines ?? []).map((line) => `${askPageName(item, page)}: ${line}`));
    if (!this.openingPages.get(itemId)?.take(page, errors)) this.keepAskErrors(itemId, errors);
  }

  /** Keeps the note on the owner's answer that a question's tool call returns, for the agent to ask for once the call ends. */
  keepClassifierNote(conversationId: string, toolUseId: string, item: AskItem, given: GivenAnswer) {
    const note = classifierNoteOf(item, given);
    if (note === null) return;
    this.classifierNotes.set(classifierNoteKey(conversationId, toolUseId), note);
    for (const key of this.classifierNotes.keys()) {
      if (this.classifierNotes.size <= KEPT_CLASSIFIER_NOTES) break;
      this.classifierNotes.delete(key);
    }
  }

  takeClassifierNote(conversationId: string, toolUseId: string): string | null {
    const key = classifierNoteKey(conversationId, toolUseId);
    const note = this.classifierNotes.get(key) ?? null;
    this.classifierNotes.delete(key);
    return note;
  }

  /** What a question's pages have reaching past the edge of their boxes that the agent has not heard of, for the tool result that tells it. */
  takeAskSpills(itemId: string): string[] {
    const spills = this.askSpills.get(itemId) ?? [];
    this.askSpills.delete(itemId);
    return spills;
  }

  /** Each view of a question reports its pages again, so only new spills are kept. */
  private keepAskSpills(itemId: string, spills: string[]) {
    const kept = this.askSpills.get(itemId) ?? [];
    const newSpills = spills.filter((spill) => !kept.includes(spill));
    if (newSpills.length > 0) this.askSpills.set(itemId, [...kept, ...newSpills]);
  }

  /** The errors of pages that reported after the agent's call had returned, and of questions still open. */
  pageErrorsNote(conversationId: string): CanvasNote | null {
    const items = this.store.listCanvasItems(conversationId).filter(hasErrorsForAgent);
    if (items.length === 0) return null;
    return { text: noteOfPageErrors(items), heard: () => items.forEach(({ id }) => this.heardErrorsOf(id)) };
  }

  private hearOpeningPages(item: AskItem, allReported: (errors: string[]) => void) {
    const pages = pagesOnOpening(item);
    if (pages.length > 0) this.openingPages.set(item.id, new OpeningPages(pages, allReported));
  }

  private stopHearingOpeningPages({ id }: AskItem) {
    this.keepAskErrors(id, this.openingPages.get(id)?.errors ?? []);
    this.openingPages.delete(id);
  }

  private tellOfBrokenPages(item: AskItem) {
    this.stopHearingOpeningPages(item);
    const errors = this.takeAskErrors(item.id);
    if (errors.length > 0) this.brokenAsksOfTurn.set(item.conversationId, [...(this.brokenAsksOfTurn.get(item.conversationId) ?? []), item.id]);
    return errors;
  }

  /** Each view of a question reports its pages' errors again, so only new ones are kept. */
  private keepAskErrors(itemId: string, errors: string[]) {
    const item = this.store.findCanvasItem(itemId);
    if (item?.kind !== "ask") return;
    const { errorsForAgent = [], errorsHeard = [] } = item;
    const newErrors = errors.filter((error) => ![...errorsForAgent, ...errorsHeard].includes(error));
    if (newErrors.length > 0) this.save({ ...item, errorsForAgent: [...errorsForAgent, ...newErrors] });
  }

  /** Nobody saw the page render, so its first view's report goes to the agent instead. */
  private awaitFirstView(itemId: string) {
    const latest = this.store.findCanvasItem(itemId);
    if (latest?.kind === "show") this.save({ ...latest, unverified: true });
  }

  private keepFirstViewForAgent(itemId: string, { errors }: RenderReport) {
    const item = this.store.findCanvasItem(itemId);
    if (item?.kind !== "show" || !item.unverified) return;
    const { unverified: _viewed, ...viewed } = item;
    this.save(errors.length > 0 ? { ...viewed, errorsForAgent: errors } : viewed);
  }

  private heardErrorsOf(itemId: string) {
    const latest = this.store.findCanvasItem(itemId);
    if (!latest || latest.kind === "plugin") return;
    const { errorsForAgent = [], ...heard } = latest;
    this.save(heard.kind === "ask" ? { ...heard, errorsHeard: [...(heard.errorsHeard ?? []), ...errorsForAgent] } : heard);
  }

  private waitForRenderReport(item: CanvasItem): Promise<RenderOutcome> {
    if (!this.hub.isShown(item.conversationId)) return Promise.resolve("no-viewer");
    return new Promise((resolve) => {
      const settle = (outcome: RenderOutcome) => {
        clearTimeout(timer);
        this.renderWaiters.delete(item.id);
        resolve(outcome);
      };
      const timer = setTimeout(() => settle("no-report"), RENDER_REPORT_TIMEOUT_MS);
      this.renderWaiters.set(item.id, settle);
    });
  }

  /** A question replaces the page on the canvas, so it carries the pages its turn showed before it. */
  private pagesShownSinceUserSpoke(conversationId: string) {
    const items = this.store.listCanvasItems(conversationId);
    const sinceLastQuestion = items.slice(items.findLastIndex((item) => item.kind === "ask" && item.status !== "cancelled") + 1);
    const userSpokeAt = this.store.lastUserMessageAt(conversationId) ?? 0;
    return sinceLastQuestion.filter((item) => item.kind === "show" && item.createdAt >= userSpokeAt);
  }

  private save<T extends CanvasItem>(change: T): T {
    const startsWaiting = change.kind === "ask" && change.status === "waiting" && this.store.findCanvasItem(change.id)?.status !== "waiting";
    const item = { ...change, updatedAt: Date.now() };
    this.store.saveCanvasItem(item);
    this.hub.publishToConversation(item.conversationId, { type: "canvas.upserted", item });
    const roomId = this.store.findConversation(item.conversationId)?.roomId;
    if (roomId && shownOnRoomCanvas(item)) this.hub.publishToRoom(roomId, { type: "canvas.upserted", item });
    if (item.kind === "ask") this.conversations.questionsChanged(item.conversationId);
    if (roomId && item.kind === "ask") this.roomQuestionChanged(roomId, item, startsWaiting);
    return item;
  }
}

type AskedFields = Pick<CanvasItemBase, "title"> & Partial<Omit<AskItem, keyof CanvasItemBase | "answer" | "shownBefore">>;

const singleQuestionAsked = ({ question, html, options, allowOther, multiple, optionWidth, secret }: AskQuestion): AskedFields => ({
  title: question,
  question,
  html,
  options,
  allowOther: allowOther ?? false,
  ...(multiple && { multiple }),
  ...(optionWidth && { optionWidth }),
  ...(secret && { secret }),
});

const severalQuestionsAsked = (questions: AskQuestion[]): AskedFields => ({
  title: `${questions.length} questions: ${questions[0]!.question}`,
  question: questions[0]!.question,
  questions,
});

/** What the user sent, checked against what was asked: one answer for a question, one for each of several. */
function answersFor(item: AskItem, answer: AskAnswerEntry, answers: AskAnswerEntry[] | undefined): GivenAnswer {
  const questions = questionsOf(item);
  if (!item.questions) {
    if (answers) throw new HostProblemError({ code: "question-takes-one-answer" });
    return entryFor(questions[0], answer);
  }
  if (!answers || answers.length !== questions.length || answers.some((entry) => !entry.label.trim())) {
    throw new HostProblemError({ code: "answer-all-questions", count: questions.length });
  }
  const entries = answers.map((entry, index) => ({ question: questions[index]!.question, ...entryFor(questions[index], entry) }));
  return { label: answersSummary(entries), note: answer.note?.trim() || undefined, answers: entries };
}

/** What a question that takes several was answered is kept in its parts, however it was given: spoken, it comes as one line. */
function entryFor(question: AskQuestion | undefined, answer: AskAnswerEntry): AskAnswerEntry {
  const note = answer.note?.trim() || undefined;
  if (!question?.multiple) return { label: answer.label, note };
  const picked = pickedIn(question, answer);
  return { label: pickedOnOneLine(picked), picked, note };
}

const noteLine = (note: string | undefined, prefix: string) => (note ? [`${prefix}${note}`] : []);

const indented = (lines: string[]) => lines.map((line) => `   ${line}`);

/** Each option in quotes, so the agent, and Mirador reading it back, can tell them apart whatever their labels hold. */
const quoted = (options: string[]) => (options.length === 0 ? NONE_OF_THE_OPTIONS : options.map((option) => JSON.stringify(option)).join(", "));

const answerText = ({ label, picked }: AskAnswerEntry) => (picked ? quoted(picked.options) : label);

const ownWordsLine = ({ picked }: AskAnswerEntry, prefix: string) => (picked?.own ? [`${prefix}${picked.own}`] : []);

/** One answer of a person other than the owner, named as a room's messages name them: the option they chose, or their own words quoted as those messages are. */
const roomPersonsAnswer = (who: string, label: string, inOwnWords: boolean) => (inOwnWords ? [`${who} answered in their own words:`, ...quotedLines(label)] : [`${who} chose: ${label}`]);

function roomPersonsAnswerAsToolResult({ label, answers }: GivenAnswer, { author, ownWords }: RoomAnswerer) {
  const who = authorLine(author);
  if (!answers) return roomPersonsAnswer(who, label, ownWords[0] === true).join("\n");
  const each = answers.flatMap((entry, index) => [`${index + 1}. ${entry.question}`, ...indented(roomPersonsAnswer(who, entry.label, ownWords[index] === true))]);
  return [`${who} answered ${answers.length} questions:`, ...each].join("\n");
}

export function answerAsToolResult(given: GivenAnswer) {
  if (given.answerer) return roomPersonsAnswerAsToolResult(given, given.answerer);
  const { note, answers } = given;
  if (answers) {
    const each = answers.flatMap((entry, index) => [
      `${index + 1}. ${entry.question}`,
      `   The user chose: ${answerText(entry)}`,
      ...ownWordsLine(entry, "   In their own words: "),
      ...noteLine(entry.note, "   Their note: "),
    ]);
    return [`The user answered ${answers.length} questions:`, ...each, ...noteLine(note, "Their note on all the answers: ")].join("\n");
  }
  return [`The user chose: ${answerText(given)}`, ...ownWordsLine(given, "In their own words: "), ...noteLine(note, "Their note: ")].join("\n");
}

/** Notes the agent never asked for, as when its turn was stopped as the answer came, go after this many. */
const KEPT_CLASSIFIER_NOTES = 100;

/** Claude Code caps the notes on one tool call at this many characters. */
const CLASSIFIER_NOTE_LIMIT = 2000;

const classifierNoteKey = (conversationId: string, toolUseId: string) => `${conversationId}\n${toolUseId}`;

/** A question shortened to fit the note keeps at least this much of itself, while the note has room for it. */
const QUESTION_KEPT = 40;

/** Never cuts between the two UTF-16 units of a character such as an emoji: JSON would write the lone half as an escape. */
function shortened(text: string, limit: number) {
  if (text.length <= limit) return text;
  const kept = text.slice(0, Math.max(0, limit - 1));
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

/** The largest limit from 0 to `most` that `fits`, which holds for every limit below one it holds for. */
function largestFitting(most: number, fits: (limit: number) => boolean) {
  let [low, high] = [0, most];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

const longestOf = (texts: string[]) => Math.max(0, ...texts.map((text) => text.length));

/**
 * What Claude Code's auto mode classifier hears from the host of an answer the owner gave in the canvas while the agent
 * waited: as the classifier sees no tool results, the agent's next action would otherwise look unasked for. Every
 * part the agent wrote is quoted, so none of it reads as the host's word. To fit, the questions are shortened first,
 * down to QUESTION_KEPT characters each, then the answers and what the user wrote, each inside its quotes, and the
 * questions further only when even that is not enough. A room person's answer is not the owner's, and has none.
 */
export function classifierNoteOf(item: AskItem, given: GivenAnswer): string | null {
  if (given.answerer) return null;
  const answer = withoutSecretAnswers(item, given);
  const entries = answer.answers ?? [{ ...answer, question: questionsOf(item)[0]?.question ?? "" }];
  const several = entries.length > 1;
  const intro = several
    ? "The user answered these questions themselves in the Mirador canvas while the agent waited; the agent did not choose for them."
    : "The user answered this question themselves in the Mirador canvas while the agent waited; the agent did not choose for them.";
  const noteWithin = (questionLimit: number, answerLimit: number) => {
    const answerQuoted = (text: string) => JSON.stringify(shortened(text, answerLimit));
    const optionsQuoted = (options: string[]) => (options.length === 0 ? NONE_OF_THE_OPTIONS : options.map(answerQuoted).join(", "));
    const answered = entries.map((entry, index) =>
      [
        `${several ? `${index + 1}. ` : ""}Question: ${JSON.stringify(shortened(entry.question, questionLimit))}.`,
        `Answer: ${entry.picked ? optionsQuoted(entry.picked.options) : answerQuoted(entry.label)}.`,
        ...(entry.picked?.own ? [`In their own words: ${answerQuoted(entry.picked.own)}.`] : []),
        ...(entry.note ? [`Their note: ${answerQuoted(entry.note)}.`] : []),
      ].join(" "),
    );
    const closing = answer.answers && answer.note ? [`Their note on all the answers: ${answerQuoted(answer.note)}.`] : [];
    return [intro, ...answered, ...closing].join(" ");
  };
  const fits = (note: string) => note.length <= CLASSIFIER_NOTE_LIMIT;
  const longestQuestion = longestOf(entries.map(({ question }) => question));
  const longestAnswer = longestOf([...entries.flatMap(({ label, picked, note }) => [...(picked ? [...picked.options, picked.own ?? ""] : [label]), note ?? ""]), answer.note ?? ""]);
  const whole = noteWithin(longestQuestion, longestAnswer);
  if (fits(whole)) return whole;
  const questionLimitWith = (answerLimit: number) => largestFitting(longestQuestion, (limit) => fits(noteWithin(limit, answerLimit)));
  const questionLimit = Math.max(Math.min(QUESTION_KEPT, longestQuestion, questionLimitWith(0)), questionLimitWith(longestAnswer));
  const answerLimit = largestFitting(longestAnswer, (limit) => fits(noteWithin(questionLimit, limit)));
  return shortened(noteWithin(questionLimit, answerLimit), CLASSIFIER_NOTE_LIMIT);
}

/**
 * Outside rooms the user sees one question at a time, so a new question closes older unwaited ones; the agent hears
 * which, and whether to wait until this question is answered before asking any of them again.
 */
export function withTakenBackAsks(text: string, takenBack: AskItem[], { stillOpen }: { stillOpen: boolean }): string {
  const closed = takenBack.flatMap(questionsOf).map(({ question }) => `- ${question}`);
  if (closed.length === 0) return text;
  const list = closed.join("\n");
  if (stillOpen) {
    const intro =
      closed.length === 1
        ? "Only one question stays open at a time, so this earlier unanswered question was closed:"
        : "Only one question stays open at a time, so these earlier unanswered questions were closed:";
    const advice =
      closed.length === 1
        ? "If it still needs an answer and this question doesn't cover it, ask it after this one is answered. Don't ask it again right away, as that would close this one."
        : "If any still needs an answer and this question doesn't cover it, ask it after this one is answered. Don't ask right away, as that would close this one.";
    return `${text}\n\n${intro}\n${list}\n${advice}`;
  }
  const intro =
    closed.length === 1
      ? "Asking this question closed this earlier unanswered question:"
      : "Asking this question closed these earlier unanswered questions:";
  const advice = closed.length === 1 ? "Ask it again if you still need an answer." : "Ask any of them again if you still need an answer.";
  return `${text}\n\n${intro}\n${list}\n${advice}`;
}

/** The answer to an install question that has Mirador install the plugin. */
export const INSTALL_ANSWER = "Install";

/** The answer to a workspace plugin enable question that has Mirador turn the plugin on for that workspace. */
export const enableAnswerFor = (workspaceName: string) => `Enable for ${workspaceName}`;

/** Enables an already-installed plugin live for a workspace once the user approves, returning what to tell the agent. */
export interface WorkspacePluginEnabler {
  enable(workspaceId: string, plugin: string, conversationId: string, accepted: boolean): Promise<string> | string;
}

/** Offers an official plugin by its name, then installs or discards the offer once the user answers; `settle` resolves to what came of it, in words for the agent. */
export interface PluginInstaller {
  offer(name: string): Promise<PluginOffer>;
  settle(offerId: string, accepted: boolean): Promise<string>;
}

/** A question as a session's history has it: the pages shown with it, what the tool returned, and what the user wrote next. */
export interface PastAsk {
  shownBefore: string[];
  toolResult: string;
  nextUserMessage: string | null;
}

interface ReadAnswer {
  entries: AskAnswerEntry[];
  note?: string;
}

/** The answer `answerAsToolResult` or `answerAsMessage` wrote for the question, read back; null when neither holds one. */
export function pastAnswerOf(item: AskItem, toolResult: string, nextUserMessage: string | null): CanvasAnswer | null {
  const questions = questionsOf(item);
  const questionLine = (index: number) => new RegExp(`^${index + 1}\\. ${escapeRegExp(questions[index]?.question.split("\n")[0] ?? "")}`);
  const fromToolResult = readAnswer(toolResult, {
    chosenLine: () => /^\s*The user chose: (.*)$/,
    noteLine: /^\s*Their note: (.*)$/,
    overallNoteLine: /^Their note on all the answers: (.*)$/,
    ...(item.questions && { questionLine }),
  });
  const answerLinePrefix = (index: number) =>
    item.questions ? `${index + 1}. "${questions[index]?.question}": ` : `My answer to your question "${item.question}": `;
  const fromNextMessage =
    nextUserMessage === null
      ? null
      : readAnswer(nextUserMessage, {
          chosenLine: (index) => new RegExp(`^${escapeRegExp(answerLinePrefix(index))}(.*)$`),
          noteLine: /^\s*Note: (.*)$/,
          overallNoteLine: /^Note on all the answers: (.*)$/,
        });
  const read = [
    { answer: fromToolResult, deliveredAs: "tool-result" as const },
    { answer: fromNextMessage, deliveredAs: "next-message" as const },
  ].find(({ answer }) => answer?.entries.length === questions.length);
  if (!read?.answer) return null;
  const { note } = read.answer;
  const entries = read.answer.entries.map((entry, index) => withItsParts(questions[index]!, entry));
  if (!item.questions) return { ...entries[0]!, deliveredAs: read.deliveredAs };
  const answers = entries.map((entry, index) => ({ ...entry, question: questions[index]!.question }));
  return { label: answersSummary(answers), ...(note && { note }), answers, deliveredAs: read.deliveredAs };
}

/** The answer to a question that takes several, read back from how `answerText` and `ownWordsLine` wrote it. */
function withItsParts(question: AskQuestion, entry: AskAnswerEntry): AskAnswerEntry {
  const [, chosen = "", own] = question.multiple ? (/^(.*)(?:\n\s*In (?:their|my) own words: ([\s\S]*))?$/.exec(entry.label) ?? []) : [];
  const options = optionsQuotedIn(chosen);
  if (!options) return entry;
  const picked: PickedSeveral = { options, ...(own && { own }) };
  return { ...entry, label: pickedOnOneLine(picked), picked };
}

function optionsQuotedIn(chosen: string): string[] | null {
  if (chosen === NONE_OF_THE_OPTIONS) return [];
  if (!chosen.startsWith('"')) return null;
  try {
    return JSON.parse(`[${chosen}]`) as string[];
  } catch {
    return null;
  }
}

interface AnswerFormat {
  chosenLine: (index: number) => RegExp;
  noteLine: RegExp;
  overallNoteLine: RegExp;
  /** The line that names a question before its answer, where the format has one. */
  questionLine?: (index: number) => RegExp;
}

function readAnswer(text: string, { chosenLine, noteLine, overallNoteLine, questionLine }: AnswerFormat): ReadAnswer {
  const read: ReadAnswer = { entries: [] };
  const fields: { lines: string[]; store: (text: string) => void }[] = [];
  const startField = (firstLine: string, store: (text: string) => void) => {
    const lines = [firstLine];
    fields.push({ lines, store });
    return lines;
  };
  let openLines: string[] | null = null;
  for (const line of text.split("\n")) {
    const chosen = chosenLine(read.entries.length).exec(line)?.[1];
    const overallNote = overallNoteLine.exec(line)?.[1];
    const note = noteLine.exec(line)?.[1];
    const latest = read.entries.at(-1);
    if (chosen !== undefined) {
      const entry: AskAnswerEntry = { label: chosen };
      read.entries.push(entry);
      openLines = startField(chosen, (label) => (entry.label = label));
    } else if (overallNote !== undefined) {
      openLines = startField(overallNote, (written) => (read.note = written));
    } else if (note !== undefined && latest) {
      openLines = startField(note, (written) => (latest.note = written));
    } else if (questionLine?.(read.entries.length).test(line)) {
      openLines = null;
    } else {
      openLines?.push(line);
    }
  }
  fields.forEach(({ lines, store }) => {
    while (lines.length > 1 && lines.at(-1)!.trim() === "") lines.pop();
    store(lines.join("\n"));
  });
  return read;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The answer to a question, after `asked`, as a person other than the owner gave it: an option, or their own words quoted. */
const roomPersonsAnswerTo = (asked: string, label: string, inOwnWords: boolean) => (inOwnWords ? [`${asked}, in their own words:`, ...quotedLines(label)] : [`${asked}: ${label}`]);

function roomPersonsAnswerAsMessage(item: AskItem, { label, answers }: GivenAnswer, { author, ownWords }: RoomAnswerer) {
  const who = authorLine(author);
  if (!answers) return roomPersonsAnswerTo(`${who} answered your question "${item.question}"`, label, ownWords[0] === true).join("\n");
  const each = answers.flatMap((entry, index) => roomPersonsAnswerTo(`${index + 1}. "${entry.question}"`, entry.label, ownWords[index] === true));
  return [`${who} answered your questions:`, ...each].join("\n");
}

function answerAsMessage(item: AskItem, given: GivenAnswer) {
  if (given.answerer) return roomPersonsAnswerAsMessage(item, given, given.answerer);
  const { note, answers } = given;
  if (answers) {
    const each = answers.flatMap((entry, index) => [`${index + 1}. "${entry.question}": ${answerText(entry)}`, ...ownWordsLine(entry, "   In my own words: "), ...noteLine(entry.note, "   Note: ")]);
    return ["My answers to your questions:", ...each, ...noteLine(note, "Note on all the answers: ")].join("\n");
  }
  return [`My answer to your question "${item.question}": ${answerText(given)}`, ...ownWordsLine(given, "In my own words: "), ...noteLine(note, "Note: ")].join("\n");
}
