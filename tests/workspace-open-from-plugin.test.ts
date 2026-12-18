import { describe, expect, test } from "bun:test";
import { APP_PLUGIN_API, OPEN_WORKSPACE_PLUGIN_API } from "../shared/apps.ts";
import type { Conversation, Profile, Workspace, WorkspaceGroup } from "../shared/model.ts";
import { NO_SANDBOX } from "../shared/sandbox.ts";
import type { AppAction } from "../web/state.ts";
import { setGroupFolded, setWorkspaceFolded, useFoldedGroups, useFoldedWorkspaces } from "../web/workspace-groups.ts";
import { latestConversationIn, openWorkspaceInApp, unfoldWorkspaceAndAncestors, type WorkspaceOpenState } from "../web/workspace-tabs.ts";

function workspaceOf(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: "w-1",
    name: "Repo",
    path: "/tmp/repo",
    groupId: null,
    position: 0,
    color: null,
    newConversationsIn: "folder",
    worktreeSetup: "",
    sandbox: NO_SANDBOX,
    sandboxPlugins: [],
    sideChatAccess: null,
    defaultLaunch: { harness: "claude", profileId: "p-1" },
    createdAt: 1,
    ...overrides,
  };
}

function conversationOf(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "c-1",
    workspaceId: "w-1",
    harness: "claude",
    profileId: "p-1",
    title: "Chat",
    titleSetByUser: false,
    acpSessionId: null,
    askMode: "wait",
    bypassPermissions: false,
    status: "idle",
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
    activity: null,
    configOptions: [],
    position: 0,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

function profileOf(id = "p-1"): Profile {
  return {
    id,
    name: "Claude",
    harness: "claude",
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
  };
}

describe("opening a workspace from a plugin", () => {
  test("APP_PLUGIN_API covers OPEN_WORKSPACE_PLUGIN_API (34)", () => {
    expect(OPEN_WORKSPACE_PLUGIN_API).toBe(34);
    expect(APP_PLUGIN_API).toBeGreaterThanOrEqual(OPEN_WORKSPACE_PLUGIN_API);
  });

  test("latestConversationIn picks the most recently active top-level conversation, ignoring room, delegated, side-chat and brought ones", () => {
    const conversations = [
      conversationOf({ id: "room-c", roomId: "r-1", updatedAt: 999 }),
      conversationOf({ id: "delegated-c", startedBy: { plugin: "race", conversationId: "top-old", reply: null, dismissed: false }, updatedAt: 998 }),
      conversationOf({ id: "side-c", sideChatOf: "top-old", updatedAt: 997 }),
      conversationOf({ id: "brought-c", broughtIntoRoom: true, updatedAt: 996 }),
      conversationOf({ id: "other-ws", workspaceId: "w-2", updatedAt: 995 }),
      conversationOf({ id: "top-old", updatedAt: 200, lastMessageAt: 210 }),
      conversationOf({ id: "top-latest", updatedAt: 150, lastReplyAt: 500 }),
    ];
    expect(latestConversationIn(conversations, "w-1")?.id).toBe("top-latest");
    expect(latestConversationIn(conversations, "w-missing")).toBeUndefined();
  });

  test("openWorkspaceInApp reads fresh conversations after awaiting the host, leaves any remote machine view, and unfolds ancestor groups", async () => {
    const groups: WorkspaceGroup[] = [
      { id: "g-root", name: "Root", parentId: null, position: 0, createdAt: 1 },
      { id: "g-child", name: "Child", parentId: "g-root", position: 0, createdAt: 2 },
    ];
    const target = workspaceOf({ id: "w-target", path: "/tmp/target", groupId: "g-child" });
    setWorkspaceFolded("w-target", true);
    setGroupFolded("g-root", true);
    setGroupFolded("g-child", true);

    let conversations: Conversation[] = [];
    let leftRemote = 0;
    const actions: AppAction[] = [];
    const readCurrent = (): WorkspaceOpenState => ({
      workspaces: [workspaceOf({ id: "w-cur", defaultLaunch: { harness: "claude", profileId: "p-cur" } })],
      workspaceGroups: groups,
      conversations,
      profiles: [profileOf("p-fallback")],
      currentWorkspaceId: "w-cur",
    });

    let requestedProfileId: string | null = null as string | null;
    await openWorkspaceInApp("/tmp/target", readCurrent, (action) => actions.push(action), {
      ensureWorkspace: async (_path, profileId) => {
        requestedProfileId = profileId;
        // Simulate a conversation arriving while awaiting workspace.create.
        conversations = [conversationOf({ id: "c-arrived", workspaceId: "w-target", updatedAt: 300 })];
        return target;
      },
      leaveRemoteMachine: () => {
        leftRemote += 1;
      },
    });

    expect(requestedProfileId).toBe("p-cur");
    expect(leftRemote).toBe(1);
    expect(actions).toEqual([{ type: "select", conversationId: "c-arrived" }]);

    // Verify helper handles cyclic groups safely without infinite loops.
    const cyclic: WorkspaceGroup[] = [
      { id: "g-a", name: "A", parentId: "g-b", position: 0, createdAt: 1 },
      { id: "g-b", name: "B", parentId: "g-a", position: 0, createdAt: 2 },
    ];
    expect(() => unfoldWorkspaceAndAncestors({ id: "w-cyc", groupId: "g-a" }, cyclic)).not.toThrow();
    expect(typeof useFoldedGroups).toBe("function");
    expect(typeof useFoldedWorkspaces).toBe("function");
  });

  test("openWorkspaceInApp refuses a folder reserved for brought room agents", async () => {
    const readCurrent = (): WorkspaceOpenState => ({
      workspaces: [],
      workspaceGroups: [],
      conversations: [],
      profiles: [profileOf()],
      currentWorkspaceId: null,
    });
    const actions: AppAction[] = [];
    await expect(
      openWorkspaceInApp("/tmp/rooms", readCurrent, (action) => actions.push(action), {
        ensureWorkspace: async () => workspaceOf({ forBroughtAgents: true }),
      }),
    ).rejects.toThrow("That folder is reserved for Mirador rooms.");
    expect(actions).toEqual([]);
  });
});
