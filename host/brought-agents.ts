import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { workspaceSandboxActive } from "./sandbox/sandboxes.ts";
import { join, resolve } from "node:path";
import {
  BROUGHT_TASK_MOST_CHARACTERS,
  isOthersTasks,
  MOST_BROUGHT_TASKS_A_MINUTE,
  MOST_BROUGHT_TASKS_QUEUED,
  worksInRoomsWorkspaces,
  type BroughtAgentHere,
  type BroughtTaskWaiting,
  type OthersTasks,
} from "../shared/brought-agents.ts";
import {
  BROUGHT_ASSETS_ORIGIN_TOKEN,
  broughtAskAnswerIn,
  MOST_BROUGHT_ASK_QUESTION_CHARACTERS,
  MOST_BROUGHT_CANVAS_HTML_CHARACTERS,
  MOST_BROUGHT_CANVAS_TITLE_CHARACTERS,
  replaceAssetsOrigins,
  rewriteAskAssets,
  type BroughtCanvasAskPayload,
} from "../shared/brought-canvas.ts";
import {
  broughtPluginCatalogIn,
  broughtPluginResultIn,
  MOST_BROUGHT_PLUGIN_CALLS_A_MINUTE,
  MOST_BROUGHT_PLUGIN_CALLS_AT_ONCE,
  type BroughtPluginCallResult,
  type BroughtRoomPluginCatalog,
} from "../shared/brought-plugins.ts";
import { HostProblemError, type HostProblem } from "../shared/host-problems.ts";
import { imageTypes, isImageId, MAX_CATCH_UP_IMAGES, roomImageUrl } from "../shared/images.ts";
import { isRoomGifId, roomGifUrl } from "../shared/room-gifs.ts";
import { gifBytesForAgent } from "./room-gifs.ts";
import { replyOf } from "../shared/last-words.ts";
import { isRoomId, MOST_ROOMS_READ } from "../shared/machines.ts";
import { isBroughtConversation, type AskItem, type Conversation, type ConversationEvent, type Launch, type ShowItem, type StoredEvent } from "../shared/model.ts";
import { authorNameIn, personName } from "../shared/person-names.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { endsTurn } from "../shared/reverts.ts";
import {
  BROUGHT_STEP_DELTA_MOST_CHARACTERS,
  BROUGHT_TOOL_TITLE_MOST_CHARACTERS,
  MOST_WORKSPACE_CALLS_A_MINUTE,
  MOST_WORKSPACE_CALLS_AT_ONCE,
  WORKSPACE_TASK_MS,
  workspaceCallResultIn,
  type BroughtAgentPhase,
  type BroughtStepKind,
  type BroughtStepStatus,
  type WorkspaceCall,
  type WorkspaceCallResult,
} from "../shared/room-workspace.ts";
import { broughtTaskPrompt, isRoomAuthorRole, isRoomRole, mergeRoomCatchUps, MOST_AGENTS_BROUGHT, MOST_ROOM_BACKGROUND_JOBS, parseRoomCatchUp, ROOM_MESSAGE_MOST_CHARACTERS, type BroughtAnswerEnd, type FramedAuthor } from "../shared/rooms.ts";
import { roomTaskNotificationText } from "../shared/system-notifications.ts";
import { isInformational } from "../shared/timeline.ts";
import { shownAsWritten } from "../shared/written-text.ts";
import type { CanvasService, RoomAnswerer } from "./canvas/service.ts";
import type { Hub } from "./hub.ts";
import { detectImageExtension, MAX_IMAGE_BYTES, type ImageStore } from "./images.ts";
import { SenderLimit } from "./join-requests.ts";
import type { PersonRoomWrite } from "./machine-relays.ts";
import { isInside, realOrAsIs } from "./sandbox/paths-on-disk.ts";
import type { BroughtTask, Store } from "./store.ts";
import type { SystemNotifications } from "./system-notifications.ts";

/** Where the agents that work in rooms' workspaces start: a folder for each such room, with nothing in it. */
export const broughtAgentsFolder = (dataDir: string) => join(dataDir, "brought-agents");

/** Whether the folder is one of those, whichever way its path leads there. */
export const isForBroughtAgents = async (dataDir: string, folder: string) => isInside(await realOrAsIs(folder), await realOrAsIs(broughtAgentsFolder(dataDir)));

/** How long a room's machine has to let an agent in, after which your Mirador gives up on it. */
export const LETTING_IN_MS = 15_000;

/** An answered task is kept this long after its answer, so that one a room's machine sends again is answered again rather than run again. */
export const ANSWERS_KEPT_MS = 24 * 60 * 60_000;

/** How long past the time a room's machine gives a task your Mirador waits for it to answer a call in its workspace. */
const ANSWER_LATE_MS = 60_000;

/** How long streamed chunks of one brought-agent step are coalesced before going to the room's machine. */
const STEP_FLUSH_MS = 120;

const NOT_ON_A_TASK = "You work in the room's workspace only during a turn on a task the room gave you.";
const NOT_ANSWERING = "The room's machine isn't answering, so nothing was done.";
const CONNECTION_LOST = "The connection to the room's machine was lost before it answered, so this may or may not have been done: read what is there before you try again.";
const ANSWER_UNREADABLE = "The room's machine answered with nothing that can be read.";
const TURN_OVER = "Your turn ended before the room's machine answered.";
const OUT_OF_THE_ROOM = "You are no longer in the room.";
const NO_ANSWER_IN_TIME = "The room's machine didn't answer in time.";
const TIME_IS_OVER = "This task's time in the room's workspace is over, so nothing was done.";
const TOO_MANY_AT_ONCE = `Only ${MOST_WORKSPACE_CALLS_AT_ONCE} calls of yours wait or run at a time; let one of them end first.`;
const TOO_MANY_A_MINUTE = "You make too many calls; wait a minute.";

const callRefused = (text: string): WorkspaceCallResult => ({ done: false, text });

/** A call of an agent you brought on its way to the workspace of its room, until the room's machine answers. */
interface WorkspaceCallUnderWay {
  broughtId: string;
  conversationId: string;
  machineId: string;
  roomId: string;
  agentId: string;
  settle(result: WorkspaceCallResult): void;
}

/** Buffered streamed text or thought for one step of a brought agent before it is flushed to the room's machine. */
interface OpenBroughtStep {
  broughtId: string;
  conversationId: string;
  machineId: string;
  roomId: string;
  agentId: string;
  taskId: string;
  stepId: string;
  kind: Exclude<BroughtStepKind, "tool">;
  pending: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Per-turn coarse activity and shared tool-step state for a brought agent's turn under way. */
interface BroughtTurnActivity {
  taskId: string;
  phase: BroughtAgentPhase;
  toolCalls: number;
  seenTools: Set<string>;
  openTools: Set<string>;
  openPermissions: Set<string>;
  toolSteps: Map<string, { stepId: string; title: string; status: BroughtStepStatus }>;
  lastSent: { phase: BroughtAgentPhase; toolCalls: number } | null;
}

const toolStepStatusOf = (status: unknown): BroughtStepStatus => (status === "completed" ? "done" : status === "failed" ? "failed" : "running");

/** A proxied room plugin tool call of a brought agent on its way to the room's host, until it answers. */
interface PluginCallUnderWay {
  broughtId: string;
  conversationId: string;
  machineId: string;
  roomId: string;
  agentId: string;
  settle(result: BroughtPluginCallResult): void;
}

/** What a room's machine may say kept an agent out, which your Mirador passes on; anything else it says counts as not letting it in. */
const REFUSALS_PASSED_ON = ["room-gone", "room-bringing-not-yours", "room-agents-brought-too-many", "room-agent-name-taken", "room-bringing-too-fast"] as const;

/** The machines this computer's owner joined as a person in their rooms, as this host talks to them. */
export interface RoomMachines {
  /** Whether the message went out, on an open socket to the machine. */
  send(machineId: string, message: ClientMessage): boolean;
}

/** The conversations of this computer the agents its owner brought work in. */
export interface BroughtSessions {
  createBroughtIntoRoom(workspaceId: string, launch: Launch, title: string, inRoomsWorkspace: boolean): Conversation;
  send(conversationId: string, text: string, imageIds: string[], options: { fromScript: true; fromMirador: true; afterTurn: true; broughtTaskId: string }): Promise<void>;
  cancel(conversationId: string): Promise<void>;
  delete?(conversationId: string): void;
  heldTasksChanged(conversationId: string): void;
  dropQueuedBroughtTasks(conversationId: string, taskIds: string[]): void;
  broughtTasksInHand(conversationId: string): string[];
  clearSession?(conversationId: string): void;
  backgroundOf?(conversationId: string): { count: number; since: number } | null;
}

type Said = Record<string, unknown>;

const saidOf = (value: unknown): Said => (typeof value === "object" && value !== null ? (value as Said) : {});

const agentsListedIn = (room: unknown) => {
  const { agents } = saidOf(room);
  return Array.isArray(agents) ? agents.map(saidOf) : [];
};

/** Why the room's machine says it kept the agent out, when it is one your Mirador knows; otherwise only that it did. */
export function refusalIn(problem: unknown): HostProblem {
  const said = saidOf(problem).code;
  return { code: REFUSALS_PASSED_ON.find((code) => code === said) ?? "room-agent-not-let-in" };
}

/** Who the room's machine says gave a task: a role there is, and a name as `authorNameIn` cleans it; null for anything else. */
export function taskAuthorIn(name: unknown, role: unknown): FramedAuthor | null {
  const shown = authorNameIn(name);
  return shown && isRoomAuthorRole(role) ? { role, name: shown } : null;
}

const answerOf = (events: StoredEvent[]) => {
  const { text, ended } = replyOf(events);
  return { text: (text ?? "").slice(0, ROOM_MESSAGE_MOST_CHARACTERS), ended: ended === "finished" ? null : ended };
};

/** How long a room write made by this computer's person stays matchable as their own task. */
export const OWN_WRITES_KEPT_MS = 15 * 60_000;
const MOST_OWN_WRITES_KEPT = 100;

/** A room message this computer's person sent through the relay, kept so their own tasks skip the after-OK hold without trusting the room's host. */
interface PendingOwnWrite {
  machineId: string;
  roomId: string;
  text: string;
  /** The agents tagged on a top-level write, or null for a thread reply (which addresses the thread's agent once). */
  tags: Set<string> | null;
  at: number;
}

const normalizeWrittenText = (text: string) => shownAsWritten(text).replace(/\r\n?/g, "\n").trim();

/** The text of the last framed message in a room catch-up prompt, or null when the prompt holds no framed message. */
function askedTextInRoomTask(taskText: string): string | null {
  const lines = taskText.replace(/\r\n?/g, "\n").split("\n");
  const lastHeader = lines.findLastIndex((line) => !(line === ">" || line.startsWith("> ")));
  if (lastHeader === -1 || lastHeader === lines.length - 1) return null;
  return lines
    .slice(lastHeader + 1)
    .map((line) => (line === ">" ? "" : line.slice(2)))
    .join("\n")
    .trim();
}

/** The events up to the end of the turn they begin with, so that none of the turns after it is told. */
const firstTurnOf = (events: StoredEvent[]) => {
  const end = events.findIndex(endsTurn);
  return end === -1 ? events : events.slice(0, end + 1);
};

/**
 * The agents this computer's owner brought from their own profiles into rooms of machines they joined as a person, and
 * the tasks those rooms give them. A room's machine is someone else's, so nothing it says is taken as it comes: it
 * names the agent and the task only by ids of its own form, its task's text and author are cleaned and cut, it may send
 * only so many a minute and have only so many waiting, and a task can only become a prompt, written in this host's own
 * words before the room's, in the one conversation of that agent, or a card waiting for the owner's OK there; never a
 * choice of folder, profile, model or permission mode, which are the owner's. An agent brought to work in the room's
 * workspace has nothing of this computer at all, as that machine's files and commands speak to it directly.
 */
export class BroughtAgents {
  private readonly lettingIn = new Map<string, { settle: (problem: HostProblem | null) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly tasksArriving: SenderLimit;
  private readonly workspaceCallsMade: SenderLimit;
  private readonly pluginCallsMade: SenderLimit;
  /** Who this computer's owner is on each machine, as the machine last said. */
  private readonly you = new Map<string, string>();
  /** The task each conversation's turn under way works on, and since when. */
  private readonly turnsOnTasks = new Map<string, { taskId: string; since: number }>();
  private readonly turnActivities = new Map<string, BroughtTurnActivity>();
  private readonly pendingSharingSync = new Set<string>();
  /** A resumed follow-up turn (e.g. after `when_done`) currently running on a brought-agent conversation. */
  private readonly followupTurns = new Map<string, { turnId: string; turnSeq: number; afterTaskId: string; broughtId: string; since: number }>();
  /** Resumed follow-up answers waiting for the room machine's socket to reopen. */
  private readonly pendingFollowupAnswers = new Map<string, { machineId: string; roomId: string; agentId: string; afterTaskId: string; turnId: string; text: string; ended: BroughtAnswerEnd | null }>();
  private readonly workspaceCalls = new Map<string, WorkspaceCallUnderWay>();
  private readonly openSteps = new Map<string, OpenBroughtStep>();
  private readonly pluginCalls = new Map<string, PluginCallUnderWay>();
  /** Room-enabled plugin tool catalogs sent by remote room hosts, keyed by `${machineId}\n${roomId}`. */
  private readonly roomPluginCatalogs = new Map<string, BroughtRoomPluginCatalog>();
  private pluginToolsChangedListener: (conversationId: string) => void = () => {};
  private readonly forwardedAsks = new Map<string, { broughtId: string; machineId: string; roomId: string; agentId: string }>();
  private readonly ownWrites: PendingOwnWrite[] = [];
  private canvas: Pick<CanvasService, "answer" | "hasWaiter" | "recordAnswer" | "withdrawWaitingAsks"> | null = null;
  private roomImageSource: { fetchAsPerson: (machineId: string, path: string) => Promise<Response | null>; images: Pick<ImageStore, "save"> } | null = null;
  private holding: ReadonlySet<string>;

  constructor(
    private readonly store: Store,
    private readonly hub: Pick<Hub, "broadcast">,
    private readonly machines: RoomMachines,
    private readonly sessions: BroughtSessions,
    private readonly notifications: Pick<SystemNotifications, "notify">,
    private readonly emptyFolders: string,
    private readonly now: () => number = Date.now,
    private readonly lettingInMs = LETTING_IN_MS,
    private readonly canvasAssetsOrigins: readonly string[] = [],
    private readonly stepFlushMs = STEP_FLUSH_MS,
  ) {
    this.tasksArriving = new SenderLimit(now, MOST_BROUGHT_TASKS_A_MINUTE);
    this.workspaceCallsMade = new SenderLimit(now, MOST_WORKSPACE_CALLS_A_MINUTE);
    this.pluginCallsMade = new SenderLimit(now, MOST_BROUGHT_PLUGIN_CALLS_A_MINUTE);
    store.forgetBroughtTasksAnsweredBefore(now() - ANSWERS_KEPT_MS);
    store.forgetBroughtAgentsNotLetIn();
    this.pruneOrphaned();
    this.holding = this.conversationsHolding();
  }

  list(): { agents: BroughtAgentHere[]; tasks: BroughtTaskWaiting[] } {
    return { agents: this.store.listBroughtAgents().filter(({ agentId }) => agentId !== null), tasks: this.tasksWaiting() };
  }

  readsRoomImagesWith(fetchAsPerson: (machineId: string, path: string) => Promise<Response | null>, images: Pick<ImageStore, "save">) {
    this.roomImageSource = { fetchAsPerson, images };
  }

  /** After this computer names a machine again: the tasks waiting say which machine they came from by its new name. */
  relabeled() {
    this.publish();
  }

  /** The conversations with a task that waits for the owner's OK, which wait for them as for a permission. */
  conversationsHoldingTasks(): ReadonlySet<string> {
    return this.holding;
  }

  /** A task queued in its agent's conversation goes to the agent only while it is sent and unanswered, of an agent still in its room. */
  stillToRun(taskId: string) {
    return this.store.findBroughtTaskById(taskId)?.state === "sent";
  }

  /**
   * Answers the tasks the conversation was given and has in hand no longer, as after a restart that did not continue their
   * turn, or once the owner takes them out of its queue or deletes it; those that wait for an OK there go with it too.
   */
  settleLost(conversationId: string) {
    const deleted = !this.store.hasConversation(conversationId);
    const inHand = this.sessions.broughtTasksInHand(conversationId);
    const isLost = ({ id, state }: BroughtTask) => deleted || (state !== "waiting" && !inHand.includes(id));
    this.store
      .listBroughtAgents()
      .filter((brought) => brought.conversationId === conversationId)
      .flatMap(({ id }) => this.store.broughtTasksQueued(id))
      .filter(isLost)
      .forEach((task) => {
        const { text, ended } = this.lostAnswer(conversationId, task);
        this.finish(task, text, ended);
      });
  }

  /**
   * Asks the room's machine to let an agent of the profile in, under the profile's name, to work in the workspace, or in
   * the room's where it is null; settles once it answers, or gives up.
   */
  bring(machineId: string, roomId: string, profileId: string, workspaceId: string | null, othersTasks: OthersTasks, shareSteps = false): Promise<void> {
    const machine = this.store.findMachine(machineId);
    const joined = machine?.asPerson === true && machine.joined && this.store.machineRooms(machineId).some(({ id }) => id === roomId);
    const profile = this.store.findProfile(profileId);
    const workspace = workspaceId === null ? null : this.store.findWorkspace(workspaceId);
    if (!joined || !profile || workspace === undefined || workspace?.forBroughtAgents || !isOthersTasks(othersTasks)) throw new Error("An agent is brought into a room you joined, from one of your profiles, to work in one of your workspaces or the room's.");
    if (workspace && workspaceSandboxActive(this.store, workspace.id)) throw new HostProblemError({ code: "brought-agent-in-sandboxed-workspace" });
    if (workspace === null && !worksInRoomsWorkspaces(profile.harness)) throw new HostProblemError({ code: "agent-cannot-work-in-rooms-workspace" });
    if (this.broughtInto(machineId, roomId).length >= MOST_AGENTS_BROUGHT) throw new HostProblemError({ code: "room-agents-brought-too-many" });
    const name = personName(shownAsWritten(profile.name)) || profile.harness;
    const sharesSteps = workspaceId !== null && shareSteps === true;
    const brought: BroughtAgentHere = {
      id: crypto.randomUUID(),
      machineId,
      roomId,
      agentId: null,
      profileId,
      workspaceId,
      othersTasks,
      ...(sharesSteps && { shareSteps: true }),
      conversationId: null,
    };
    this.store.insertBroughtAgentHere(brought);
    if (
      !this.machines.send(machineId, {
        type: "room.bring-agent",
        requestId: brought.id,
        roomId,
        name,
        harness: profile.harness,
        worksInRoom: workspace === null,
        ...(sharesSteps && { sharesSteps: true }),
      })
    ) {
      this.store.deleteBroughtAgentHere(brought.id);
      throw new HostProblemError({ code: "room-machine-not-answering" });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settleLettingIn(brought.id, { code: "room-machine-not-answering" }), this.lettingInMs);
      this.lettingIn.set(brought.id, { settle: (problem) => (problem ? reject(new HostProblemError(problem)) : resolve()), timer });
    });
  }

  /** Toggles whether an own-workspace brought agent streams its live steps (thinking, tool titles, intermediate text) into the room. */
  setShareSteps(broughtId: string, shareSteps: boolean) {
    const brought = this.store.findBroughtAgentHere(broughtId);
    if (!brought) throw new HostProblemError({ code: "brought-agent-gone" });
    if (brought.workspaceId === null) return;
    if (Boolean(brought.shareSteps) === shareSteps) return;
    this.store.setBroughtAgentShareSteps(brought.id, shareSteps);
    if (!shareSteps) this.dropOpenSteps((step) => step.broughtId === brought.id);
    if (brought.agentId) {
      const sent = this.machines.send(brought.machineId, { type: "room.set-brought-agent-sharing", roomId: brought.roomId, agentId: brought.agentId, sharesSteps: shareSteps });
      if (sent) this.pendingSharingSync.delete(brought.id);
      else this.pendingSharingSync.add(brought.id);
    }
    this.publish();
  }

  takeOut(broughtId: string) {
    const brought = this.store.findBroughtAgentHere(broughtId);
    if (!brought) throw new HostProblemError({ code: "brought-agent-gone" });
    if (brought.agentId) this.machines.send(brought.machineId, { type: "room.take-agent-out", roomId: brought.roomId, agentId: brought.agentId });
    this.forget(brought);
  }

  /** Clears a brought agent's local ACP context so its next room task starts in a fresh session. */
  clearSession(broughtId: string) {
    const brought = this.store.findBroughtAgentHere(broughtId);
    if (!brought) throw new HostProblemError({ code: "brought-agent-gone" });
    if (!brought.conversationId) return;
    this.sessions.clearSession?.(brought.conversationId);
  }

  /** The owner's OK for a task someone else gave their agent, which then goes to it, or not, which the room is told. */
  answer(taskId: string, answer: "allow" | "deny") {
    const task = this.store.findBroughtTaskById(taskId);
    if (task?.state !== "waiting") throw new HostProblemError({ code: "brought-task-not-waiting" });
    if (answer === "allow") this.run(task);
    else if (answer === "deny") this.finish(task, "", "refused");
    else throw new Error("A task is allowed or denied.");
    this.changed();
  }

  takeOutOf(machineId: string, roomId: string) {
    this.broughtInto(machineId, roomId).forEach(({ id }) => this.takeOut(id));
  }

  /** The socket to the machine opened: it is told this host takes the tasks of the owner's agents there, plus any background waits or resumed turns. */
  connected(machineId: string) {
    this.machines.send(machineId, { type: "room.brought-agents-here" });
    for (const broughtId of [...this.pendingSharingSync]) {
      const brought = this.store.findBroughtAgentHere(broughtId);
      if (!brought || brought.machineId !== machineId || !brought.agentId || brought.workspaceId === null) continue;
      if (this.machines.send(machineId, { type: "room.set-brought-agent-sharing", roomId: brought.roomId, agentId: brought.agentId, sharesSteps: brought.shareSteps === true })) {
        this.pendingSharingSync.delete(broughtId);
      }
    }
    for (const [turnId, pending] of this.pendingFollowupAnswers) {
      if (pending.machineId !== machineId) continue;
      if (this.machines.send(machineId, { type: "room.brought-followup-answered", roomId: pending.roomId, agentId: pending.agentId, afterTaskId: pending.afterTaskId, turnId: pending.turnId, text: pending.text, ended: pending.ended })) {
        this.pendingFollowupAnswers.delete(turnId);
      }
    }
    for (const brought of this.store.listBroughtAgents()) {
      if (brought.machineId !== machineId || !brought.agentId || !brought.conversationId) continue;
      const followup = this.followupTurns.get(brought.conversationId);
      if (followup) {
        this.machines.send(machineId, { type: "room.brought-followup-started", roomId: brought.roomId, agentId: brought.agentId, afterTaskId: followup.afterTaskId, turnId: followup.turnId });
      }
      const background = this.sessions.backgroundOf?.(brought.conversationId);
      if (background) this.sendBackground(brought, background);
    }
  }

  /** Reports changes in a brought agent's background jobs (`when_done`) or Claude Code background tasks (`asyncTasks`) to its room host. */
  backgroundChanged(conversationId: string, background: { count: number; since: number } | null) {
    const brought = this.store.listBroughtAgents().find((each) => each.conversationId === conversationId && each.agentId !== null);
    if (!brought?.agentId) return;
    this.sendBackground(brought, background);
  }

  private sendBackground(brought: BroughtAgentHere, background: { count: number; since: number } | null) {
    if (!brought.agentId || !brought.conversationId) return;
    const afterTaskId = background ? this.latestRoomTaskId(brought.conversationId) : undefined;
    this.machines.send(brought.machineId, {
      type: "room.brought-background",
      roomId: brought.roomId,
      agentId: brought.agentId,
      count: background ? Math.min(background.count, MOST_ROOM_BACKGROUND_JOBS) : 0,
      since: background ? background.since : null,
      ...(afterTaskId && { afterTaskId }),
    });
  }

  /** The socket to the machine closed, so what it would have answered is not coming. */
  disconnected(machineId: string) {
    this.dropOpenSteps((step) => step.machineId === machineId);
    this.endWorkspaceCalls((call) => call.machineId === machineId, CONNECTION_LOST);
    this.endPluginCalls((call) => call.machineId === machineId, CONNECTION_LOST);
  }

  /** Records a message this computer's person wrote in a remote room so its resulting brought task is recognized as theirs without trusting the room's host. */
  wroteInRoom(machineId: string, write: PersonRoomWrite) {
    this.pruneOwnWrites();
    const text = normalizeWrittenText(write.text);
    if (!text) return;
    if (write.threadId === null && write.tags.length === 0) return;
    this.ownWrites.push({
      machineId,
      roomId: write.roomId,
      text,
      tags: write.threadId === null || write.tags.length > 0 ? new Set(write.tags) : null,
      at: this.now(),
    });
    if (this.ownWrites.length > MOST_OWN_WRITES_KEPT) this.ownWrites.splice(0, this.ownWrites.length - MOST_OWN_WRITES_KEPT);
  }

  /** The machine is gone or signed this computer out: forget every agent brought there and drop their queued tasks. */
  forgotMachine(machineId: string) {
    this.you.delete(machineId);
    for (let index = this.ownWrites.length - 1; index >= 0; index -= 1) {
      if (this.ownWrites[index]!.machineId === machineId) this.ownWrites.splice(index, 1);
    }
    this.dropOpenSteps((step) => step.machineId === machineId);
    for (const key of [...this.roomPluginCatalogs.keys()]) {
      if (key.startsWith(`${machineId}\n`)) this.roomPluginCatalogs.delete(key);
    }
    this.endWorkspaceCalls((call) => call.machineId === machineId, OUT_OF_THE_ROOM);
    this.endPluginCalls((call) => call.machineId === machineId, OUT_OF_THE_ROOM);
    for (const [turnId, pending] of this.pendingFollowupAnswers) {
      if (pending.machineId === machineId) this.pendingFollowupAnswers.delete(turnId);
    }
    const here = this.store.listBroughtAgents().filter((brought) => brought.machineId === machineId);
    here.forEach((brought) => this.forget(brought));
    if (here.length === 0) this.changed();
  }

  /** Fires when a room host updates its enabled plugin tools, so MCP endpoints notify running brought-agent conversations. */
  hearPluginToolsChangedWith(listener: (conversationId: string) => void) {
    this.pluginToolsChangedListener = listener;
  }

  /** The room host's proxied plugin tools and instructions for a brought agent's conversation, or null when none are enabled. */
  pluginCatalogFor(conversationId: string): BroughtRoomPluginCatalog | null {
    const brought = this.store.listBroughtAgents().find((each) => each.conversationId === conversationId && each.agentId !== null);
    if (!brought) return null;
    return this.roomPluginCatalogs.get(`${brought.machineId}\n${brought.roomId}`) ?? null;
  }

  /** Invokes a room-enabled canvas or app plugin tool on the room's host during an active brought task. */
  async callRoomPlugin(conversationId: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<BroughtPluginCallResult> {
    const turn = this.turnsOnTasks.get(conversationId);
    const task = turn && this.store.findBroughtTaskById(turn.taskId);
    const brought = task?.state === "sent" ? this.store.findBroughtAgentHere(task.broughtId) : undefined;
    if (!turn || !task || !brought?.agentId || signal.aborted) return callRefused(NOT_ON_A_TASK);
    const { id: broughtId, machineId, roomId, agentId } = brought;
    if (this.now() - turn.since > WORKSPACE_TASK_MS) return callRefused(TIME_IS_OVER);
    if (this.pluginCallsUnderWay(conversationId) >= MOST_BROUGHT_PLUGIN_CALLS_AT_ONCE) return callRefused(TOO_MANY_AT_ONCE);
    if (!this.pluginCallsMade.allows(machineId)) return callRefused(TOO_MANY_A_MINUTE);
    const callId = crypto.randomUUID();
    if (!this.machines.send(machineId, { type: "room.plugin-call", roomId, agentId, taskId: task.taskId, callId, tool, args })) return callRefused(NOT_ANSWERING);
    return new Promise((resolve) => {
      const giveUp = (why: string) => {
        this.machines.send(machineId, { type: "room.plugin-call-stopped", roomId, agentId, callId });
        this.pluginCalls.get(callId)?.settle(callRefused(why));
      };
      const turnStopped = () => giveUp(TURN_OVER);
      const timer = setTimeout(() => giveUp(NO_ANSWER_IN_TIME), WORKSPACE_TASK_MS + ANSWER_LATE_MS);
      signal.addEventListener("abort", turnStopped, { once: true });
      const settle = (result: BroughtPluginCallResult) => {
        if (!this.pluginCalls.delete(callId)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", turnStopped);
        resolve(result);
      };
      this.pluginCalls.set(callId, { broughtId, conversationId, machineId, roomId, agentId, settle });
    });
  }

  /**
   * Has the room's machine do what the agent of the conversation asks in the room's workspace, only in a turn on a task
   * of the room's, and tells the agent what that machine says came of it. That machine's limits are its own to keep, so
   * this host keeps them too: no room keeps an agent calling, at its bringer's cost, for longer or faster than they allow.
   */
  async callInWorkspace(conversationId: string, call: WorkspaceCall, signal: AbortSignal): Promise<WorkspaceCallResult> {
    const turn = this.turnsOnTasks.get(conversationId);
    const task = turn && this.store.findBroughtTaskById(turn.taskId);
    const brought = task?.state === "sent" ? this.store.findBroughtAgentHere(task.broughtId) : undefined;
    if (!turn || !task || !brought?.agentId || brought.workspaceId !== null || signal.aborted) return callRefused(NOT_ON_A_TASK);
    const { id: broughtId, machineId, roomId, agentId } = brought;
    if (this.now() - turn.since > WORKSPACE_TASK_MS) return callRefused(TIME_IS_OVER);
    if (this.callsUnderWay(conversationId) >= MOST_WORKSPACE_CALLS_AT_ONCE) return callRefused(TOO_MANY_AT_ONCE);
    if (!this.workspaceCallsMade.allows(machineId)) return callRefused(TOO_MANY_A_MINUTE);
    this.closeOpenStep(conversationId);
    const callId = crypto.randomUUID();
    if (!this.machines.send(machineId, { type: "room.workspace-call", roomId, agentId, taskId: task.taskId, callId, call })) return callRefused(NOT_ANSWERING);
    return new Promise((resolve) => {
      const giveUp = (why: string) => {
        this.machines.send(machineId, { type: "room.workspace-call-stopped", roomId, agentId, callId });
        this.workspaceCalls.get(callId)?.settle(callRefused(why));
      };
      const turnStopped = () => giveUp(TURN_OVER);
      const timer = setTimeout(() => giveUp(NO_ANSWER_IN_TIME), WORKSPACE_TASK_MS + ANSWER_LATE_MS);
      signal.addEventListener("abort", turnStopped, { once: true });
      const settle = (result: WorkspaceCallResult) => {
        if (!this.workspaceCalls.delete(callId)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", turnStopped);
        resolve(result);
      };
      this.workspaceCalls.set(callId, { broughtId, conversationId, machineId, roomId, agentId, settle });
    });
  }

  /** Delivers confirmed room answers for brought agents' questions to their local canvas service. */
  answersCanvasWith(canvas: Pick<CanvasService, "answer" | "hasWaiter" | "recordAnswer" | "withdrawWaitingAsks">) {
    this.canvas = canvas;
  }

  /** Forwards a page drawn by a brought agent during an active room task onto the room's shared canvas. */
  forwardShow(conversationId: string, item: ShowItem): boolean {
    const active = this.activeBroughtTask(conversationId);
    if (!active || !item.html) return false;
    this.closeOpenStep(conversationId);
    const { brought, task } = active;
    const title = item.title.slice(0, MOST_BROUGHT_CANVAS_TITLE_CHARACTERS);
    const html = replaceAssetsOrigins(item.html, this.canvasAssetsOrigins, BROUGHT_ASSETS_ORIGIN_TOKEN);
    if (html.length > MOST_BROUGHT_CANVAS_HTML_CHARACTERS) return false;
    return this.machines.send(brought.machineId, {
      type: "room.brought-canvas-show",
      roomId: brought.roomId,
      agentId: brought.agentId!,
      taskId: task.taskId,
      itemId: item.id,
      title,
      html,
    });
  }

  /** Forwards a question asked by a brought agent during an active room task onto the room's canvas for room voting. */
  forwardAsk(conversationId: string, item: AskItem): boolean {
    const active = this.activeBroughtTask(conversationId);
    if (!active) return false;
    this.closeOpenStep(conversationId);
    const { brought, task } = active;
    const payload: BroughtCanvasAskPayload = rewriteAskAssets(
      {
        title: item.title.slice(0, MOST_BROUGHT_CANVAS_TITLE_CHARACTERS),
        question: (item.question ?? item.title).slice(0, MOST_BROUGHT_ASK_QUESTION_CHARACTERS),
        ...(item.html !== undefined && { html: item.html }),
        ...(item.options !== undefined && { options: item.options }),
        allowOther: true,
        ...(item.optionWidth !== undefined && { optionWidth: item.optionWidth }),
        ...(item.questions !== undefined && {
          questions: item.questions.map((each) => ({
            question: each.question.slice(0, MOST_BROUGHT_ASK_QUESTION_CHARACTERS),
            ...(each.html !== undefined && { html: each.html }),
            options: each.options,
            allowOther: true,
            ...(each.optionWidth !== undefined && { optionWidth: each.optionWidth }),
          })),
        }),
        ...(item.shownBefore !== undefined && item.shownBefore.length > 0 && { shownBefore: item.shownBefore }),
      },
      this.canvasAssetsOrigins,
      BROUGHT_ASSETS_ORIGIN_TOKEN,
    );
    const sent = this.machines.send(brought.machineId, {
      type: "room.brought-canvas-ask",
      roomId: brought.roomId,
      agentId: brought.agentId!,
      taskId: task.taskId,
      itemId: item.id,
      ask: payload,
    });
    if (sent) this.forwardedAsks.set(item.id, { broughtId: brought.id, machineId: brought.machineId, roomId: brought.roomId, agentId: brought.agentId! });
    return sent;
  }

  /** Tells the room's machine that a brought agent's waiting question was cancelled locally. */
  cancelAsk(_conversationId: string, itemId: string) {
    const forwarded = this.forwardedAsks.get(itemId);
    if (!forwarded) return;
    this.forwardedAsks.delete(itemId);
    this.machines.send(forwarded.machineId, { type: "room.brought-canvas-cancel", roomId: forwarded.roomId, agentId: forwarded.agentId, itemId });
  }

  private activeBroughtTask(conversationId: string) {
    const turn = this.turnsOnTasks.get(conversationId);
    const task = turn && this.store.findBroughtTaskById(turn.taskId);
    const brought = task?.state === "sent" ? this.store.findBroughtAgentHere(task.broughtId) : undefined;
    if (brought?.agentId && task) return { brought, task };
    const followup = this.followupTurns.get(conversationId);
    const followupBrought = followup ? this.store.findBroughtAgentHere(followup.broughtId) : undefined;
    return followupBrought?.agentId && followup ? { brought: followupBrought, task: { taskId: followup.turnId } } : null;
  }

  /** What a machine joined as a person said: whether it let an agent in, a task for one, how a call in its workspace came out, and its rooms with the agents still in them. */
  heard(machineId: string, message: ServerMessage) {
    const said = saidOf(message);
    switch (message.type) {
      case "snapshot":
        if (typeof said.you === "string") this.you.set(machineId, said.you);
        return this.followRooms(machineId, Array.isArray(said.rooms) ? said.rooms : []);
      case "room.upserted":
        return this.followRoom(machineId, said.room);
      case "room.deleted":
        return this.broughtInto(machineId, said.roomId).forEach((brought) => this.forget(brought));
      case "room.agent-brought":
        return this.agentLetIn(machineId, said);
      case "room.brought-task":
        return this.taskArrived(machineId, said);
      case "room.brought-ask-answered":
        return this.askAnswered(machineId, said);
      case "room.brought-stop":
        return this.stopRequested(machineId, said);
      case "room.workspace-answered":
        return this.workspaceAnswered(machineId, said);
      case "room.plugin-tools":
        return this.pluginToolsReceived(machineId, said);
      case "room.plugin-answered":
        return this.pluginAnswered(machineId, said);
    }
  }

  turnStarted(conversationId: string, turnSeq: number) {
    this.dropOpenSteps((step) => step.conversationId === conversationId);
    this.turnActivities.delete(conversationId);
    const task = this.taskStarting(conversationId, turnSeq);
    if (task) {
      this.followupTurns.delete(conversationId);
      this.turnsOnTasks.set(conversationId, { taskId: task.id, since: this.now() });
      this.turnActivities.set(conversationId, {
        taskId: task.taskId,
        phase: "thinking",
        toolCalls: 0,
        seenTools: new Set(),
        openTools: new Set(),
        openPermissions: new Set(),
        toolSteps: new Map(),
        lastSent: null,
      });
      this.tellStarted(task);
      return;
    }
    const followup = this.followupStarting(conversationId, turnSeq);
    if (!followup) return;
    const turnId = crypto.randomUUID();
    this.followupTurns.set(conversationId, { turnId, turnSeq, afterTaskId: followup.afterTaskId, broughtId: followup.brought.id, since: this.now() });
    this.turnActivities.set(conversationId, {
      taskId: turnId,
      phase: "thinking",
      toolCalls: 0,
      seenTools: new Set(),
      openTools: new Set(),
      openPermissions: new Set(),
      toolSteps: new Map(),
      lastSent: null,
    });
    if (followup.brought.agentId) {
      this.machines.send(followup.brought.machineId, {
        type: "room.brought-followup-started",
        roomId: followup.brought.roomId,
        agentId: followup.brought.agentId,
        afterTaskId: followup.afterTaskId,
        turnId,
      });
    }
  }

  /**
   * Always sends privacy-safe coarse progress (phase + tool count) to the room for every brought agent's turn,
   * and streams detailed steps when working in the room's workspace or when the bringer opted in to share steps.
   */
  eventAppended(conversationId: string, event: ConversationEvent) {
    const active = this.activeBroughtTask(conversationId);
    if (!active) return;
    const activity = this.turnActivityOf(conversationId, active.task.taskId);
    if (event.type === "permission") {
      activity.openPermissions.add(event.permissionId);
      activity.phase = "waiting-for-bringer";
      this.sendActivity(active.brought, active.task.taskId, activity);
      return;
    }
    if (event.type === "permission-resolved") {
      activity.openPermissions.delete(event.permissionId);
      if (activity.openPermissions.size === 0) {
        activity.phase = activity.openTools.size > 0 ? "tool" : "thinking";
      }
      this.sendActivity(active.brought, active.task.taskId, activity);
      return;
    }
    if (event.type !== "acp") return;
    const { update } = event;
    const sharesSteps = active.brought.workspaceId === null || active.brought.shareSteps === true;
    const streamsOwnTools = active.brought.workspaceId !== null && active.brought.shareSteps === true;

    if (update.sessionUpdate === "tool_call") {
      if (!activity.seenTools.has(update.toolCallId)) {
        activity.seenTools.add(update.toolCallId);
        activity.toolCalls += 1;
      }
      const status = toolStepStatusOf(update.status);
      if (status === "running") activity.openTools.add(update.toolCallId);
      else activity.openTools.delete(update.toolCallId);
      if (activity.openPermissions.size === 0) activity.phase = activity.openTools.size > 0 ? "tool" : "thinking";
      this.sendActivity(active.brought, active.task.taskId, activity);
      if (!sharesSteps) return;
      this.closeOpenStep(conversationId);
      if (streamsOwnTools) {
        const title = shownAsWritten(typeof update.title === "string" ? update.title : "").slice(0, BROUGHT_TOOL_TITLE_MOST_CHARACTERS) || "Tool";
        const existing = activity.toolSteps.get(update.toolCallId);
        const stepId = existing?.stepId ?? crypto.randomUUID();
        activity.toolSteps.set(update.toolCallId, { stepId, title, status });
        this.machines.send(active.brought.machineId, {
          type: "room.brought-step",
          roomId: active.brought.roomId,
          agentId: active.brought.agentId!,
          taskId: active.task.taskId,
          stepId,
          kind: "tool",
          delta: title,
          status,
        });
      }
      return;
    }

    if (update.sessionUpdate === "tool_call_update") {
      const nextStatus = update.status !== undefined ? toolStepStatusOf(update.status) : undefined;
      if (nextStatus === "done" || nextStatus === "failed") activity.openTools.delete(update.toolCallId);
      if (activity.openPermissions.size === 0) activity.phase = activity.openTools.size > 0 ? "tool" : "thinking";
      this.sendActivity(active.brought, active.task.taskId, activity);
      if (!streamsOwnTools) return;
      const existing = activity.toolSteps.get(update.toolCallId);
      if (!existing) return;
      const updatedTitle = typeof update.title === "string" ? shownAsWritten(update.title).slice(0, BROUGHT_TOOL_TITLE_MOST_CHARACTERS) : "";
      const nextTitle = updatedTitle || existing.title;
      const status = nextStatus ?? existing.status;
      if (nextTitle === existing.title && status === existing.status) return;
      const delta = nextTitle !== existing.title ? nextTitle : "";
      existing.title = nextTitle;
      existing.status = status;
      this.machines.send(active.brought.machineId, {
        type: "room.brought-step",
        roomId: active.brought.roomId,
        agentId: active.brought.agentId!,
        taskId: active.task.taskId,
        stepId: existing.stepId,
        kind: "tool",
        delta,
        status,
      });
      return;
    }

    if ((update.sessionUpdate !== "agent_thought_chunk" && update.sessionUpdate !== "agent_message_chunk") || update.content.type !== "text" || isInformational(update._meta)) return;
    const delta = update.content.text;
    if (!delta) return;
    if (activity.openPermissions.size === 0 && activity.openTools.size === 0) {
      activity.phase = update.sessionUpdate === "agent_thought_chunk" ? "thinking" : "writing";
      this.sendActivity(active.brought, active.task.taskId, activity);
    }
    if (!sharesSteps) return;
    const kind: Exclude<BroughtStepKind, "tool"> = update.sessionUpdate === "agent_thought_chunk" ? "thought" : "text";
    this.bufferStep(conversationId, active.brought, active.task.taskId, kind, delta);
  }

  /** The turn on a task ended: its final answer goes to the room, or how it ended without one. */
  turnEnded(conversationId: string, turnSeq: number) {
    this.closeOpenStep(conversationId);
    this.turnsOnTasks.delete(conversationId);
    this.turnActivities.delete(conversationId);
    const followup = this.followupTurns.get(conversationId);
    if (followup?.turnSeq === turnSeq) this.followupTurns.delete(conversationId);
    this.stopWorkspaceCalls((call) => call.conversationId === conversationId);
    this.stopPluginCalls((call) => call.conversationId === conversationId);
    const task = this.taskStarting(conversationId, turnSeq);
    if (task) {
      const { text, ended } = answerOf(this.store.listEventsFrom(conversationId, turnSeq));
      this.finish(task, text, ended);
      return;
    }
    if (followup?.turnSeq !== turnSeq) return;
    const brought = this.store.findBroughtAgentHere(followup.broughtId);
    if (!brought?.agentId) return;
    const { text, ended } = answerOf(this.store.listEventsFrom(conversationId, turnSeq));
    const message = {
      type: "room.brought-followup-answered" as const,
      roomId: brought.roomId,
      agentId: brought.agentId,
      afterTaskId: followup.afterTaskId,
      turnId: followup.turnId,
      text,
      ended,
    };
    if (!this.machines.send(brought.machineId, message)) {
      this.pendingFollowupAnswers.set(followup.turnId, { machineId: brought.machineId, roomId: brought.roomId, agentId: brought.agentId, afterTaskId: followup.afterTaskId, turnId: followup.turnId, text, ended });
    }
  }

  private turnActivityOf(conversationId: string, taskId: string): BroughtTurnActivity {
    const existing = this.turnActivities.get(conversationId);
    if (existing && existing.taskId === taskId) return existing;
    const created: BroughtTurnActivity = {
      taskId,
      phase: "thinking",
      toolCalls: 0,
      seenTools: new Set(),
      openTools: new Set(),
      openPermissions: new Set(),
      toolSteps: new Map(),
      lastSent: null,
    };
    this.turnActivities.set(conversationId, created);
    return created;
  }

  private sendActivity(brought: BroughtAgentHere, taskId: string, activity: BroughtTurnActivity) {
    if (!brought.agentId) return;
    if (activity.lastSent && activity.lastSent.phase === activity.phase && activity.lastSent.toolCalls === activity.toolCalls) return;
    activity.lastSent = { phase: activity.phase, toolCalls: activity.toolCalls };
    this.machines.send(brought.machineId, {
      type: "room.brought-activity",
      roomId: brought.roomId,
      agentId: brought.agentId,
      taskId,
      phase: activity.phase,
      toolCalls: activity.toolCalls,
    });
  }

  private bufferStep(conversationId: string, brought: BroughtAgentHere, taskId: string, kind: Exclude<BroughtStepKind, "tool">, delta: string) {
    if (!brought.agentId) return;
    let open = this.openSteps.get(conversationId);
    if (open && (open.kind !== kind || open.taskId !== taskId)) {
      this.closeOpenStep(conversationId);
      open = undefined;
    }
    if (!open) {
      open = {
        broughtId: brought.id,
        conversationId,
        machineId: brought.machineId,
        roomId: brought.roomId,
        agentId: brought.agentId,
        taskId,
        stepId: crypto.randomUUID(),
        kind,
        pending: "",
        timer: null,
      };
      this.openSteps.set(conversationId, open);
    }
    open.pending += delta;
    if (open.pending.length >= BROUGHT_STEP_DELTA_MOST_CHARACTERS || this.stepFlushMs <= 0) {
      this.flushOpenStep(conversationId);
    } else if (!open.timer) {
      open.timer = setTimeout(() => this.flushOpenStep(conversationId), this.stepFlushMs);
    }
  }

  private flushOpenStep(conversationId: string) {
    const open = this.openSteps.get(conversationId);
    if (!open) return;
    if (open.timer) {
      clearTimeout(open.timer);
      open.timer = null;
    }
    while (open.pending.length > 0) {
      const delta = open.pending.slice(0, BROUGHT_STEP_DELTA_MOST_CHARACTERS);
      open.pending = open.pending.slice(delta.length);
      this.machines.send(open.machineId, {
        type: "room.brought-step",
        roomId: open.roomId,
        agentId: open.agentId,
        taskId: open.taskId,
        stepId: open.stepId,
        kind: open.kind,
        delta,
      });
    }
  }

  private closeOpenStep(conversationId: string) {
    this.flushOpenStep(conversationId);
    this.openSteps.delete(conversationId);
  }

  private dropOpenSteps(which: (step: OpenBroughtStep) => boolean) {
    for (const [conversationId, step] of this.openSteps) {
      if (!which(step)) continue;
      if (step.timer) clearTimeout(step.timer);
      this.openSteps.delete(conversationId);
    }
  }

  /** What came of a task no turn is left to answer: of the last turn on it, or that it was not taken where none began. */
  private lostAnswer(conversationId: string, task: BroughtTask): { text: string; ended: BroughtAnswerEnd | null } {
    const began = this.store.listEventsOfTypes(conversationId, ["user-message"]).findLast(({ event }) => event.type === "user-message" && event.broughtTaskId === task.id);
    if (began) {
      const turn = firstTurnOf(this.store.listEventsFrom(conversationId, began.seq));
      return turn.some(endsTurn) ? answerOf(turn) : { ...answerOf(turn), ended: "stopped" };
    }
    return { text: "", ended: this.turnsOnTasks.get(conversationId)?.taskId === task.id ? "stopped" : "refused" };
  }

  private taskStarting(conversationId: string, turnSeq: number) {
    if (!this.store.listBroughtAgents().some((brought) => brought.conversationId === conversationId)) return undefined;
    const [first] = this.store.listEventsFrom(conversationId, turnSeq);
    const taskId = first?.seq === turnSeq && first.event.type === "user-message" ? first.event.broughtTaskId : undefined;
    return taskId === undefined ? undefined : this.store.findBroughtTaskById(taskId);
  }

  /** A script-resumed turn (e.g. from `when_done`) on a brought agent's conversation, tied back to its latest room task. */
  private followupStarting(conversationId: string, turnSeq: number) {
    const brought = this.store.listBroughtAgents().find((each) => each.conversationId === conversationId && each.agentId !== null);
    if (!brought) return undefined;
    const [first] = this.store.listEventsFrom(conversationId, turnSeq);
    if (first?.seq !== turnSeq || first.event.type !== "user-message" || !first.event.fromScript || first.event.broughtTaskId !== undefined) return undefined;
    const afterTaskId = this.latestRoomTaskId(conversationId, turnSeq);
    return afterTaskId ? { brought, afterTaskId } : undefined;
  }

  /** The room-side `taskId` of the most recent brought task sent to this conversation (at or before `beforeSeq` when given). */
  private latestRoomTaskId(conversationId: string, beforeSeq?: number): string | undefined {
    const last = this.store
      .listEventsOfTypes(conversationId, ["user-message"])
      .findLast(({ seq, event }) => (beforeSeq === undefined || seq < beforeSeq) && event.type === "user-message" && event.broughtTaskId !== undefined);
    const localTaskId = last?.event.type === "user-message" ? last.event.broughtTaskId : undefined;
    return localTaskId === undefined ? undefined : this.store.findBroughtTaskById(localTaskId)?.taskId;
  }

  private agentLetIn(machineId: string, said: Said) {
    const { requestId, roomId, agentId, problem } = said;
    const brought = typeof requestId === "string" ? this.store.findBroughtAgentHere(requestId) : undefined;
    const waited = brought?.machineId === machineId && brought.roomId === roomId && brought.agentId === null && this.lettingIn.has(brought.id);
    if (!brought) return isRoomId(roomId) && isRoomId(agentId) && this.machines.send(machineId, { type: "room.take-agent-out", roomId, agentId });
    if (!waited) return;
    if (!isRoomId(agentId) || problem !== null) return this.settleLettingIn(brought.id, refusalIn(problem));
    this.store.setBroughtAgentId(brought.id, agentId);
    this.conversationOf({ ...brought, agentId });
    this.settleLettingIn(brought.id, null);
    this.publish();
  }

  /** Done waiting for the room's machine to let the agent in: one it did not is forgotten. */
  private settleLettingIn(broughtId: string, problem: HostProblem | null) {
    const waiting = this.lettingIn.get(broughtId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.lettingIn.delete(broughtId);
    if (problem && this.store.findBroughtAgentHere(broughtId)?.agentId === null) this.store.deleteBroughtAgentHere(broughtId);
    waiting.settle(problem);
  }

  private pruneOwnWrites() {
    const cutoff = this.now() - OWN_WRITES_KEPT_MS;
    while (this.ownWrites.length > 0 && this.ownWrites[0]!.at < cutoff) this.ownWrites.shift();
  }

  /** Whether this host itself saw its owner write the asked message in that room for that agent; consumes the match so it cannot be replayed. */
  private takeOwnWrite(machineId: string, roomId: string, agentId: string, by: FramedAuthor, taskText: string): boolean {
    if (!isRoomRole(by.role)) return false;
    const asked = askedTextInRoomTask(taskText);
    if (!asked) return false;
    this.pruneOwnWrites();
    const index = this.ownWrites.findIndex(
      (entry) => entry.machineId === machineId && entry.roomId === roomId && entry.text === asked && (entry.tags === null || entry.tags.has(agentId)),
    );
    if (index === -1) return false;
    const matched = this.ownWrites[index]!;
    if (matched.tags === null) {
      this.ownWrites.splice(index, 1);
    } else {
      matched.tags.delete(agentId);
      if (matched.tags.size === 0) this.ownWrites.splice(index, 1);
    }
    return true;
  }

  private taskArrived(machineId: string, said: Said) {
    const { roomId, agentId, taskId, text, imageIds: rawImageIds, byName, byRole } = said;
    if (!isRoomId(roomId) || !isRoomId(agentId) || !isRoomId(taskId)) return;
    const known = this.store.findBroughtTask(machineId, taskId);
    if (known) return this.sentAgain(known);
    const brought = this.broughtInto(machineId, roomId).find((each) => each.agentId === agentId);
    const by = taskAuthorIn(byName, byRole);
    const takesIt = brought && by && typeof text === "string";
    if (!takesIt || this.store.broughtTasksQueued(brought.id).length >= MOST_BROUGHT_TASKS_QUEUED || !this.tasksArriving.allows(machineId)) {
      this.machines.send(machineId, { type: "room.brought-task-answered", roomId, agentId, taskId, text: "", ended: "refused" });
      return;
    }
    const imageIds = Array.isArray(rawImageIds)
      ? [...new Set(rawImageIds.filter((id): id is string => typeof id === "string" && isImageId(id)))].slice(-MAX_CATCH_UP_IMAGES)
      : [];
    const taskText = shownAsWritten(text.slice(0, BROUGHT_TASK_MOST_CHARACTERS));
    const task: BroughtTask = {
      id: crypto.randomUUID(),
      machineId,
      taskId,
      broughtId: brought.id,
      state: "waiting",
      byName: by.name,
      byRole: by.role,
      text: taskText,
      ...(imageIds.length > 0 && { imageIds }),
      at: this.now(),
      answer: null,
      ended: null,
    };
    this.store.insertBroughtTask(task);
    const fromYou = this.takeOwnWrite(machineId, roomId, agentId, by, taskText);
    if (fromYou || brought.othersTasks === "any-time") this.run(task);
    else this.hold(task, brought);
    this.changed();
  }

  /** A task the room's machine sent before, again, e.g. once this host is back: its answer goes again while still kept, one forgotten never runs again, and one running says so. */
  private sentAgain(task: BroughtTask) {
    if (task.state === "forgotten") return;
    if (task.state === "answered") return this.sendAnswer(task);
    const conversationId = this.store.findBroughtAgentHere(task.broughtId)?.conversationId;
    if (task.state === "sent" && conversationId && this.turnsOnTasks.get(conversationId)?.taskId === task.id) this.tellStarted(task);
  }

  private hold(task: BroughtTask, brought: BroughtAgentHere) {
    const conversationId = this.conversationOf(brought);
    if (!conversationId) return this.finish(task, "", "failed");
    const text = roomTaskNotificationText(task.text);
    this.notifications.notify(conversationId, { kind: "permission", ask: { kind: "task", by: task.byName, ...(text && { text }) } });
  }

  private run(task: BroughtTask) {
    const brought = this.store.findBroughtAgentHere(task.broughtId);
    const conversationId = brought && this.conversationOf(brought);
    if (!brought || !conversationId) return this.finish(task, "", "failed");
    const threadSeq = parseRoomCatchUp(task.text).threadSeq;
    let promptText = task.text;
    let imageIdsToFetch = task.imageIds ?? [];
    if (threadSeq !== null) {
      const runningTaskId = this.turnsOnTasks.get(conversationId)?.taskId;
      const queuedIds = this.sessions.broughtTasksInHand(conversationId).filter((id) => id !== runningTaskId && id !== task.id);
      const sameThread = queuedIds
        .map((id) => this.store.findBroughtTaskById(id))
        .filter((queued): queued is BroughtTask => queued !== undefined && queued.broughtId === task.broughtId && parseRoomCatchUp(queued.text).threadSeq === threadSeq);
      if (sameThread.length > 0) {
        this.sessions.dropQueuedBroughtTasks(
          conversationId,
          sameThread.map(({ id }) => id),
        );
        sameThread.forEach((superseded) => this.store.setBroughtTaskState(superseded.id, "forgotten"));
        promptText = mergeRoomCatchUps(
          sameThread.map(({ text }) => text),
          task.text,
        );
        imageIdsToFetch = [...new Set([...sameThread.flatMap(({ imageIds }) => imageIds ?? []), ...imageIdsToFetch])].slice(-MAX_CATCH_UP_IMAGES);
      }
    }
    this.store.setBroughtTaskState(task.id, "sent");
    const prompt = broughtTaskPrompt({ ...this.placeOf(brought), by: { role: task.byRole, name: task.byName }, text: promptText, inRoomsWorkspace: brought.workspaceId === null });
    const send = (imageIds: string[]) =>
      this.sessions.send(conversationId, prompt, imageIds, { fromScript: true, fromMirador: true, afterTurn: true, broughtTaskId: task.id }).catch(() => this.finish(task, "", "failed"));
    if (!imageIdsToFetch.length || !this.roomImageSource) {
      void send([]);
      return;
    }
    void this.fetchTaskImages(brought.machineId, brought.roomId, conversationId, imageIdsToFetch)
      .then((imageIds) => {
        if (!this.stillToRun(task.id)) return;
        return send(imageIds);
      })
      .catch(() => this.finish(task, "", "failed"));
  }

  private async fetchTaskImages(machineId: string, roomId: string, conversationId: string, remoteImageIds: string[]): Promise<string[]> {
    const source = this.roomImageSource;
    if (!source || !isRoomId(roomId)) return [];
    const saved: string[] = [];
    for (const remoteId of remoteImageIds.slice(-MAX_CATCH_UP_IMAGES)) {
      if (!isImageId(remoteId)) continue;
      try {
        let response = await source.fetchAsPerson(machineId, roomImageUrl(roomId, remoteId));
        let fromGif = false;
        if (!response?.ok && isRoomGifId(remoteId)) {
          response = await source.fetchAsPerson(machineId, roomGifUrl(roomId, remoteId));
          fromGif = true;
        }
        if (!response?.ok) continue;
        if (Number(response.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) continue;
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_IMAGE_BYTES) continue;
        const raw = new Uint8Array(buffer);
        if (fromGif) {
          const prepared = gifBytesForAgent(raw);
          if (!prepared) continue;
          const slice = prepared.bytes.buffer.slice(prepared.bytes.byteOffset, prepared.bytes.byteOffset + prepared.bytes.byteLength) as ArrayBuffer;
          saved.push(await source.images.save(conversationId, imageTypes[prepared.extension], slice));
          continue;
        }
        const extension = detectImageExtension(raw);
        if (!extension) continue;
        saved.push(await source.images.save(conversationId, imageTypes[extension], buffer));
      } catch {
        // Leave out an unreachable image rather than failing the task.
      }
    }
    return saved;
  }

  private workspaceAnswered(machineId: string, { roomId, agentId, callId, result }: Said) {
    const call = typeof callId === "string" ? this.workspaceCalls.get(callId) : undefined;
    if (call?.machineId !== machineId || call.roomId !== roomId || call.agentId !== agentId) return;
    call.settle(workspaceCallResultIn(result) ?? callRefused(ANSWER_UNREADABLE));
  }

  private pluginToolsReceived(machineId: string, { roomId, catalog }: Said) {
    if (!isRoomId(roomId)) return;
    const cleaned = broughtPluginCatalogIn(catalog);
    if (!cleaned) return;
    const key = `${machineId}\n${roomId}`;
    if (cleaned.tools.length === 0 && cleaned.instructions.length === 0) this.roomPluginCatalogs.delete(key);
    else this.roomPluginCatalogs.set(key, cleaned);
    for (const brought of this.broughtInto(machineId, roomId)) {
      if (brought.conversationId) this.pluginToolsChangedListener(brought.conversationId);
    }
  }

  private pluginAnswered(machineId: string, { roomId, agentId, callId, result }: Said) {
    const call = typeof callId === "string" ? this.pluginCalls.get(callId) : undefined;
    if (call?.machineId !== machineId || call.roomId !== roomId || call.agentId !== agentId) return;
    call.settle(broughtPluginResultIn(result) ?? callRefused(ANSWER_UNREADABLE));
  }

  private pluginCallsUnderWay(conversationId: string) {
    return [...this.pluginCalls.values()].filter((call) => call.conversationId === conversationId).length;
  }

  private endPluginCalls(which: (call: PluginCallUnderWay) => boolean, why: string) {
    [...this.pluginCalls.values()].filter(which).forEach(({ settle }) => settle(callRefused(why)));
  }

  private stopPluginCalls(which: (call: PluginCallUnderWay) => boolean) {
    [...this.pluginCalls]
      .filter(([, call]) => which(call))
      .forEach(([callId, { machineId, roomId, agentId }]) => this.machines.send(machineId, { type: "room.plugin-call-stopped", roomId, agentId, callId }));
    this.endPluginCalls(which, TURN_OVER);
  }

  private stopRequested(machineId: string, { roomId, agentId }: Said) {
    if (!isRoomId(roomId) || !isRoomId(agentId)) return;
    const brought = this.broughtInto(machineId, roomId).find((each) => each.agentId === agentId);
    if (!brought?.conversationId) return;
    this.stopWorkspaceCalls((call) => call.conversationId === brought.conversationId);
    this.stopPluginCalls((call) => call.conversationId === brought.conversationId);
    this.canvas?.withdrawWaitingAsks(brought.conversationId);
    void this.sessions.cancel(brought.conversationId).catch((error: unknown) =>
      console.error(`stopping brought agent ${agentId} in room ${roomId} failed:`, error),
    );
  }

  private askAnswered(machineId: string, { roomId, agentId, itemId, answer }: Said) {
    if (!this.canvas || !isRoomId(roomId) || !isRoomId(agentId) || !isRoomId(itemId)) return;
    const brought = this.broughtInto(machineId, roomId).find((each) => each.agentId === agentId);
    if (!brought?.conversationId) return;
    const item = this.store.findCanvasItem(itemId);
    if (!item || item.conversationId !== brought.conversationId || item.kind !== "ask" || item.status !== "waiting") return;
    const cleaned = broughtAskAnswerIn(answer);
    if (!cleaned) return;
    this.forwardedAsks.delete(itemId);
    const answerer: RoomAnswerer = cleaned.answerer ?? {
      author: { role: "owner", name: this.placeOf(brought).machineName || "Room owner" },
      ownWords: (cleaned.answers ?? [{ label: cleaned.label }]).map(() => true),
    };
    if (this.canvas.hasWaiter(itemId)) {
      this.canvas.answer(itemId, { label: cleaned.label }, cleaned.answers, undefined, answerer);
      return;
    }
    const remoteTaskId = cleaned.followUpTaskId;
    if (remoteTaskId) {
      const existing = this.store.findBroughtTask(machineId, remoteTaskId);
      if (existing) {
        this.canvas.recordAnswer(itemId, { label: cleaned.label }, cleaned.answers, answerer);
        this.sentAgain(existing);
        return;
      }
    }
    if (this.store.broughtTasksQueued(brought.id).length >= MOST_BROUGHT_TASKS_QUEUED || !this.tasksArriving.allows(machineId)) {
      if (remoteTaskId) this.machines.send(machineId, { type: "room.brought-task-answered", roomId, agentId, taskId: remoteTaskId, text: "", ended: "refused" });
      return;
    }
    const followUpText = this.canvas.recordAnswer(itemId, { label: cleaned.label }, cleaned.answers, answerer);
    const task: BroughtTask = {
      id: crypto.randomUUID(),
      machineId,
      taskId: remoteTaskId ?? crypto.randomUUID(),
      broughtId: brought.id,
      state: "waiting",
      byName: answerer.author.name,
      byRole: answerer.author.role,
      text: shownAsWritten(followUpText.slice(0, BROUGHT_TASK_MOST_CHARACTERS)),
      at: this.now(),
      answer: null,
      ended: null,
    };
    this.store.insertBroughtTask(task);
    if (brought.othersTasks === "any-time") this.run(task);
    else this.hold(task, brought);
    this.changed();
  }

  private callsUnderWay(conversationId: string) {
    return [...this.workspaceCalls.values()].filter((call) => call.conversationId === conversationId).length;
  }

  private endWorkspaceCalls(which: (call: WorkspaceCallUnderWay) => boolean, why: string) {
    [...this.workspaceCalls.values()].filter(which).forEach(({ settle }) => settle(callRefused(why)));
  }

  /** The room's machine hears that they are no longer wanted. */
  private stopWorkspaceCalls(which: (call: WorkspaceCallUnderWay) => boolean) {
    [...this.workspaceCalls]
      .filter(([, call]) => which(call))
      .forEach(([callId, { machineId, roomId, agentId }]) => this.machines.send(machineId, { type: "room.workspace-call-stopped", roomId, agentId, callId }));
    this.endWorkspaceCalls(which, TURN_OVER);
  }

  /** The task's answer, kept and sent to the room's machine once; one already answered, or of an agent taken out, is left. */
  private finish(task: BroughtTask, text: string, ended: BroughtAnswerEnd | null) {
    const current = this.store.findBroughtTaskById(task.id);
    if (!current || current.state === "answered" || current.state === "forgotten") return;
    this.store.answerBroughtTask(task.id, text, ended, this.now());
    this.sendAnswer({ ...current, answer: text, ended });
    this.changed();
  }

  private sendAnswer(task: BroughtTask) {
    const brought = this.store.findBroughtAgentHere(task.broughtId);
    if (!brought?.agentId) return;
    this.machines.send(brought.machineId, { type: "room.brought-task-answered", roomId: brought.roomId, agentId: brought.agentId, taskId: task.taskId, text: task.answer ?? "", ended: task.ended });
  }

  private tellStarted(task: BroughtTask) {
    const brought = this.store.findBroughtAgentHere(task.broughtId);
    if (brought?.agentId) this.machines.send(brought.machineId, { type: "room.brought-task-started", roomId: brought.roomId, agentId: brought.agentId, taskId: task.taskId });
  }

  /** The agent's conversation, made anew when there is none; null once its profile or its workspace of yours is gone. */
  private conversationOf(brought: BroughtAgentHere): string | null {
    if (brought.conversationId && this.store.hasConversation(brought.conversationId)) return brought.conversationId;
    const profile = this.store.findProfile(brought.profileId);
    if (!profile || (brought.workspaceId !== null && !this.store.findWorkspace(brought.workspaceId))) return null;
    const inRoomsWorkspace = brought.workspaceId === null;
    const launch = { harness: profile.harness, profileId: profile.id };
    const workspaceId = brought.workspaceId ?? this.emptyWorkspaceFor(brought, launch);
    const { id } = this.sessions.createBroughtIntoRoom(workspaceId, launch, this.titleOf(brought), inRoomsWorkspace);
    this.store.setBroughtAgentConversation(brought.id, id);
    this.publish();
    return id;
  }

  /** The internal workspace for agents working in the room's workspace: named as they are, its folder empty, never listed to clients. */
  private emptyWorkspaceFor(brought: BroughtAgentHere, defaultLaunch: Launch): string {
    const path = join(this.emptyFolders, `${brought.machineId}-${brought.roomId}`);
    mkdirSync(path, { recursive: true });
    const existing = this.store.findWorkspaceByPath(path);
    if (existing) return existing.id;
    const workspace = this.store.insertWorkspace({ id: crypto.randomUUID(), name: this.titleOf(brought), path, defaultLaunch, createdAt: this.now(), forBroughtAgents: true });
    return workspace.id;
  }

  private titleOf(brought: BroughtAgentHere) {
    const { roomName, machineName } = this.placeOf(brought);
    return `${roomName} · ${machineName}`;
  }

  /** The room and its machine by this host's own record of them. */
  private placeOf({ machineId, roomId }: BroughtAgentHere) {
    return { roomName: this.store.machineRooms(machineId).find(({ id }) => id === roomId)?.name ?? roomId, machineName: this.store.findMachine(machineId)?.name ?? "" };
  }

  private broughtInto(machineId: string, roomId: unknown) {
    return this.store.listBroughtAgents().filter((brought) => brought.machineId === machineId && brought.roomId === roomId);
  }

  /** The machine's rooms as it lists them, as many as this host reads: an agent no longer in its room is forgotten here, and one the owner brought that this host does not know is taken out. */
  private followRooms(machineId: string, listed: unknown[]) {
    const rooms = listed.slice(0, MOST_ROOMS_READ);
    const roomIds = new Set(rooms.map((room) => saidOf(room).id));
    this.store
      .listBroughtAgents()
      .filter((brought) => brought.machineId === machineId && brought.agentId !== null && !roomIds.has(brought.roomId))
      .forEach((brought) => this.forget(brought));
    rooms.forEach((room) => this.followRoom(machineId, room));
  }

  private followRoom(machineId: string, room: unknown) {
    const roomId = saidOf(room).id;
    if (!isRoomId(roomId)) return;
    const listed = agentsListedIn(room);
    const here = this.broughtInto(machineId, roomId);
    here.filter(({ agentId }) => agentId !== null && !listed.some(({ profileId }) => profileId === agentId)).forEach((brought) => this.forget(brought));
    const you = this.you.get(machineId);
    const lettingInThere = this.store.listBroughtAgents().some((brought) => brought.machineId === machineId && brought.agentId === null);
    if (!you || lettingInThere) return;
    listed
      .filter(({ profileId, brought }) => isRoomId(profileId) && saidOf(brought).personId === you && !here.some(({ agentId }) => agentId === profileId))
      .forEach(({ profileId }) => this.machines.send(machineId, { type: "room.take-agent-out", roomId, agentId: profileId as string }));
  }

  /** The agent is no longer here, nor are its tasks: its conversation and any empty room workspace made for it go, and any turn under way stops. */
  private forget(brought: BroughtAgentHere) {
    const unanswered = this.store.broughtTasksQueued(brought.id).map(({ id }) => id);
    this.store.deleteBroughtAgentHere(brought.id);
    this.pendingSharingSync.delete(brought.id);
    this.dropOpenSteps((step) => step.broughtId === brought.id);
    this.endWorkspaceCalls((call) => call.broughtId === brought.id, OUT_OF_THE_ROOM);
    this.endPluginCalls((call) => call.broughtId === brought.id, OUT_OF_THE_ROOM);
    for (const [itemId, forwarded] of this.forwardedAsks) {
      if (forwarded.broughtId === brought.id) this.forwardedAsks.delete(itemId);
    }
    if (brought.conversationId) {
      const workspaceId = this.store.findConversation(brought.conversationId)?.workspaceId;
      const hadRunningTurn = this.turnsOnTasks.delete(brought.conversationId) || this.followupTurns.delete(brought.conversationId);
      this.turnActivities.delete(brought.conversationId);
      for (const [turnId, pending] of this.pendingFollowupAnswers) {
        if (pending.machineId === brought.machineId && pending.roomId === brought.roomId && pending.agentId === brought.agentId) {
          this.pendingFollowupAnswers.delete(turnId);
        }
      }
      this.sessions.dropQueuedBroughtTasks(brought.conversationId, unanswered);
      this.canvas?.withdrawWaitingAsks(brought.conversationId);
      if (hadRunningTurn || this.sessions.broughtTasksInHand(brought.conversationId).length > 0) {
        void this.sessions.cancel(brought.conversationId).catch(() => {});
      }
      this.removeConversation(brought.conversationId);
      if (workspaceId) this.removeEmptyBroughtWorkspace(workspaceId);
    }
    this.settleLettingIn(brought.id, { code: "brought-agent-gone" });
    this.changed();
  }

  /** Removes brought conversations and synthetic room workspaces left behind by agents already taken out. */
  private pruneOrphaned() {
    const activeBrought = new Set(this.store.listBroughtAgents().flatMap(({ conversationId }) => (conversationId ? [conversationId] : [])));
    const conversations = this.store.listConversations();
    const roomConversations = new Set(conversations.flatMap(({ id, roomId }) => (roomId !== undefined ? [id] : [])));
    const keptSideChatOf = (sideChatOf?: string) => sideChatOf !== undefined && (roomConversations.has(sideChatOf) || activeBrought.has(sideChatOf));
    for (const conversation of conversations) {
      if (conversation.roomId === undefined && isBroughtConversation(conversation) && !activeBrought.has(conversation.id) && !keptSideChatOf(conversation.sideChatOf)) {
        this.deleteConversationIfPresent(conversation.id);
      }
    }
    for (const workspace of this.store.listWorkspaces()) {
      if (workspace.forBroughtAgents) this.removeEmptyBroughtWorkspace(workspace.id);
    }
  }

  private removeConversation(conversationId: string) {
    for (const sideChat of this.store.listConversations()) {
      if (sideChat.sideChatOf === conversationId) this.deleteConversationIfPresent(sideChat.id);
    }
    this.deleteConversationIfPresent(conversationId);
  }

  private deleteConversationIfPresent(conversationId: string) {
    if (!this.store.hasConversation(conversationId)) return;
    if (this.sessions.delete) this.sessions.delete(conversationId);
    else this.store.deleteConversation(conversationId);
  }

  private removeEmptyBroughtWorkspace(workspaceId: string) {
    const workspace = this.store.findWorkspace(workspaceId);
    if (!workspace?.forBroughtAgents) return;
    if (this.store.listConversations().some((conversation) => conversation.workspaceId === workspaceId)) return;
    this.store.deleteWorkspace(workspaceId);
    const root = resolve(this.emptyFolders);
    const folder = resolve(workspace.path);
    if (folder !== root && isInside(folder, root)) {
      if (!this.tryRemoveDirectory(folder)) void this.removeDirectoryOnceFree(folder, workspace.path);
    }
  }

  private tryRemoveDirectory(folder: string) {
    try {
      if (lstatSync(folder).isDirectory()) rmSync(folder, { recursive: true, force: true });
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  /** On Windows a stopping agent process can hold its cwd handle until killed; retry until free unless the room's workspace was created again. */
  private async removeDirectoryOnceFree(folder: string, workspacePath: string) {
    const giveUpAt = Date.now() + 15_000;
    while (Date.now() < giveUpAt) {
      await Bun.sleep(100);
      if (this.store.findWorkspaceByPath(workspacePath)) return;
      if (this.tryRemoveDirectory(folder)) return;
    }
  }

  private tasksWaiting(): BroughtTaskWaiting[] {
    return this.store.broughtTasksWaiting().flatMap((task) => {
      const brought = this.store.findBroughtAgentHere(task.broughtId);
      if (!brought) return [];
      const { id, byName, byRole, text, at } = task;
      return [{ id, broughtId: brought.id, conversationId: brought.conversationId, ...this.placeOf(brought), byName, byRole, text, at }];
    });
  }

  private conversationsHolding() {
    return new Set(this.tasksWaiting().flatMap(({ conversationId }) => conversationId ?? []));
  }

  /** The owner's pages hear of the agents and the tasks waiting, and a conversation that starts or stops holding one waits for them, or not. */
  private changed() {
    const before = this.holding;
    this.holding = this.conversationsHolding();
    [...new Set([...before, ...this.holding])].filter((id) => before.has(id) !== this.holding.has(id)).forEach((id) => this.sessions.heldTasksChanged(id));
    this.publish();
  }

  private publish() {
    this.hub.broadcast({ type: "brought-agents.listed", ...this.list() });
  }
}
