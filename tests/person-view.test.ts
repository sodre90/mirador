import { describe, expect, test } from "bun:test";
import { eventSeen, personView } from "../host/person-view.ts";
import { socketData } from "../host/hub.ts";
import { Store } from "../host/store.ts";
import { englishProblem, type HostProblem } from "../shared/host-problems.ts";
import type { Conversation, ConversationEvent } from "../shared/model.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";

type ConversationError = Extract<ConversationEvent, { type: "error" }>;

const seenByPeople = (event: ConversationEvent) => eventSeen({ seq: 1, at: 0, event })?.event ?? null;

const errorAbout = (problem: HostProblem, more: Partial<ConversationError> = {}): ConversationError => ({ type: "error", message: englishProblem(problem), problem, ...more });

const TURN_NOT_STARTED: ConversationError = { type: "error", message: "The agent could not start its turn. Only the room's owner sees why.", problem: { code: "room-agent-turn-not-started" }, endsTurn: true };

describe("an error of a room agent, for a person who reads its work", () => {
  const ownersProblems: HostProblem[] = [
    { code: "prelaunch-failed", agent: "pi", failure: { kind: "exited", how: "2" }, output: "owners-secret", mixedIn: null },
    { code: "environment-command-failed", profile: "Work", variable: "OWNERS_TOKEN", failure: { kind: "exited", how: "3" }, output: "owners-secret" },
    { code: "environment-command-printed-nothing", profile: "Work", variable: "OWNERS_TOKEN" },
    { code: "profile-environment-invalid", profile: "Work", errors: "Line 2 has no =" },
    { code: "claude-program-missing", program: "/Users/owner/bin/claude" },
  ];

  test.each(ownersProblems)("is only that its turn could not start when $code kept its message from going out", (problem) => {
    expect(seenByPeople(errorAbout(problem, { endsTurn: true }))).toEqual(TURN_NOT_STARTED);
  });

  test("is only that when the host does not describe why, or the owner has to sign in again", () => {
    expect(seenByPeople({ type: "error", message: "spawn /Users/owner/bin/pi EACCES", endsTurn: true })).toEqual(TURN_NOT_STARTED);
    expect(seenByPeople({ type: "error", message: "Authentication required", authRequired: true, endsTurn: true })).toEqual(TURN_NOT_STARTED);
  });

  test("is not seen when it came beside a turn, about the agent's session or its choices", () => {
    const beside: HostProblem[] = [
      { code: "could-not-resume", cause: "Session not found" },
      { code: "could-not-set-option", option: "Model", value: "opus", cause: "Invalid params" },
      { code: "option-change-unanswered", option: "Model", current: "sonnet", value: "opus", seconds: 10 },
    ];
    expect(beside.map((problem) => seenByPeople(errorAbout(problem)))).toEqual([null, null, null]);
  });

  test("is whole, but for what its turn took, when the turn failed at work or on the usage limit", () => {
    const atWork = errorAbout({ code: "agent-gone", agent: "pi", gone: { kind: "exited", how: "1" } }, { continuable: true, endsTurn: true });
    expect(seenByPeople({ ...atWork, toolCalls: 2, costSoFar: { amount: 0.5, currency: "USD" }, model: "opus" })).toEqual({ ...atWork, toolCalls: 2 });
    const onTheLimit: ConversationError = { type: "error", message: "Claude's usage limit is reached.", usageLimit: { resetsAt: 1 }, endsTurn: true };
    expect(seenByPeople(onTheLimit)).toEqual(onTheLimit);
  });
});

describe("a user message in a room agent's thread, for a person who reads its work", () => {
  test("drops stored imageIds and owner-only metadata while keeping the message itself", () => {
    const sent: ConversationEvent = {
      type: "user-message",
      text: "Check this",
      authorId: "p-1",
      imageIds: ["img-1", "img-2"],
      checkpoint: "deadbeef1234",
      attachedCommandIds: ["cmd-1"],
      attachedRevertIds: ["rev-1"],
      broughtTaskId: "bt-1",
      roomMessageId: "m-1",
    };
    expect(seenByPeople(sent)).toEqual({ type: "user-message", text: "Check this", authorId: "p-1", roomMessageId: "m-1" });
  });
});

describe("eventSeen allow-list for room collaborators and approvers", () => {
  test("strips the owner's ! command events and their output", () => {
    const commandEvents: ConversationEvent[] = [
      { type: "user-command", commandId: "c1", command: "printenv", authorId: "owner" },
      { type: "user-command-output", commandId: "c1", stream: "stdout", text: "SECRET_TOKEN=hunter2\n" },
      { type: "user-command-ended", commandId: "c1", exitCode: 0 },
      { type: "user-command-dropped", commandIds: ["c1"] },
    ];
    expect(commandEvents.map(seenByPeople)).toEqual([null, null, null, null]);
  });

  test("strips owner-only host, profile, update, checkpoint and session events", () => {
    const ownerOnly: ConversationEvent[] = [
      { type: "files-kept", turnSeq: 1, checkpoint: "a1b2c3d4e5f6" },
      {
        type: "job-wait-ended",
        wait: { id: "jw-1", job: { kind: "process", pid: 4242 }, sshHost: "admin@prod.internal", message: "done", resume: true, since: 1 },
        end: "ended",
      },
      { type: "update-available", harness: "claude", installed: "1.0.0", latest: "1.1.0", command: "/Users/owner/.local/bin/claude update" },
      {
        type: "profile-changed",
        profileName: "Work",
        agent: "claude",
        from: { profileId: "p-secret", profileName: "Personal Secret Profile", harness: "pi" },
      },
      { type: "revert", revertId: "r-1", toSeq: 1, restored: 2, removed: 0 },
      { type: "login-ended", signedIn: true },
      { type: "sandbox-sign-in-ended", signedIn: true },
      { type: "acp", update: { sessionUpdate: "available_commands_update", availableCommands: [] } },
      { type: "acp", update: { sessionUpdate: "session_info_update", title: "Private title" } },
      { type: "acp", update: { sessionUpdate: "config_option_update", configOptions: [] } },
      { type: "acp", update: { sessionUpdate: "usage_update", size: 100, used: 50 } },
    ];
    expect(ownerOnly.map(seenByPeople)).toEqual(ownerOnly.map(() => null));
  });

  test("strips commandIds from steered-messages-returned while keeping message seqs", () => {
    expect(seenByPeople({ type: "steered-messages-returned", seqs: [3, 4], commandIds: ["c1"] })).toEqual({
      type: "steered-messages-returned",
      seqs: [3, 4],
    });
  });

  test("passes legitimate agent work events through", () => {
    const chunk: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } };
    const thought: ConversationEvent = { type: "acp", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking..." } } };
    const toolCall: ConversationEvent = { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read file", status: "in_progress" } };
    const toolUpdate: ConversationEvent = { type: "acp", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } };
    const plan: ConversationEvent = { type: "acp", update: { sessionUpdate: "plan", entries: [{ content: "Fix bug", priority: "high", status: "in_progress" }] } };
    const perm: ConversationEvent = {
      type: "permission",
      permissionId: "perm-1",
      toolCall: { toolCallId: "t2", title: "Run tests" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    };
    const resolved: ConversationEvent = { type: "permission-resolved", permissionId: "perm-1", optionId: "allow" };
    const turnEnd: ConversationEvent = { type: "turn-end", stopReason: "end_turn", toolCalls: 2, filesEdited: 1, model: "opus", costSoFar: { amount: 1, currency: "USD" } };

    expect(seenByPeople(chunk)).toEqual(chunk);
    expect(seenByPeople(thought)).toEqual(thought);
    expect(seenByPeople(toolCall)).toEqual(toolCall);
    expect(seenByPeople(toolUpdate)).toEqual(toolUpdate);
    expect(seenByPeople(plan)).toEqual(plan);
    expect(seenByPeople(perm)).toEqual(perm);
    expect(seenByPeople(resolved)).toEqual(resolved);
    expect(seenByPeople(turnEnd)).toEqual({ type: "turn-end", stopReason: "end_turn", toolCalls: 2, filesEdited: 1 });
    expect(seenByPeople({ type: "context-cleared" })).toEqual({ type: "context-cleared" });
    expect(seenByPeople({ type: "agent-reloaded" })).toEqual({ type: "agent-reloaded" });
    expect(seenByPeople({ type: "agent-process-ended" })).toEqual({ type: "agent-process-ended" });
    expect(seenByPeople({ type: "usage-limit-wait-stopped" })).toEqual({ type: "usage-limit-wait-stopped" });
  });

  test("passes live agent activity to collaborators and approvers, and hides conversations from members", () => {
    const store = new Store(":memory:");
    store.saveProfile({
      id: "p1",
      name: "Builder",
      harness: "opencode",
      environment: "",
      prelaunch: "",
      model: null,
      mode: null,
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: null,
      pluginsOff: [],
      createdAt: 1,
    });
    store.insertWorkspace({ id: "w1", name: "project", path: "/tmp/project", defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });
    store.insertPerson({ id: "collab", name: "Pat", color: null });
    store.insertPerson({ id: "member", name: "Mia", color: null });
    const room = {
      id: "r1",
      name: "Workshop",
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: "c1", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
      permissions: DEFAULT_PERMISSION_PRESET,
      people: [
        { personId: "collab", role: "collaborator" as const },
        { personId: "member", role: "member" as const },
      ],
      peoplesTasksWait: false,
      claudeSetup: ALL_OF_CLAUDE_SETUP,
      agentsReadGuests: true,
      membersBringAgents: false,
      broughtAgentsFollowPermissions: false,
      sandbox: NO_SANDBOX,
      plugins: [],
      createdAt: 1,
    };
    store.insertRoom(room);
    const conversation: Conversation = {
      id: "c1",
      workspaceId: "w1",
      harness: "opencode",
      profileId: "p1",
      title: "Workshop: Builder",
      titleSetByUser: false,
      acpSessionId: "s1",
      askMode: "wait",
      bypassPermissions: false,
      status: "running",
      statusDetail: null,
      openInTerminal: null,
      contextUsage: null,
      queuedMessages: [],
      usageLimit: null,
      jobWaits: [],
      asyncTasks: [],
      waitingFor: null,
      pendingRequest: null,
      lastWords: null,
      activity: { kind: "tool", title: "Shell command", toolCalls: 3 },
      configOptions: [],
      position: 0,
      roomId: "r1",
      createdAt: 1,
      updatedAt: 2,
    };
    store.insertConversation(conversation);
    store.setRoomAgentConversation("r1", "p1", "c1");
    store.setRoomPersonRole("r1", "collab", "collaborator");
    store.setRoomPersonRole("r1", "member", "member");

    const view = personView(store);
    const collabSocket = socketData("page", { deviceId: "d1", personId: "collab", isOwner: false });
    const memberSocket = socketData("page", { deviceId: "d2", personId: "member", isOwner: false });
    const [seenByCollab] = view({ type: "conversation.upserted", conversation }, collabSocket);
    expect(seenByCollab).toMatchObject({ type: "conversation.upserted", conversation: { activity: { kind: "tool", title: "Shell command", toolCalls: 3 }, jobWaits: [], asyncTasks: [] } });
    expect(view({ type: "conversation.upserted", conversation }, memberSocket)).toEqual([]);

    // Runtime background job summary on RoomAgent reaches members too without leaking host jobWaits or asyncTasks.
    const roomWithBackground = {
      ...room,
      agents: [{ ...room.agents[0]!, background: { messageId: "m1", count: 2, since: 1234 } }],
    };
    const seenRoomUpdate = view({ type: "room.upserted", room: roomWithBackground }, memberSocket).find((message) => message.type === "room.upserted");
    expect(seenRoomUpdate).toMatchObject({
      type: "room.upserted",
      room: { agents: [{ profileId: "p1", background: { messageId: "m1", count: 2, since: 1234 } }] },
    });
  });
});
