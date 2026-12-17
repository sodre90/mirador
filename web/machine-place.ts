import type { HostProblem } from "../shared/host-problems.ts";
import { randomId } from "../shared/random-id.ts";

const PLACE_MESSAGE = "mirador:machine-place";
const SHOWN_MESSAGE = "mirador:machine-shown";
const BROUGHT_WORK_MESSAGE = "mirador:open-brought-work";
const JUMP_TO_ROOM_MESSAGE = "mirador:jump-to-room-message";
const FIND_MESSAGE = "mirador:find";
const EDITOR_MESSAGE = "mirador:machine-editor";
const OPEN_IN_EDITOR_MESSAGE = "mirador:open-in-editor";
const OPENED_IN_EDITOR_MESSAGE = "mirador:opened-in-editor";

const MAX_REMOTE_EDITOR_PATH = 4096;
const MAX_REQUEST_ID = 100;
const RAIL_EDITOR_TIMEOUT_MS = 5_000;

/** Request from the outer Mirador to jump an invited room's frame to a specific message or thread. */
export interface JumpToRoomMessageRequest {
  roomId: string;
  messageSeq?: number | null;
  threadSeq?: number | null;
}

/** Tells an invited room's frame to open a thread or scroll to a message inside the room. */
export function tellTheMachineToJumpToRoomMessage(frame: HTMLIFrameElement | null, request: JumpToRoomMessageRequest) {
  frame?.contentWindow?.postMessage({ type: JUMP_TO_ROOM_MESSAGE, ...request }, "*");
}

/** A valid jump-to-room-message request from the outer Mirador; anything else is ignored. */
export function jumpToRoomMessageIn(data: unknown): JumpToRoomMessageRequest | null {
  const { type, roomId, messageSeq, threadSeq } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (type !== JUMP_TO_ROOM_MESSAGE || typeof roomId !== "string" || !roomId) return null;
  const validSeq = (value: unknown) => value === undefined || value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  if (!validSeq(messageSeq) || !validSeq(threadSeq)) return null;
  if ((messageSeq === undefined || messageSeq === null) && (threadSeq === undefined || threadSeq === null)) return null;
  return {
    roomId,
    ...(typeof messageSeq === "number" && { messageSeq }),
    ...(typeof threadSeq === "number" && { threadSeq }),
  };
}

/** Subscribes an invited room's frame to jump requests sent by the bringer's outer Mirador. */
export function onParentRoomJump(listener: (request: JumpToRoomMessageRequest) => void) {
  if (typeof window === "undefined" || window.parent === window) return () => {};
  const hear = (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const request = jumpToRoomMessageIn(event.data);
    if (request) listener(request);
  };
  window.addEventListener("message", hear);
  return () => window.removeEventListener("message", hear);
}

/** Focuses a shown machine or invited-room frame and asks it to open find. */
export function tellTheMachineToFind(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  frame.focus();
  frame.contentWindow?.postMessage({ type: FIND_MESSAGE }, "*");
}

/** Whether a message from the outer Mirador asks this frame to open find. */
export const isFindMessage = (data: unknown): boolean =>
  typeof data === "object" && data !== null && (data as { type?: unknown }).type === FIND_MESSAGE;

/** Subscribes a machine or invited-room frame to find requests forwarded from the outer Mirador. */
export function onParentFind(listener: () => void) {
  if (typeof window === "undefined" || window.parent === window) return () => {};
  const hear = (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (isFindMessage(event.data)) listener();
  };
  window.addEventListener("message", hear);
  return () => window.removeEventListener("message", hear);
}

/** Request from an invited room's frame to open Its work for an agent the viewer brought, optionally jumped to one room message. */
export interface OpenBroughtWorkRequest {
  roomId: string;
  agentId: string;
  messageSeq?: number;
}

/** Asks the bringer's outer Mirador to open Its work for an agent they brought into this room. */
export function askParentToOpenBroughtWork(request: OpenBroughtWorkRequest) {
  if (window.parent !== window) window.parent.postMessage({ type: BROUGHT_WORK_MESSAGE, ...request }, "*");
}

/** A valid open-brought-work message from an invited room's frame; anything else is ignored. */
export function openBroughtWorkIn(data: unknown): OpenBroughtWorkRequest | null {
  const { type, roomId, agentId, messageSeq } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (type !== BROUGHT_WORK_MESSAGE || typeof roomId !== "string" || typeof agentId !== "string" || !roomId || !agentId) return null;
  if (messageSeq !== undefined && (!Number.isSafeInteger(messageSeq) || (messageSeq as number) <= 0)) return null;
  return { roomId, agentId, ...(typeof messageSeq === "number" && { messageSeq }) };
}

/** In the frame another computer's Mirador shows this machine in: its rail, or the pane its invited rooms open in. */
export const shownInAnotherMirador = () => window.self !== window.top;

/** A machine's page in another computer's rail tells it which conversation, room or tool it shows, for the rail to come back to. */
export function tellTheRailThePlace(hash: string) {
  if (window.parent !== window) window.parent.postMessage({ type: PLACE_MESSAGE, hash }, "*");
}

/** The address part of a place message, if it names a conversation, a room, a tool or none; anything else a frame sends is ignored. */
export function placeIn(data: unknown) {
  const { type, hash } = (typeof data === "object" && data !== null ? data : {}) as { type?: unknown; hash?: unknown };
  return type === PLACE_MESSAGE && typeof hash === "string" && /^(#\/[cr]\/[\w-]+|#\/t\/[a-z0-9][a-z0-9-]*)?$/.test(hash) ? hash : null;
}

/** The rail keeps a machine it no longer shows loaded a while, hidden, where the machine's page would still be in sight; it tells the page each time. */
export function tellTheMachineItIsShown(frame: HTMLIFrameElement | null, shown: boolean) {
  frame?.contentWindow?.postMessage({ type: SHOWN_MESSAGE, shown }, "*");
}

const shownListeners = new Set<() => void>();
let shownByTheRail = true;

/** Listening from the start, before the page renders, so that what the rail says as the page loads is heard. */
if (typeof window !== "undefined" && window.parent !== window) {
  window.addEventListener("message", ({ source, data }: MessageEvent) => {
    const { type, shown } = (typeof data === "object" && data !== null ? data : {}) as { type?: unknown; shown?: unknown };
    if (source !== window.parent || type !== SHOWN_MESSAGE || typeof shown !== "boolean" || shown === shownByTheRail) return;
    shownByTheRail = shown;
    shownListeners.forEach((listener) => listener());
  });
}

/** Whether the rail of the computer this page is a machine in shows it; a page in no rail is always shown. */
export const isShownByTheRail = () => shownByTheRail;

export function whenTheRailShowsOrHides(listener: () => void) {
  shownListeners.add(listener);
  return () => void shownListeners.delete(listener);
}

/** Tells an own-machine rail frame what editor this computer will open its files in (or null when files open on the canvas). */
export function giveEditorToMachine(frame: HTMLIFrameElement | null, opensIn: string | null) {
  frame?.contentWindow?.postMessage({ type: EDITOR_MESSAGE, opensIn }, "*");
}

const editorListeners = new Set<() => void>();
let railEditorOpensIn: string | null = null;

if (typeof window !== "undefined" && window.parent !== window) {
  window.addEventListener("message", ({ source, data }: MessageEvent) => {
    const { type, opensIn } = (typeof data === "object" && data !== null ? data : {}) as { type?: unknown; opensIn?: unknown };
    if (source !== window.parent || type !== EDITOR_MESSAGE || (opensIn !== null && typeof opensIn !== "string") || opensIn === railEditorOpensIn) return;
    railEditorOpensIn = opensIn;
    editorListeners.forEach((listener) => listener());
  });
}

export const currentRailEditorOpensIn = () => railEditorOpensIn;

export function whenRailEditorChanges(listener: () => void) {
  editorListeners.add(listener);
  return () => void editorListeners.delete(listener);
}

/** Request from an own-machine rail frame to open a remote file in the viewing computer's local editor. */
export interface OpenInEditorRequest {
  requestId: string;
  project: string;
  file: string;
  line: number;
}

/** Reply from the viewing computer's Mirador to a rail frame's `mirador:open-in-editor` request. */
export interface OpenInEditorReply {
  requestId: string;
  opened: boolean;
  problem?: string;
  problemAbout?: HostProblem;
}

const isRemotePath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_REMOTE_EDITOR_PATH && !/[\0\r\n]/.test(value);

/** A valid open-in-editor request from a trusted own-machine rail frame; anything else is ignored. */
export function openInEditorIn(data: unknown): OpenInEditorRequest | null {
  const { type, requestId, project, file, line } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (
    type !== OPEN_IN_EDITOR_MESSAGE ||
    typeof requestId !== "string" ||
    requestId.length === 0 ||
    requestId.length > MAX_REQUEST_ID ||
    !isRemotePath(project) ||
    !isRemotePath(file) ||
    typeof line !== "number" ||
    !Number.isSafeInteger(line) ||
    line < 1
  ) {
    return null;
  }
  return { requestId, project, file, line };
}

/** A valid reply from the outer Mirador to `mirador:open-in-editor`; anything else is ignored. */
export function openedInEditorIn(data: unknown): OpenInEditorReply | null {
  const { type, requestId, opened, problem, problemAbout } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (type !== OPENED_IN_EDITOR_MESSAGE || typeof requestId !== "string" || !requestId || typeof opened !== "boolean") return null;
  const about =
    typeof problemAbout === "object" && problemAbout !== null && typeof (problemAbout as { code?: unknown }).code === "string"
      ? (problemAbout as HostProblem)
      : undefined;
  return {
    requestId,
    opened,
    ...(typeof problem === "string" && problem.length > 0 && { problem }),
    ...(about && { problemAbout: about }),
  };
}

/** Answers a trusted own-machine frame at its verified origin. */
export function replyOpenedInEditor(frame: HTMLIFrameElement | null, targetOrigin: string, reply: OpenInEditorReply) {
  frame?.contentWindow?.postMessage({ type: OPENED_IN_EDITOR_MESSAGE, ...reply }, targetOrigin);
}

/** Asks the outer Mirador (on the viewing computer) to open a remote file in its configured editor; falls back cleanly on timeout or older hosts. */
export function askTheRailToOpenInEditor(request: Omit<OpenInEditorRequest, "requestId">): Promise<Omit<OpenInEditorReply, "requestId">> {
  if (typeof window === "undefined" || window.parent === window) return Promise.resolve({ opened: false });
  const requestId = randomId();
  return new Promise((resolve) => {
    const finish = (answer: Omit<OpenInEditorReply, "requestId">) => {
      clearTimeout(timer);
      window.removeEventListener("message", hear);
      resolve(answer);
    };
    const hear = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const reply = openedInEditorIn(event.data);
      if (!reply || reply.requestId !== requestId) return;
      finish({ opened: reply.opened, ...(reply.problem && { problem: reply.problem }), ...(reply.problemAbout && { problemAbout: reply.problemAbout }) });
    };
    const timer = setTimeout(() => finish({ opened: false }), RAIL_EDITOR_TIMEOUT_MS);
    window.addEventListener("message", hear);
    window.parent.postMessage({ type: OPEN_IN_EDITOR_MESSAGE, requestId, ...request }, "*");
  });
}
