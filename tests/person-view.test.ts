import { describe, expect, test } from "bun:test";
import { activityScrubbed, conversationStandIn, eventSeen, personView } from "../host/person-view.ts";
import { socketData } from "../host/hub.ts";
import { type Scrubbing } from "../host/shared-view.ts";
import { Store } from "../host/store.ts";
import { englishProblem, type HostProblem } from "../shared/host-problems.ts";
import { rawOutputOnHost } from "../shared/low-data.ts";
import type { Conversation, ConversationEvent, StoredEvent } from "../shared/model.ts";
import { DEFAULT_PERMISSION_PRESET } from "../shared/room-permissions.ts";
import { ALL_OF_CLAUDE_SETUP } from "../shared/room-agent-setup.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import { COALESCED_KEY } from "../shared/timeline.ts";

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

describe("what an agent does now, for a person who reads its work", () => {
  const scrubbing: Scrubbing = { secrets: ["hunter2-owners-proxy-pass"], places: [{ path: "/Users/owner/prj/shop", shownAs: "" }] };

  test("has the commands it runs scrubbed as its title is, which a stop would end", () => {
    const activity = { kind: "tool" as const, title: "cd /Users/owner/prj/shop && make", commands: ["cd /Users/owner/prj/shop && make", "curl -u me:hunter2-owners-proxy-pass example.com"] };
    const seen = activityScrubbed(activity, scrubbing);
    expect(JSON.stringify(seen)).not.toContain("/Users/owner");
    expect(JSON.stringify(seen)).not.toContain("hunter2-owners-proxy-pass");
    expect(seen.commands).toHaveLength(2);
    expect(seen.commands?.[0]).toContain("make");
  });

  test("names no commands when it runs none", () => {
    expect(activityScrubbed({ kind: "working", title: "", toolCalls: 3 }, scrubbing)).toEqual({ kind: "working", title: "", toolCalls: 3 });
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
      planUsageAlerts: [],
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
    expect(seenByCollab).toMatchObject({ type: "conversation.upserted", conversation: { activity: { kind: "tool", title: "Shell command", toolCalls: 3 }, jobWaits: [], planUsageAlerts: [], asyncTasks: [] } });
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

  test("scrubs secrets, host folders and non-layout _meta from tool calls, permissions, approvals, streams and raw output", () => {
    const HOME = "/Users/owner";
    const WORKSPACE = "/Users/owner/prj/shop";
    const PROFILE_SECRET = "hunter2-owners-proxy-pass";
    const scrubbing: Scrubbing = {
      secrets: [PROFILE_SECRET],
      places: [
        { path: HOME, shownAs: "~" },
        { path: WORKSPACE, shownAs: "" },
      ],
    };

    const toolCall: ConversationEvent = {
      type: "acp",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "toolu_01ABCdefGHIjklMNOpqrSTUvwx",
        title: `curl -H "Authorization: Bearer eyJhbGciOi.abc" ${WORKSPACE}/api`,
        kind: "execute",
        status: "completed",
        rawInput: { command: `cat ${HOME}/.netrc`, code: `PASS=${PROFILE_SECRET}` },
        rawOutput: rawOutputOnHost(0),
        content: [
          { type: "content", content: { type: "text", text: `wrote ${WORKSPACE}/src/app.ts with API_KEY=sk-live-123` } },
          { type: "diff", path: `${WORKSPACE}/src/app.ts`, oldText: `token=${PROFILE_SECRET}`, newText: "mode=safe" },
        ],
        locations: [{ path: `${WORKSPACE}/src/app.ts`, line: 12 }],
        _meta: {
          claudeCode: { toolName: "Bash", toolResponse: { stdout: `secret ${PROFILE_SECRET}` } },
          terminal_output: { data: `Authorization: Bearer eyJhbGciOi.abc in ${WORKSPACE}/run.sh\n` },
          terminal_exit: { exit_code: 0 },
          privateNote: "should-not-pass",
        },
      },
    };

    expect(eventSeen({ seq: 1, at: 1, event: toolCall }, scrubbing)?.event).toEqual({
      type: "acp",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "toolu_01ABCdefGHIjklMNOpqrSTUvwx",
        title: 'curl -H "Authorization: Bearer •••" api',
        kind: "execute",
        status: "completed",
        rawInput: { command: "cat ~/.netrc", code: "PASS=•••" },
        rawOutput: rawOutputOnHost(0),
        content: [
          { type: "content", content: { type: "text", text: "wrote src/app.ts with API_KEY=•••" } },
          { type: "diff", path: "src/app.ts", oldText: "token=•••", newText: "mode=safe" },
        ],
        locations: [{ path: "src/app.ts", line: 12 }],
        _meta: {
          claudeCode: { toolName: "Bash" },
          terminal_output: { data: "Authorization: Bearer ••• in run.sh\n" },
          terminal_exit: { exit_code: 0 },
        },
      },
    });

    const inlineRaw: ConversationEvent = {
      type: "acp",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "t-raw",
        status: "completed",
        rawOutput: { output: `leaked ${PROFILE_SECRET} in ${HOME}/.env`, _meta: { hidden: true } },
      },
    };
    expect(eventSeen({ seq: 2, at: 2, event: inlineRaw }, scrubbing)?.event).toEqual({
      type: "acp",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "t-raw",
        status: "completed",
        rawOutput: { output: "leaked ••• in ~/.env" },
      },
    });

    const perm: ConversationEvent = {
      type: "permission",
      permissionId: "perm-0123456789abcdef01234567",
      toolCall: {
        toolCallId: "toolu_01ABCdefGHIjklMNOpqrSTUvwx",
        title: `Edit ${WORKSPACE}/.env`,
        rawInput: { command: `export API_KEY=sk-live-123` },
        locations: [{ path: `${WORKSPACE}/.env` }],
        _meta: { claudeCode: { toolName: "Edit", toolResponse: { secret: PROFILE_SECRET } } },
      },
      options: [{ optionId: "allow-once-0123456789abcdef", name: `Allow in ${WORKSPACE}`, kind: "allow_once" }],
      edits: [
        {
          path: `${WORKSPACE}/.env`,
          change: "modified",
          added: 1,
          removed: 0,
          hunks: [{ header: "@@ -1 +1 @@", newStart: 1, rows: [{ kind: "added", oldLine: null, newLine: 1, text: `SECRET=${PROFILE_SECRET}` }] }],
          hiddenBecause: null,
          located: true,
          lineCount: 1,
        },
      ],
    };
    expect(eventSeen({ seq: 3, at: 3, event: perm }, scrubbing)?.event).toEqual({
      type: "permission",
      permissionId: "perm-0123456789abcdef01234567",
      toolCall: {
        toolCallId: "toolu_01ABCdefGHIjklMNOpqrSTUvwx",
        title: "Edit .env",
        rawInput: { command: "export API_KEY=•••" },
        locations: [{ path: ".env" }],
        _meta: { claudeCode: { toolName: "Edit" } },
      },
      options: [{ optionId: "allow-once-0123456789abcdef", name: "Allow in .", kind: "allow_once" }],
      edits: [
        {
          path: ".env",
          change: "modified",
          added: 1,
          removed: 0,
          hunks: [{ header: "@@ -1 +1 @@", newStart: 1, rows: [{ kind: "added", oldLine: null, newLine: 1, text: "SECRET=•••" }] }],
          hiddenBecause: null,
          located: true,
          lineCount: 1,
        },
      ],
    });

    const store = new Store(":memory:");
    store.saveProfile({
      id: "p1",
      name: "Builder",
      harness: "opencode",
      environment: `PROXY_PASS=${PROFILE_SECRET}`,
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
    store.insertWorkspace({ id: "w1", name: "shop", path: WORKSPACE, defaultLaunch: { harness: "opencode", profileId: "p1" }, createdAt: 1 });
    store.insertPerson({ id: "approver", name: "Pat", color: null });
    const room = {
      id: "r1",
      name: "Workshop",
      workspaceId: "w1",
      agents: [{ profileId: "p1", conversationId: "c1", answering: null, model: null, effort: null, variables: {}, wholeHostEnvironment: false }],
      permissions: DEFAULT_PERMISSION_PRESET,
      people: [{ personId: "approver", role: "approver" as const }],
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
      planUsageAlerts: [],
      asyncTasks: [],
      waitingFor: null,
      pendingRequest: null,
      lastWords: null,
      activity: { kind: "tool", title: `curl -H "Authorization: Bearer secret123" ${WORKSPACE}/x`, toolCalls: 1 },
      configOptions: [],
      position: 0,
      roomId: "r1",
      createdAt: 1,
      updatedAt: 2,
    };
    store.insertConversation(conversation);
    store.setRoomAgentConversation("r1", "p1", "c1");
    store.setRoomPersonRole("r1", "approver", "approver");

    const view = personView(store, undefined, undefined, undefined, () => scrubbing);
    const approverSocket = socketData("page", { deviceId: "d1", personId: "approver", isOwner: false });
    const standIn = conversationStandIn("r1", "p1", "c1");

    const [upserted] = view({ type: "conversation.upserted", conversation }, approverSocket);
    expect(upserted).toMatchObject({ type: "conversation.upserted", conversation: { id: standIn, activity: { title: 'curl -H "Authorization: Bearer •••" x' } } });

    const [approvalsMsg] = view(
      {
        type: "room.approvals",
        roomId: "r1",
        approvals: [
          {
            roomId: "r1",
            conversationId: "c1",
            profileId: "p1",
            file: `${WORKSPACE}/.env`,
            outsideWorkspace: false,
            at: 1,
            threadId: null,
            task: null,
            approvers: ["approver"],
            request: {
              kind: "permission",
              permissionId: "perm-1",
              title: `Run in ${WORKSPACE}`,
              toolKind: "execute",
              command: `curl -H "Authorization: Bearer eyJhbGciOi.abc" ${HOME}/a`,
              description: `Uses ${PROFILE_SECRET}`,
              options: [{ optionId: "allow", name: `Allow ${WORKSPACE}`, kind: "allow_once" }],
            },
          },
        ],
        tasks: [],
        workspace: [],
      },
      approverSocket,
    );
    expect(approvalsMsg).toMatchObject({
      type: "room.approvals",
      approvals: [
        {
          conversationId: standIn,
          file: ".env",
          request: {
            permissionId: "perm-1",
            title: "Run in .",
            command: 'curl -H "Authorization: Bearer •••" ~/a',
            description: "Uses •••",
            options: [{ optionId: "allow", name: "Allow .", kind: "allow_once" }],
          },
        },
      ],
    });

    const chunk = (seq: number, text: string): StoredEvent => ({ seq, at: seq, event: { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    const hiddenUsage: StoredEvent = { seq: 2, at: 2, event: { type: "acp", update: { sessionUpdate: "usage_update", size: 100, used: 10 } } };
    const midStep: StoredEvent = { seq: 4, at: 4, event: { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "t-mid", title: `Read ${WORKSPACE}/a.ts`, status: "completed" } } };
    const [hist] = view(
      {
        type: "conversation.history",
        conversationId: "c1",
        events: [chunk(1, "pass hunter2-own"), hiddenUsage, chunk(3, "ers-proxy-pass\n"), midStep, chunk(5, "set API_K")],
        canvas: [],
        hasEarlier: false,
      },
      approverSocket,
    );
    expect(hist).toMatchObject({
      type: "conversation.history",
      conversationId: standIn,
      events: [
        { event: { type: "acp", update: { content: { text: "pass •••\n" }, _meta: { [COALESCED_KEY]: { chunks: 2, firstSeq: 1, firstAt: 1 } } } } },
        { event: { type: "acp", update: { sessionUpdate: "tool_call", toolCallId: "t-mid", title: "Read a.ts", status: "completed" } } },
      ],
    });

    const streamed = [
      ...view({ type: "conversation.event", conversationId: "c1", event: chunk(6, "EY=sk-live-123 done\n") }, approverSocket),
      ...view({ type: "conversation.event", conversationId: "c1", event: { seq: 7, at: 7, event: { type: "turn-end", stopReason: "end_turn" } } }, approverSocket),
    ];
    expect(streamed).toEqual([
      { type: "conversation.event", conversationId: standIn, event: chunk(5, "set API_KEY=••• done\n") },
      { type: "conversation.event", conversationId: standIn, event: { seq: 7, at: 7, event: { type: "turn-end", stopReason: "end_turn" } } },
    ]);

    const [rawMsg] = view(
      { type: "tool-raw-output.got", requestId: "r-raw", rawOutput: { stdout: "Authorization: Bearer secret123", _meta: { x: 1 } } },
      approverSocket,
    );
    expect(rawMsg).toEqual({ type: "tool-raw-output.got", requestId: "r-raw", rawOutput: { stdout: "Authorization: Bearer •••" } });
  });
});
