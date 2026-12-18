import type { AppDocumentState, InstalledApp, OpenApp } from "../shared/apps.ts";
import { englishProblem, type HostProblem } from "../shared/host-problems.ts";
import type { Activity, CanvasItem, Conversation, ConversationEvent, Profile, ShownProfile, StoredEvent } from "../shared/model.ts";
import { DEFAULT_CONVERSATIONS_SHOWN, DEFAULT_OLDER_AFTER, DEFAULT_SIDE_CHAT_ACCESS } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { NO_SANDBOX, NO_SANDBOX_ENGINES } from "../shared/sandbox.ts";
import type { RoomWorkspaceApproval } from "../shared/room-workspace.ts";
import type { RoomApproval, RoomPresence, RoomTaskApproval } from "../shared/rooms.ts";
import { agentStandIn, asksAgentsAs, broughtAgentName, PROFILES_MODEL, seesAgentsWorkIn, shownOnRoomCanvas, type Room } from "../shared/rooms.ts";
import { DEFAULT_GIF_SEARCH_SETTING } from "../shared/room-gifs.ts";
import { PERSON_WITHOUT_A_NAME, personGoesBy } from "../shared/people.ts";
import { DEFAULT_SHARE_LASTING, linkReaderRoomIdOf, sharedConversationStandIn, type ConversationShare } from "../shared/shares.ts";
import type { ShownToPerson, SocketData } from "./hub.ts";
import { canvasItemWithAssetsAt, roomEventsSeen, scrubbed, scrubbedRawOutput, scrubbedRoomEvent, sharedCanvasItemSeen, sharedEventsSeen, SharedStream, type Scrubbing } from "./shared-view.ts";
import type { Store } from "./store.ts";

const HIDDEN = null;

type Snapshot = Extract<ServerMessage, { type: "snapshot" }>;

type View<K extends ServerMessage["type"]> = (message: Extract<ServerMessage, { type: K }>, socket: SocketData) => ServerMessage[];

/**
 * What people in a room know one conversation of its agent by: the room and the agent, and a digest that tells it apart
 * from the agent's other conversations there, as when the room moves to another workspace, without naming it.
 */
export const conversationStandIn = (roomId: string, profileId: string, conversationId: string) =>
  `${agentStandIn(roomId, profileId)}/${new Bun.CryptoHasher("sha256").update(conversationId).digest("hex").slice(0, 16)}`;

/** The conversation of a room agent (active or previously removed), by the stand-in the person knows it by, in a room where they read the agents' work; null for any other. */
export function conversationBehindStandIn(
  store: Pick<Store, "roomsOf" | "listRoomConversations"> & Partial<Pick<Store, "findRoom" | "shareLinkSecretOf">>,
  personId: string,
  standIn: string,
): string | null {
  const linkRoomId = linkReaderRoomIdOf(personId);
  if (linkRoomId !== null) {
    const room = store.findRoom?.(linkRoomId);
    return room?.shares && isReadable(room.shares) && (store.shareLinkSecretOf?.(room.id) ?? null) !== null && sharedConversationStandIn(room.id) === standIn
      ? room.shares.conversationId
      : null;
  }
  const shared = store.roomsOf(personId).find(({ id, shares }) => shares && isReadable(shares) && sharedConversationStandIn(id) === standIn);
  if (shared?.shares) return shared.shares.conversationId;
  const watched = store
    .roomsOf(personId)
    .filter((room) => seesAgentsWorkIn(room, personId))
    .flatMap((room) => {
      const fromAgents = room.agents.flatMap(({ profileId, conversationId }) => (conversationId !== null ? [[conversationId, profileId] as const] : []));
      const fromSaved = store.listRoomConversations(room.id).flatMap(({ id, profileId }) => (profileId !== null ? [[id, profileId] as const] : []));
      return [...fromAgents, ...fromSaved].flatMap(([conversationId, profileId]) => (conversationStandIn(room.id, profileId, conversationId) === standIn ? [conversationId] : []));
    });
  return watched[0] ?? null;
}

/** A share its readers may still read: one whose time has not run out. */
export const isReadable = ({ expiresAt }: Pick<ConversationShare, "expiresAt">, now = Date.now()) => expiresAt === null || expiresAt > now;

/**
 * A room as a person in it sees it: its people by id and role alone, whom they tag and see vote, nothing of the
 * workspace its agents work in, the models the owner chose for them, what they are given or whether they run in a sandbox, and in place of each
 * agent's conversation there a stand-in that names none; of an agent someone brought, who did, its name and kind,
 * whether it is here, and whether it works in the room's workspace.
 */
const roomSeenBy = ({ id, name, agents, permissions, people, peoplesTasksWait, membersBringAgents, plugins, customEmojis, createdAt, shares, sharesPage }: Room): Room => ({
  id,
  name,
  workspaceId: "",
  agents: agents.map(({ profileId, conversationId, answering, background, brought }) => ({
    profileId,
    conversationId: conversationId === null ? null : conversationStandIn(id, profileId, conversationId),
    answering,
    ...(background && { background }),
    ...PROFILES_MODEL,
    variables: {},
    wholeHostEnvironment: false,
    ...(brought && {
      brought: {
        personId: brought.personId,
        name: brought.name,
        harness: brought.harness,
        here: brought.here,
        ...(brought.workspace !== undefined && { workspace: brought.workspace }),
        ...(brought.sharesSteps && { sharesSteps: true }),
      },
    }),
  })),
  permissions,
  people: people.map(({ personId, role, inBrowser }) => ({ personId, role, ...(inBrowser && { inBrowser }) })),
  peoplesTasksWait,
  claudeSetup: ALL_OF_CLAUDE_SETUP,
  agentsReadGuests: true,
  membersBringAgents,
  broughtAgentsFollowPermissions: false,
  sandbox: NO_SANDBOX,
  plugins,
  ...(customEmojis && customEmojis.length > 0 && { customEmojis }),
  createdAt,
  ...(shares && { shares: { ...shares, conversationId: sharedConversationStandIn(id) } }),
  ...(sharesPage && { sharesPage: { ...sharesPage, conversationId: sharedConversationStandIn(id) } }),
});

/** A page or question of a room's agent as people in the room see it: its conversation's stand-in in place of its conversation. */
const canvasItemSeen = (item: CanvasItem, roomId: string, profileId: string): CanvasItem => ({ ...item, conversationId: conversationStandIn(roomId, profileId, item.conversationId) });

/** A request a room's agent waits on, as an approver of the room sees it: its conversation's stand-in and its details scrubbed. */
const approvalSeen = (approval: RoomApproval, scrubbing: Scrubbing): RoomApproval => ({
  ...approval,
  conversationId: approval.conversationId.startsWith(`${approval.roomId}/`)
    ? approval.conversationId
    : conversationStandIn(approval.roomId, approval.profileId, approval.conversationId),
  file: approval.file === null ? null : scrubbed(approval.file, scrubbing),
  request: {
    ...approval.request,
    title: scrubbed(approval.request.title, scrubbing),
    command: approval.request.command === null ? null : scrubbed(approval.request.command, scrubbing),
    description: approval.request.description === null ? null : scrubbed(approval.request.description, scrubbing),
    options: approval.request.options.map((option) => ({ ...option, name: scrubbed(option.name, scrubbing) })),
  },
});

/**
 * A room agent's conversation as a person who reads its work sees it: under its stand-in, whether it is at work and
 * what it is running now, and nothing of its settings, its title, what waits in it or what it took.
 */
export const conversationSeen = ({ harness, profileId, status, roomId, activity, createdAt, updatedAt }: Conversation, standIn: string): Conversation => ({
  id: standIn,
  workspaceId: "",
  harness,
  profileId,
  title: "",
  titleSetByUser: false,
  acpSessionId: null,
  askMode: "wait",
  bypassPermissions: false,
  status,
  statusDetail: null,
  openInTerminal: null,
  contextUsage: null,
  queuedMessages: [],
  usageLimit: null,
  jobWaits: [],
  planUsageAlerts: [],
  asyncTasks: [],
  waitingFor: null,
  pendingRequest: null,
  lastWords: null,
  activity,
  configOptions: [],
  position: 0,
  ...(roomId !== undefined && { roomId }),
  createdAt,
  updatedAt,
});

/** What the agent does now, with the title and the commands it runs scrubbed. */
export const activityScrubbed = (activity: Activity, scrubbing: Scrubbing): Activity => ({
  ...activity,
  title: scrubbed(activity.title, scrubbing),
  ...(activity.commands && { commands: activity.commands.map((command) => scrubbed(command, scrubbing)) }),
});

/**
 * A shared conversation as its readers see it: as a room agent's is seen, in the room that shares it, but by its title,
 * and what the agent is doing now only as far as the share shows the agent's steps, scrubbed.
 */
function sharedConversationSeen(conversation: Conversation, standIn: string, roomId: string, { visibility }: ConversationShare, scrubbing: Scrubbing): Conversation {
  const { activity } = conversation;
  const activitySeen = activity && (visibility === "replies" ? { kind: "working" as const, title: "" } : activityScrubbed(activity, scrubbing));
  return { ...conversationSeen(conversation, standIn), roomId, title: scrubbed(conversation.title, scrubbing), activity: activitySeen };
}

/** What of a turn's end a person who reads the agent's work sees: not what the turn took or on which model, which the room tells its owner alone. */
const MEASURES_SEEN = ["startedAt", "toolCalls", "filesEdited"] as const;

const measuresSeen = (spend: Partial<Record<(typeof MEASURES_SEEN)[number], number>>) =>
  Object.fromEntries(MEASURES_SEEN.flatMap((measure) => (spend[measure] === undefined ? [] : [[measure, spend[measure]]])));

/** The ACP updates of an agent's work that a person reading it may see; session state, quotas and model choices stay the owner's. */
const WORK_SESSION_UPDATES = new Set<Extract<ConversationEvent, { type: "acp" }>["update"]["sessionUpdate"]>([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "current_mode_update",
  "notice",
]);

type ConversationError = Extract<ConversationEvent, { type: "error" }>;

/** Any other error is about the owner's setup, and may hold what the owner's commands printed. */
const cameOfAgentsWork = ({ continuable, usageLimit }: ConversationError) => continuable === true || usageLimit !== undefined;

const TURN_NOT_STARTED: HostProblem = { code: "room-agent-turn-not-started" };

function errorSeen(event: ConversationError): ConversationError | null {
  const { message, problem, usageLimit, authRequired, continuable, endsTurn } = event;
  if (cameOfAgentsWork(event)) {
    return { type: "error", message, ...(problem && { problem }), ...(usageLimit && { usageLimit }), ...(authRequired && { authRequired }), ...(continuable && { continuable }), ...(endsTurn && { endsTurn }), ...measuresSeen(event) };
  }
  return endsTurn ? { type: "error", message: englishProblem(TURN_NOT_STARTED), problem: TURN_NOT_STARTED, endsTurn, ...measuresSeen(event) } : null;
}

type EventView<K extends ConversationEvent["type"]> = (event: Extract<ConversationEvent, { type: K }>) => ConversationEvent | null;

const EVENT_HIDDEN = () => null;

/**
 * Every event kind a conversation can hold, explicitly allowed (with only the fields safe for room collaborators and
 * approvers) or hidden. A new ConversationEvent kind missing here does not compile.
 */
const EVENT_VIEWS: { [K in ConversationEvent["type"]]: EventView<K> } = {
  "user-message": ({ text, authorId, fromScript, fromMirador, fromPlugin, roomMessageId }) => ({
    type: "user-message",
    text,
    ...(authorId !== undefined && { authorId }),
    ...(fromScript && { fromScript }),
    ...(fromMirador && { fromMirador }),
    ...(fromPlugin !== undefined && { fromPlugin }),
    ...(roomMessageId !== undefined && { roomMessageId }),
  }),
  acp: (event) => (WORK_SESSION_UPDATES.has(event.update.sessionUpdate) ? { type: "acp", update: event.update } : null),
  permission: ({ permissionId, toolCall, options, edits }) => ({
    type: "permission",
    permissionId,
    toolCall,
    options,
    ...(edits !== undefined && { edits }),
  }),
  "permission-resolved": ({ permissionId, optionId }) => ({ type: "permission-resolved", permissionId, optionId }),
  "turn-end": (event) => ({
    type: "turn-end",
    stopReason: event.stopReason,
    ...(event.cutShortByRestart && { cutShortByRestart: true }),
    ...measuresSeen(event),
  }),
  error: errorSeen,
  "steered-messages-returned": ({ seqs }) => ({ type: "steered-messages-returned", seqs }),
  "context-cleared": () => ({ type: "context-cleared" }),
  "agent-reloaded": () => ({ type: "agent-reloaded" }),
  "agent-process-ended": () => ({ type: "agent-process-ended" }),
  "usage-limit-wait-stopped": () => ({ type: "usage-limit-wait-stopped" }),
  "files-kept": EVENT_HIDDEN,
  "user-command": EVENT_HIDDEN,
  "user-command-output": EVENT_HIDDEN,
  "user-command-ended": EVENT_HIDDEN,
  "user-command-dropped": EVENT_HIDDEN,
  "profile-changed": EVENT_HIDDEN,
  "update-available": EVENT_HIDDEN,
  "login-ended": EVENT_HIDDEN,
  "sandbox-sign-in-ended": EVENT_HIDDEN,
  revert: EVENT_HIDDEN,
  "job-wait-ended": EVENT_HIDDEN,
  "plan-usage-alert": EVENT_HIDDEN,
};

/**
 * An event of a room agent's conversation filtered to the allow-list, before scrubbing secrets and folders.
 * Shared with `shared-view.ts` so shares and room views scrub each event once with their own rules.
 */
export function allowedEvent(stored: StoredEvent): StoredEvent | null {
  const view = EVENT_VIEWS[stored.event.type] as EventView<ConversationEvent["type"]> | undefined;
  const seen = view ? view(stored.event) : null;
  return seen === null ? null : { seq: stored.seq, at: stored.at, event: seen };
}

/**
 * An event of a room agent's conversation as a person who reads its work sees it: only explicitly allow-listed agent
 * work events and fields, scrubbed of secrets, host folders and non-layout agent notes.
 */
export function eventSeen(stored: StoredEvent, scrubbing: Scrubbing = NOTHING_KNOWN_TO_SCRUB()): StoredEvent | null {
  const seen = allowedEvent(stored);
  return seen === null ? null : { ...seen, event: scrubbedRoomEvent(seen.event, scrubbing) };
}

/** A room's agent as people in the room see it: its name and the agent it runs on, none of its settings. */
const agentSeen = ({ id, name, harness }: Profile): ShownProfile => ({
  id,
  name,
  harness,
  environment: "",
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 0,
});

/** The agents of the rooms, by their profiles. */
export function agentsOfRooms(store: Pick<Store, "listProfiles">, rooms: Room[]) {
  const agentIds = new Set(rooms.flatMap(({ agents }) => agents.map(({ profileId }) => profileId)));
  return store.listProfiles().filter(({ id }) => agentIds.has(id));
}

type PeopleSeen = Pick<Store, "roomsOf" | "listPeople" | "ownerId" | "writersInRoomsOf">;

/**
 * The people a person other than the owner sees: the owner, who is in every room, themselves, everyone who shares a room
 * with them, and everyone who wrote in those rooms, so messages of people since taken out keep their names.
 */
export function peopleSeenBy(store: PeopleSeen, personId: string) {
  const sharingARoom = store.roomsOf(personId).flatMap(({ people }) => people.map((person) => person.personId));
  const seen = new Set([store.ownerId(), personId, ...sharingARoom, ...store.writersInRoomsOf(personId)]);
  return store.listPeople().filter(({ id }) => seen.has(id));
}

/** What the rooms call the agents people brought into them. */
export function broughtAgentNamesIn(store: Pick<Store, "listPeople">, rooms: Room[]) {
  const people = store.listPeople();
  return rooms.flatMap(({ agents }) =>
    agents.flatMap(({ brought }) => (brought ? [broughtAgentName(personGoesBy(people.find(({ id }) => id === brought.personId), PERSON_WITHOUT_A_NAME), brought.name)] : [])),
  );
}

/** The names of the people and agents a person other than the owner sees, their own left out: whether one is taken tells them of nobody they don't see. */
export const namesOthersGoBy = (store: PeopleSeen & Pick<Store, "listProfiles">, personId: string) => [
  ...peopleSeenBy(store, personId).flatMap(({ id, name }) => (id === personId ? [] : [name])),
  ...agentsOfRooms(store, store.roomsOf(personId)).map(({ name }) => name),
  ...broughtAgentNamesIn(store, store.roomsOf(personId)),
];

/** The names a room shows and frames, a person's own left out: its owner's, its people's and those of who wrote there, and its agents'. */
export function namesShownIn(store: PeopleSeen & Pick<Store, "listProfiles" | "writersIn">, room: Room, besides: string) {
  const shown = new Set([store.ownerId(), ...room.people.map(({ personId }) => personId), ...store.writersIn(room.id)]);
  shown.delete(besides);
  return [
    ...store.listPeople().flatMap(({ id, name }) => (shown.has(id) ? [name] : [])),
    ...agentsOfRooms(store, [room]).map(({ name }) => name),
    ...broughtAgentNamesIn(store, [room]),
  ];
}

export interface PersonViewApps {
  installed(): InstalledApp[];
  roomsHoldingDocument(documentId: string): string[];
}

/** The documents an app opened before name files of the workspace, which a room's people aren't all shown, and only its owner opens another. */
const withoutRecentFiles = ({ recentFiles: _, ...state }: AppDocumentState): AppDocumentState => state;

const NO_APPS_VIEW: PersonViewApps = { installed: () => [], roomsHoldingDocument: () => [] };

/** For a host that knows no secrets or folders of its own to scrub, as in tests: what looks like a secret is still masked. */
const NOTHING_KNOWN_TO_SCRUB = (): Scrubbing => ({ secrets: [], places: [] });

/** How long what a shared conversation is scrubbed of is taken as it was, as working it out reads every profile. */
const SCRUBBING_KEPT_MS = 10_000;

function keptFor<T>(milliseconds: number, make: () => T): () => T {
  let made: { value: T; at: number } | null = null;
  return () => {
    if (made === null || Date.now() - made.at > milliseconds) made = { value: make(), at: Date.now() };
    return made.value;
  };
}

/**
 * What a signed-in person other than the machine's owner sees of each message the host sends: their rooms, the people
 * and agents in them, those rooms' messages, canvases, and open apps, and in a room they approve in, what waits for an
 * approver there, as made for them; nothing else. A message type missing here does not compile.
 */
export function personView(
  store: PeopleSeen &
    Pick<Store, "findRoom" | "listProfiles" | "findConversation" | "listRoomConversations" | "findRoomThread" | "findRoomBroughtCanvasItem" | "shareOf" | "startedFromReadBy"> &
    Partial<Pick<Store, "shareLinkSecretOf">>,
  canvasViewsOf: () => Record<string, string> = () => ({}),
  apps: PersonViewApps = NO_APPS_VIEW,
  roomTabsOf: () => Record<string, string> = () => ({}),
  shareScrubbing: (conversation: Conversation) => Scrubbing = NOTHING_KNOWN_TO_SCRUB,
  ownersCanvasOrigins: readonly string[] = [],
): ShownToPerson {
  const linkShareRoom = (personId: string): Room | undefined => {
    const roomId = linkReaderRoomIdOf(personId);
    if (roomId === null) return undefined;
    const room = store.findRoom(roomId);
    const share = room?.shares ?? room?.sharesPage;
    return room && share && isReadable(share) && (store.shareLinkSecretOf?.(room.id) ?? null) !== null ? room : undefined;
  };
  const roomsOfPerson = (personId: string): Room[] => {
    if (linkReaderRoomIdOf(personId) !== null) {
      const linked = linkShareRoom(personId);
      return linked ? [linked] : [];
    }
    return store.roomsOf(personId);
  };
  const isMemberOf = (room: Room, personId: string) =>
    linkReaderRoomIdOf(personId) === room.id
      ? linkShareRoom(personId)?.id === room.id
      : room.people.some((person) => person.personId === personId);
  const isIn = (socket: SocketData, roomId: string) => {
    const room = store.findRoom(roomId);
    return room !== undefined && isMemberOf(room, socket.personId);
  };
  const isNonGuestIn = (socket: SocketData, roomId: string) => {
    const member = store.findRoom(roomId)?.people.find(({ personId }) => personId === socket.personId);
    return member !== undefined && asksAgentsAs(member.role);
  };
  const shownIf = (shown: boolean, message: ServerMessage) => (shown ? [message] : []);
  const canvasViewsFor = (rooms: Room[], all: Record<string, string>, extra: Iterable<string> = []): Record<string, string> => {
    const allowed = new Set([...rooms.flatMap(({ plugins }) => plugins), ...extra]);
    return Object.fromEntries(Object.entries(all).filter(([plugin]) => allowed.has(plugin)));
  };
  const roomTabsFor = (rooms: Room[], socket: SocketData, all: Record<string, string>): Record<string, string> => {
    const allowed = new Set(
      rooms
        .filter((room) => {
          const member = room.people.find(({ personId }) => personId === socket.personId);
          return member !== undefined && asksAgentsAs(member.role);
        })
        .flatMap(({ plugins }) => plugins),
    );
    return Object.fromEntries(Object.entries(all).filter(([plugin]) => allowed.has(plugin)));
  };
  const openAppsFor = (rooms: Room[], all: OpenApp[]): OpenApp[] => {
    const byConversation = new Map<string, { room: Room; profileId: string; brought: boolean }>();
    for (const room of rooms) {
      for (const { profileId, conversationId, brought } of room.agents) {
        if (brought) byConversation.set(agentStandIn(room.id, profileId), { room, profileId, brought: true });
        else if (conversationId !== null) byConversation.set(conversationId, { room, profileId, brought: false });
      }
    }
    return all.flatMap((openApp) => {
      const match = byConversation.get(openApp.conversationId);
      if (!match || !match.room.plugins.includes(openApp.app)) return [];
      return [
        {
          ...openApp,
          workspaceId: match.room.id,
          conversationId: match.brought ? openApp.conversationId : conversationStandIn(match.room.id, match.profileId, openApp.conversationId),
        },
      ];
    });
  };
  const installedAppsFor = (rooms: Room[], all: InstalledApp[], open: OpenApp[] = []): InstalledApp[] => {
    const allowed = new Set([...rooms.flatMap(({ plugins }) => plugins), ...open.map(({ app }) => app)]);
    return all.filter(({ name }) => allowed.has(name));
  };
  const readsAgentsWorkIn = (socket: SocketData, roomId: string) => {
    const room = store.findRoom(roomId);
    return room !== undefined && seesAgentsWorkIn(room, socket.personId);
  };
  const waitsFor = (socket: SocketData) => (waiting: RoomApproval | RoomTaskApproval | RoomWorkspaceApproval) => isIn(socket, waiting.roomId) && waiting.approvers.includes(socket.personId);

  const agentsOf = (rooms: Room[]) => agentsOfRooms(store, rooms);

  /** The agents' conversations of the room whose work the person reads there (including those of removed agents whose history is kept), each by its real id with its stand-in. */
  const watchedIn = (room: Room, personId: string) => {
    if (room.shares) {
      const readsIt = isReadable(room.shares) && isMemberOf(room, personId);
      return new Map(readsIt ? [[room.shares.conversationId, sharedConversationStandIn(room.id)]] : []);
    }
    if (!seesAgentsWorkIn(room, personId)) return new Map<string, string>();
    const entries: [string, string][] = [
      ...room.agents.flatMap(({ profileId, conversationId }): [string, string][] => (conversationId === null ? [] : [[conversationId, conversationStandIn(room.id, profileId, conversationId)]])),
      ...store
        .listRoomConversations(room.id)
        .flatMap(({ id, profileId }): [string, string][] => (profileId === null ? [] : [[id, conversationStandIn(room.id, profileId, id)]])),
    ];
    return new Map(entries);
  };

  /** A conversation an agent works in now, by its stand-in and room, in a room where the person reads the agents' work; null for any other. */
  const watched = (conversationId: string, socket: SocketData) => {
    const roomId = store.findConversation(conversationId)?.roomId;
    const room = typeof roomId === "string" ? store.findRoom(roomId) : undefined;
    const standIn = room && watchedIn(room, socket.personId).get(conversationId);
    return room && standIn ? { standIn, roomId: room.id } : null;
  };

  const watchedStandIn = (conversationId: string, socket: SocketData) => watched(conversationId, socket)?.standIn ?? null;

  const scrubbingKept = new Map<string, () => Scrubbing>();

  /** What a conversation is scrubbed of, worked out again once it was kept a while, for all non-owners reading it. */
  const scrubbingOf = (conversation: Conversation) => {
    const kept = scrubbingKept.get(conversation.id) ?? keptFor(SCRUBBING_KEPT_MS, () => shareScrubbing(store.findConversation(conversation.id) ?? conversation));
    scrubbingKept.set(conversation.id, kept);
    return kept;
  };

  /** Lazy scrubbing lookup by conversation id, falling back to pattern-only masking when the conversation is gone or brought. */
  const scrubbingFor = (conversationId: string): (() => Scrubbing) => {
    const conversation = store.findConversation(conversationId);
    return conversation ? scrubbingOf(conversation) : NOTHING_KNOWN_TO_SCRUB;
  };

  /** The share through which the person reads the conversation, while they may; null for any other. */
  const shareRead = (conversationId: string, socket: SocketData) => {
    const room = store.shareOf(conversationId);
    if (!room?.shares || !isReadable(room.shares) || !isIn(socket, room.id)) return null;
    const conversation = store.findConversation(conversationId);
    return conversation ? { share: room.shares, standIn: sharedConversationStandIn(room.id), roomId: room.id, scrubbing: scrubbingOf(conversation) } : null;
  };

  /** A conversation as a person who reads its work sees it: with its activity scrubbed, and through a share its title too. */
  const roomConversationSeen = (conversation: Conversation, standIn: string, scrubbing: Scrubbing): Conversation => {
    const seen = conversationSeen(conversation, standIn);
    return { ...seen, activity: seen.activity ? activityScrubbed(seen.activity, scrubbing) : null };
  };

  const conversationSeenIn = (room: Room, conversation: Conversation, standIn: string): Conversation => {
    const scrubbing = scrubbingOf(conversation)();
    return room.shares ? sharedConversationSeen(conversation, standIn, room.id, room.shares, scrubbing) : roomConversationSeen(conversation, standIn, scrubbing);
  };

  /** The reader's live view of a shared conversation, begun afresh with its history, or going on from `before` at the share's visibility now. */
  const streamFor = (conversationId: string, socket: SocketData, read: NonNullable<ReturnType<typeof shareRead>>, before?: SharedStream) => {
    const stream = before ? before.seenAt(read.share.visibility) : new SharedStream(read.share.visibility, read.scrubbing);
    socket.sharedStreams.set(conversationId, stream);
    return stream;
  };

  /** A collaborator or approver's live scrubbed view of a room agent's conversation. */
  const roomStreamFor = (conversationId: string, socket: SocketData, scrubbing: () => Scrubbing) => {
    const stream = new SharedStream("room", scrubbing);
    socket.sharedStreams.set(conversationId, stream);
    return stream;
  };

  /** Conversations of a room the page was told of and may read no longer go, and so does following them. */
  const conversationsLetGo = (socket: SocketData, roomId: string, readable: ReadonlyMap<string, string> = new Map()): ServerMessage[] => {
    const gone = [...socket.agentConversationsShown].filter(([conversationId, shown]) => shown.roomId === roomId && !readable.has(conversationId));
    gone.forEach(([conversationId]) => {
      socket.agentConversationsShown.delete(conversationId);
      socket.subscriptions.delete(conversationId);
      socket.lowDataSubscriptions.delete(conversationId);
      socket.sharedStreams.delete(conversationId);
    });
    return gone.map(([, { standIn }]) => ({ type: "conversation.deleted", conversationId: standIn }));
  };

  /** The page is told of a conversation it may read, under its stand-in; one it was told of and may read no longer, of the agent's past ones or after a change of role, goes, and so does following it. */
  const watchedConversationsNews = (room: Room, socket: SocketData, conversations: Conversation[]): ServerMessage[] => {
    const readable = watchedIn(room, socket.personId);
    const gone = conversationsLetGo(socket, room.id, readable);
    const added = conversations.flatMap((conversation) => {
      const standIn = readable.get(conversation.id);
      if (standIn === undefined || socket.agentConversationsShown.has(conversation.id)) return [];
      socket.agentConversationsShown.set(conversation.id, { standIn, roomId: room.id });
      return [{ type: "conversation.upserted", conversation: conversationSeenIn(room, conversation, standIn) } satisfies ServerMessage];
    });
    return [...gone, ...added];
  };

  /** A room as the person sees it, with the conversation it began as for a person who may read it, while the owner keeps it. */
  const roomSeenByPerson = (room: Room, personId: string): Room => {
    const seen = roomSeenBy(room);
    if (linkReaderRoomIdOf(personId) !== null) return { ...seen, people: [{ personId, role: "guest" }] };
    const startedFrom = store.startedFromReadBy(room.id, personId);
    const stillKept = startedFrom !== null && store.findConversation(startedFrom.conversationId) !== undefined;
    return { ...seen, ...(stillKept && { startedFrom: { title: startedFrom.title, inRoom: startedFrom.inRoom } }) };
  };

  const agentConversationsOf = (room: Room) =>
    [...room.agents.map(({ conversationId }) => conversationId), room.shares?.conversationId ?? null].flatMap((conversationId) => {
      const conversation = conversationId === null ? undefined : store.findConversation(conversationId);
      return conversation ? [conversation] : [];
    });
  const isAgentOfTheirRooms = (profileId: string, socket: SocketData) =>
    roomsOfPerson(socket.personId).some(({ agents }) => agents.some((agent) => agent.profileId === profileId));
  const peopleSeen = (personId: string) =>
    linkReaderRoomIdOf(personId) !== null ? store.listPeople().filter(({ id }) => id === store.ownerId()) : peopleSeenBy(store, personId);

  /** The room as it is now for a person in it, with its agents, which they may not have been told of; for a person just taken out of it, that it is gone. */
  const roomNewsFor = (room: Room, socket: SocketData): ServerMessage[] => {
    const conversations = watchedConversationsNews(room, socket, agentConversationsOf(room));
    if (isMemberOf(room, socket.personId)) {
      socket.roomsShown.add(room.id);
      if (!isNonGuestIn(socket, room.id)) socket.roomTabSubscriptions.delete(room.id);
      const agents = agentsOf([room]).map((profile): ServerMessage => ({ type: "profile.upserted", profile: agentSeen(profile) }));
      const rooms = roomsOfPerson(socket.personId);
      const views = canvasViewsFor(rooms, canvasViewsOf());
      const installedApps = installedAppsFor(rooms, apps.installed());
      const roomTabs = roomTabsFor(rooms, socket, roomTabsOf());
      const viewsMessage: ServerMessage[] =
        installedApps.length > 0 || Object.keys(views).length > 0 || Object.keys(roomTabs).length > 0
          ? [{ type: "plugins.views", installedApps, canvasViews: views, ...(Object.keys(roomTabs).length > 0 && { roomTabs }) }]
          : [];
      return [...agents, ...conversations, ...viewsMessage, { type: "room.upserted", room: roomSeenByPerson(room, socket.personId) }];
    }
    socket.roomSubscriptions.delete(room.id);
    socket.roomTabSubscriptions.delete(room.id);
    return [...conversations, ...shownIf(socket.roomsShown.delete(room.id), { type: "room.deleted", roomId: room.id })];
  };

  const canvasItemFor = (item: CanvasItem, socket: SocketData): ServerMessage[] => {
    if (!shownOnRoomCanvas(item)) return [];
    const read = shareRead(item.conversationId, socket);
    if (read) {
      const seen = sharedCanvasItemSeen(item, read.scrubbing());
      return seen ? [{ type: "canvas.upserted", item: { ...canvasItemWithAssetsAt(seen, ownersCanvasOrigins, socket.canvasAssetsOrigin), conversationId: read.standIn } }] : [];
    }
    const conversation = store.findConversation(item.conversationId);
    if (conversation) {
      const roomId = conversation.roomId;
      if (typeof roomId !== "string" || conversation.profileId == null || !isIn(socket, roomId)) return [];
      return [{ type: "canvas.upserted", item: canvasItemWithAssetsAt(canvasItemSeen(item, roomId, conversation.profileId), ownersCanvasOrigins, socket.canvasAssetsOrigin) }];
    }
    const brought = store.findRoomBroughtCanvasItem(item.id);
    if (!brought || !isIn(socket, brought.roomId)) return [];
    return [{ type: "canvas.upserted", item: canvasItemWithAssetsAt(item, ownersCanvasOrigins, socket.canvasAssetsOrigin) }];
  };

  const timelineCanvasSeen = (roomId: string, items: CanvasItem[], readersCanvasOrigin: string) => {
    const agents = store.findRoom(roomId)?.agents ?? [];
    return items.flatMap((item) => {
      const activeProfileId = agents.find(({ conversationId }) => conversationId === item.conversationId)?.profileId;
      const saved = activeProfileId === undefined ? store.findConversation(item.conversationId) : undefined;
      const profileId = activeProfileId ?? (saved?.roomId === roomId && saved.profileId !== null ? saved.profileId : undefined);
      if (profileId !== undefined) return [canvasItemWithAssetsAt(canvasItemSeen(item, roomId, profileId), ownersCanvasOrigins, readersCanvasOrigin)];
      return item.conversationId.startsWith(`${roomId}/`) ? [canvasItemWithAssetsAt(item, ownersCanvasOrigins, readersCanvasOrigin)] : [];
    });
  };

  /** Of who is in their room now, only the people they see, each writing in the room or in one of its threads. */
  const presenceSeen = (roomId: string, { here, writing }: RoomPresence, socket: SocketData): RoomPresence => {
    const seen = new Set(peopleSeen(socket.personId).map(({ id }) => id));
    const inTheRoom = (threadId: string | null) => threadId === null || store.findRoomThread(threadId)?.roomId === roomId;
    return { here: here.filter((personId) => seen.has(personId)), writing: writing.filter(({ personId, threadId }) => seen.has(personId) && inTheRoom(threadId)) };
  };

  const snapshotFor = ({ hostRunId, rooms: snapshotRooms, roomApprovals, roomTasksWaiting, roomWorkspaceWaiting, conversations, installedApps, openApps, canvasViews, roomTabs, gifSearch }: Snapshot, socket: SocketData): Snapshot => {
    const snapshotRoomsById = new Map(snapshotRooms.map((room) => [room.id, room]));
    const rooms = roomsOfPerson(socket.personId).map((room) => snapshotRoomsById.get(room.id) ?? room);
    rooms.forEach(({ id }) => socket.roomsShown.add(id));
    socket.agentConversationsShown.clear();
    const conversationsNews = rooms.flatMap((room) => watchedConversationsNews(room, socket, conversations));
    const visibleOpenApps = openAppsFor(rooms, openApps);
    socket.sawOpenApps = visibleOpenApps.length > 0;
    return {
      type: "snapshot",
      workspaces: [],
      workspaceGroups: [],
      conversations: conversationsNews.flatMap((message) => (message.type === "conversation.upserted" ? [message.conversation] : [])),
      rooms: rooms.map((room) => roomSeenByPerson(room, socket.personId)),
      roomApprovals: roomApprovals.filter(waitsFor(socket)).map((approval) => approvalSeen(approval, scrubbingFor(approval.conversationId)())),
      roomTasksWaiting: roomTasksWaiting.filter(waitsFor(socket)),
      roomWorkspaceWaiting: roomWorkspaceWaiting.filter(waitsFor(socket)),
      sandboxSetups: [],
      heldChanges: [],
      networkQuestions: [],
      sandboxesHoldingTooMany: [],
      sandboxFolders: [],
      sandboxImageFiles: [],
      roomInvites: [],
      roomJoiners: [],
      broughtAgents: [],
      broughtTasks: [],
      profiles: agentsOf(rooms).map(agentSeen),
      promptTemplates: [],
      canvasUse: "as-needed",
      claudeProgram: { configured: "", found: null, version: null, installFolders: "", installCommand: "" },
      scriptProgram: "",
      sandboxEngines: NO_SANDBOX_ENGINES,
      sandboxBaseImage: null,
      editor: { setting: { editor: "first-found" }, found: [], opensIn: null },
      terminalShells: { setting: null, defaultLabel: "", found: [] },
      pushRelay: { address: null, tokenSet: false, grantRelay: null, miradorRelay: null },
      gifSearch: { ...DEFAULT_GIF_SEARCH_SETTING, ready: gifSearch.ready },
      avatar: null,
      people: peopleSeen(socket.personId),
      ownerId: store.ownerId(),
      you: socket.personId,
      installedAgents: [],
      canvasAssetsOrigin: socket.canvasAssetsOrigin,
      agentsCanvasAssetsOrigin: "",
      machines: [],
      machineStatuses: [],
      hiddenMachines: [],
      hostId: "",
      homeDir: "",
      hostRunId,
      hostCodeChanged: false,
      revokedPlugins: [],
      desktopAppOutdated: false,
      version: "",
      answersPings: true,
      newerVersion: null,
      installedApps: installedAppsFor(rooms, installedApps, visibleOpenApps),
      openApps: visibleOpenApps,
      canvasViews: canvasViewsFor(rooms, canvasViews),
      roomTabs: roomTabsFor(rooms, socket, roomTabs ?? roomTabsOf()),
      conversationPlugins: [],
      pluginLooks: {},
      olderAfter: DEFAULT_OLDER_AFTER,
      shareLasting: DEFAULT_SHARE_LASTING,
      conversationsShown: DEFAULT_CONVERSATIONS_SHOWN,
      sideChatAccess: DEFAULT_SIDE_CHAT_ACCESS,
    };
  };

  const views: { [K in ServerMessage["type"]]: View<K> | typeof HIDDEN } = {
    "snapshot": (message, socket) => [snapshotFor(message, socket)],
    "apps.open": ({ openApps }, socket) => {
      const visible = openAppsFor(roomsOfPerson(socket.personId), openApps);
      if (visible.length === 0 && !socket.sawOpenApps) return [];
      socket.sawOpenApps = visible.length > 0;
      return [{ type: "apps.open", openApps: visible }];
    },
    "app.state": ({ state }, socket) =>
      apps
        .roomsHoldingDocument(state.documentId)
        .filter((roomId) => isIn(socket, roomId))
        .map((roomId): ServerMessage => ({ type: "app.state", state: { ...withoutRecentFiles(state), workspaceId: roomId } })),
    "app.storage": (message, socket) => shownIf(isIn(socket, message.workspaceId), message),
    "profile.upserted": ({ profile }, socket) => shownIf(isAgentOfTheirRooms(profile.id, socket), { type: "profile.upserted", profile: agentSeen(profile) }),
    "profile.deleted": HIDDEN,
    "profile.saved": HIDDEN,
    "profile.choices.got": HIDDEN,
    "profile.tested": HIDDEN,
    "plugin.profile-checked": HIDDEN,
    "plugin.settings-described": HIDDEN,
    "prompt-template.upserted": HIDDEN,
    "prompt-template.deleted": HIDDEN,
    "settings.canvas-use": HIDDEN,
    "settings.keep-awake": HIDDEN,
    "settings.plugin-update-mode": HIDDEN,
    "settings.agents-without-update-notices": HIDDEN,
    "plugins.updated-at-start": HIDDEN,
    "settings.reminder-morning": HIDDEN,
    "settings.conversation-order": HIDDEN,
    "settings.keep-deleted-canvas": HIDDEN,
    "settings.older-after": HIDDEN,
    "settings.share-lasting": HIDDEN,
    "conversation.shared": HIDDEN,
    "settings.conversations-shown": HIDDEN,
    "settings.side-chat-access": HIDDEN,
    "settings.exported": HIDDEN,
    "settings.export-saved": HIDDEN,
    "settings.import-planned": HIDDEN,
    "settings.imported": HIDDEN,
    "settings.claude-program": HIDDEN,
    "settings.script-program": HIDDEN,
    "settings.sandbox-engines": HIDDEN,
    "settings.sandbox-base-image": HIDDEN,
    "settings.editor": HIDDEN,
    "settings.terminal-shells": HIDDEN,
    "settings.machine-name": HIDDEN,
    "settings.push-relay": HIDDEN,
    "settings.gif-search": ({ gifSearch }) => [{ type: "settings.gif-search", gifSearch: { ...DEFAULT_GIF_SEARCH_SETTING, ready: gifSearch.ready } }],
    "settings.avatar": HIDDEN,
    "people.listed": (_, socket) => [{ type: "people.listed", people: peopleSeen(socket.personId) }],
    "voice.settings": HIDDEN,
    "voice.engine": HIDDEN,
    "workspace.upserted": HIDDEN,
    "workspace.created": HIDDEN,
    "workspace.deleted": HIDDEN,
    "workspace.icon": HIDDEN,
    "workspace-group.upserted": HIDDEN,
    "workspace-group.deleted": HIDDEN,
    "conversation.upserted": ({ conversation }, socket) => {
      const read = shareRead(conversation.id, socket);
      const shown = read ? { standIn: read.standIn, roomId: read.roomId } : watched(conversation.id, socket);
      if (shown === null) return [];
      socket.agentConversationsShown.set(conversation.id, shown);
      return [
        {
          type: "conversation.upserted",
          conversation: read
            ? sharedConversationSeen(conversation, read.standIn, read.roomId, read.share, read.scrubbing())
            : roomConversationSeen(conversation, shown.standIn, scrubbingOf(conversation)()),
        },
      ];
    },
    "conversation.deleted": ({ conversationId }, socket) => {
      const shown = socket.agentConversationsShown.get(conversationId);
      if (!shown) return [];
      socket.agentConversationsShown.delete(conversationId);
      return [{ type: "conversation.deleted", conversationId: shown.standIn }];
    },
    "room.created": HIDDEN,
    "room.upserted": ({ room }, socket) => roomNewsFor(room, socket),
    "room.deleted": (message, socket) => {
      const conversationsGone = conversationsLetGo(socket, message.roomId);
      socket.roomSubscriptions.delete(message.roomId);
      socket.roomTabSubscriptions.delete(message.roomId);
      return [...conversationsGone, ...shownIf(socket.roomsShown.delete(message.roomId), message)];
    },
    "room.invited": HIDDEN,
    "room-invites.listed": HIDDEN,
    "room-joiners.listed": HIDDEN,
    "rooms.waiting-to-join": (message, socket) => shownIf(message.personId === socket.personId, message),
    "room.timeline": (message, socket) => {
      if (!isIn(socket, message.roomId)) return [];
      const canvas = timelineCanvasSeen(message.roomId, message.canvas, socket.canvasAssetsOrigin);
      const itemPlugins = canvas.flatMap((item) => (item.kind === "plugin" ? [item.plugin] : []));
      const views = itemPlugins.length > 0 ? canvasViewsFor(roomsOfPerson(socket.personId), canvasViewsOf(), itemPlugins) : {};
      const viewsMessage: ServerMessage[] = Object.keys(views).length > 0 ? [{ type: "plugins.views", installedApps: [], canvasViews: views }] : [];
      const readsWork = readsAgentsWorkIn(socket, message.roomId);
      return [...viewsMessage, { ...message, canvas, workspaceCalls: readsWork ? message.workspaceCalls : [], broughtSteps: readsWork ? message.broughtSteps : [] }];
    },
    "room.message": (message, socket) => shownIf(isIn(socket, message.message.roomId), message),
    "room.reaction.changed": (message, socket) => shownIf(isIn(socket, message.roomId), message),
    "room.emojis.updated": (message, socket) => shownIf(isIn(socket, message.roomId), message),
    "room.votes": (message, socket) => shownIf(isIn(socket, message.roomId), message),
    "rooms.reading": ({ personId, readings }, socket) =>
      shownIf(personId === socket.personId, { type: "rooms.reading", personId, readings: readings.filter(({ roomId }) => isIn(socket, roomId)) }),
    "room.alert": (message, socket) => shownIf(message.personId === socket.personId && isIn(socket, message.roomId), message),
    /** Everyone in the room hears of it, so that a person no longer an approver drops what waited for them. */
    "room.approvals": ({ roomId, approvals, tasks, workspace }, socket) =>
      shownIf(isIn(socket, roomId), {
        type: "room.approvals",
        roomId,
        approvals: approvals.filter(waitsFor(socket)).map((approval) => approvalSeen(approval, scrubbingFor(approval.conversationId)())),
        tasks: tasks.filter(waitsFor(socket)),
        workspace: workspace.filter(waitsFor(socket)),
      }),
    "room.workspace-call-shown": (message, socket) => shownIf(readsAgentsWorkIn(socket, message.call.roomId), message),
    "room.brought-step-shown": (message, socket) => shownIf(readsAgentsWorkIn(socket, message.step.roomId), message),
    "room.brought-activity-shown": (message, socket) => shownIf(isIn(socket, message.roomId), message),
    "room.workspace-answered": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "room.plugin-tools": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "room.plugin-answered": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "room.sandbox-checked": HIDDEN,
    "workspace.sandbox-checked": HIDDEN,
    "sandbox.setup": HIDDEN,
    "sandbox.held-changes": HIDDEN,
    "sandbox.held-change-text": HIDDEN,
    "sandbox.kept": HIDDEN,
    "sandbox.caches": HIDDEN,
    "sandbox.network-listed": HIDDEN,
    "sandbox.turn-network": HIDDEN,
    "sandbox.network-written": HIDDEN,
    "sandbox.network-questions": HIDDEN,
    "sandbox.folder-added": HIDDEN,
    "sandbox.folder-access-set": HIDDEN,
    "sandbox.folders": HIDDEN,
    "sandbox.image-file": HIDDEN,
    "room.presence": ({ roomId, here, writing }, socket) => shownIf(isIn(socket, roomId), { type: "room.presence", roomId, ...presenceSeen(roomId, { here, writing }, socket) }),
    "room.usage.got": HIDDEN,
    "room.agent-brought": (message, socket) => shownIf(message.personId === socket.personId, message),
    "room.brought-task": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "room.brought-ask-answered": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "room.brought-stop": (message, socket) => shownIf(message.personId === socket.personId && socket.carriesAgents, message),
    "brought-agents.listed": HIDDEN,
    "machine.agent-brought": HIDDEN,
    "rooms.people-here": HIDDEN,
    "conversation.history": (message, socket) => {
      const read = shareRead(message.conversationId, socket);
      if (read) {
        const events = streamFor(message.conversationId, socket, read).history(message.events);
        const canvas = message.canvas.flatMap((item) => {
          const seen = sharedCanvasItemSeen(item, read.scrubbing());
          return seen ? [{ ...canvasItemWithAssetsAt(seen, ownersCanvasOrigins, socket.canvasAssetsOrigin), conversationId: read.standIn }] : [];
        });
        return [{ ...message, conversationId: read.standIn, events, canvas }];
      }
      const standIn = watchedStandIn(message.conversationId, socket);
      if (standIn === null) return [];
      const events = roomStreamFor(message.conversationId, socket, scrubbingFor(message.conversationId)).history(message.events);
      const canvas = message.canvas.filter(shownOnRoomCanvas).map((item) => ({ ...canvasItemWithAssetsAt(item, ownersCanvasOrigins, socket.canvasAssetsOrigin), conversationId: standIn }));
      return [{ ...message, conversationId: standIn, events, canvas }];
    },
    "conversation.earlier": (message, socket) => {
      const read = shareRead(message.conversationId, socket);
      if (read) {
        const events = sharedEventsSeen(message.events, read.share.visibility, read.scrubbing());
        return [{ ...message, conversationId: read.standIn, events }];
      }
      const standIn = watchedStandIn(message.conversationId, socket);
      return standIn === null ? [] : [{ ...message, conversationId: standIn, events: roomEventsSeen(message.events, scrubbingFor(message.conversationId)()) }];
    },
    "tool-output.got": HIDDEN,
    "conversation.found": HIDDEN,
    /** Only ever the answer to the page that asked, which the host let ask only of a conversation it reads, scrubbed of known secrets and host folders; masked again here as a backstop. */
    "tool-raw-output.got": (message) => [{ ...message, rawOutput: scrubbedRawOutput(message.rawOutput, NOTHING_KNOWN_TO_SCRUB()) }],
    /** Only ever the answer to the page that asked, which the host built, frozen and scrubbed, for a person who read the share. */
    "room.started-from": (message) => [message],
    "room.started-from.earlier": (message) => [message],
    /** Only ever the answer to the page that asked, which the host built from the shared page alone, scrubbed, for a person in the room that shares it. */
    "room.shared-page": (message) => [message],
    "async-task.output.got": HIDDEN,
    "conversation.event": ({ conversationId, event }, socket) => {
      const read = shareRead(conversationId, socket);
      if (read) {
        const kept = socket.sharedStreams.get(conversationId);
        const stream = kept?.visibility === read.share.visibility ? kept : streamFor(conversationId, socket, read, kept);
        return stream.next(event).map((seen): ServerMessage => ({ type: "conversation.event", conversationId: read.standIn, event: seen }));
      }
      const standIn = watchedStandIn(conversationId, socket);
      if (standIn === null) return [];
      const kept = socket.sharedStreams.get(conversationId);
      const stream = kept?.visibility === "room" ? kept : roomStreamFor(conversationId, socket, scrubbingFor(conversationId));
      return stream.next(event).map((seen): ServerMessage => ({ type: "conversation.event", conversationId: standIn, event: seen }));
    },
    "conversation.revert-previewed": HIDDEN,
    "conversation.reverted": HIDDEN,
    "conversation.revert-failed": HIDDEN,
    "conversation.rewind-previewed": HIDDEN,
    "conversation.rewind-done": HIDDEN,
    "conversation.rewound": HIDDEN,
    "conversation.rewind-failed": HIDDEN,
    "canvas.upserted": ({ item }, socket) => canvasItemFor(item, socket),
    "canvas.exported": HIDDEN,
    "canvas.saved-to-project": HIDDEN,
    "canvas.export-failed": HIDDEN,
    "fs.completions": HIDDEN,
    "statusline.rendered": HIDDEN,
    "subagent-usage.got": HIDDEN,
    "sessions.listed": HIDDEN,
    "sessions.searched": HIDDEN,
    "sessions.failed": HIDDEN,
    "slash-commands.listed": HIDDEN,
    "conversation.fork-checked": HIDDEN,
    "conversation.side-chat.started": HIDDEN,
    "conversation.side-chat.failed": HIDDEN,
    "prompt-history.listed": HIDDEN,
    "mentions.suggested": HIDDEN,
    "changes.listed": HIDDEN,
    "changes.diffed": HIDDEN,
    "changes.files-listed": HIDDEN,
    "changes.file-read": HIDDEN,
    "changes.symbol-resolved": HIDDEN,
    "changes.committable-listed": HIDDEN,
    "changes.committed": HIDDEN,
    "changes.landable-listed": HIDDEN,
    "changes.landed": HIDDEN,
    "changes.worktree-removed": HIDDEN,
    "changes.failed": HIDDEN,
    "terminals.listed": HIDDEN,
    "terminal.opened": HIDDEN,
    "sandbox-sign-in.started": HIDDEN,
    "sandbox-sign-in.failed": HIDDEN,
    "sandbox-sign-in.ended": HIDDEN,
    "agents.programs": HIDDEN,
    "agent-update.started": HIDDEN,
    "agent-update.failed": HIDDEN,
    "terminal.replayed": HIDDEN,
    "terminal.output": HIDDEN,
    "terminal.exited": HIDDEN,
    "terminal.busy": HIDDEN,
    "terminal.cleared": HIDDEN,
    "system-notification": HIDDEN,
    "waiting.counted": HIDDEN,
    "running-turns.counted": HIDDEN,
    "host.code-changed": HIDDEN,
    "plugins.revoked-running": HIDDEN,
    "desktop-app.outdated": HIDDEN,
    "newer-version.found": HIDDEN,
    "newer-version.checked": HIDDEN,
    "newer-version.pulled": HIDDEN,
    "plugin-updates.found": HIDDEN,
    "host.restarting": HIDDEN,
    "error": (message) => [message],
    "pong": (message) => [message],
    "files.ask-to-open": HIDDEN,
    "files.shown": HIDDEN,
    "files.open-in-editor": HIDDEN,
    "conversation.delete-asks": HIDDEN,
    "conversations.delete-asks": HIDDEN,
    "workspace.delete-asks": HIDDEN,
    "devices.listed": HIDDEN,
    "plugins.listed": HIDDEN,
    "plugins.list-failed": HIDDEN,
    "plugins.views": ({ installedApps, canvasViews, roomTabs }, socket) => {
      const rooms = roomsOfPerson(socket.personId);
      const filteredViews = canvasViewsFor(rooms, canvasViews);
      const filteredApps = installedAppsFor(rooms, installedApps);
      const filteredRoomTabs = roomTabsFor(rooms, socket, roomTabs ?? roomTabsOf());
      return filteredApps.length > 0 || Object.keys(filteredViews).length > 0 || Object.keys(filteredRoomTabs).length > 0
        ? [{ type: "plugins.views", installedApps: filteredApps, canvasViews: filteredViews, ...(Object.keys(filteredRoomTabs).length > 0 && { roomTabs: filteredRoomTabs }) }]
        : [];
    },
    "plugins.settings": HIDDEN,
    "plugins.workspace-defaults": HIDDEN,
    "plugins.changed": HIDDEN,
    "plugins.offered": HIDDEN,
    /** Only ever the answer to the page that asked, which person admission let act only on a plugin item of their room. */
    "canvas.item-acted": (message) => [message],
    "app.file-opened": HIDDEN,
    "canvas.command-ran": HIDDEN,
    "plugin-window.state": HIDDEN,
    "plugin-window.acted": HIDDEN,
    "plugin-tab.state": HIDDEN,
    "plugin-tab.acted": HIDDEN,
    "room-tab.state": (message, socket) =>
      shownIf(isNonGuestIn(socket, message.roomId) && store.findRoom(message.roomId)?.plugins.includes(message.plugin) === true, message),
    /** Only ever the answer to the page that asked, which person admission let act only as owner or approver on an enabled plugin. */
    "room-tab.acted": (message) => [message],
    "plugins.commits-found": HIDDEN,
    "devices.invited": HIDDEN,
    "address.found": HIDDEN,
    "machines.changed": HIDDEN,
    "machines.hidden": HIDDEN,
    "machine.status": HIDDEN,
    "machine.join-asked": HIDDEN,
    "machine.join-answered": HIDDEN,
    "machine.added": HIDDEN,
    "machine.opened-in-editor": HIDDEN,
    "join-requests.listed": HIDDEN,
    "join-request.answered": HIDDEN,
    "browser-readers.waiting": HIDDEN,
    "browser-reader.answered": HIDDEN,
    "share.browser-link": HIDDEN,
    "settings.saved": (message) => [message],
    "search.results": HIDDEN,
  };

  return (message, socket) => {
    const view = views[message.type] as View<ServerMessage["type"]> | typeof HIDDEN;
    return view === HIDDEN ? [] : view(message, socket);
  };
}
