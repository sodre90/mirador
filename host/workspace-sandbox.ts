import { HostProblemError } from "../shared/host-problems.ts";
import { worksForARoom, type Conversation, type Profile } from "../shared/model.ts";
import { NO_ENVIRONMENT_CHOICES } from "../shared/room-agent-setup.ts";
import {
  isHeldChangeAnswer,
  keepingSetByItselfOf,
  narrowsSandbox,
  sameSandbox,
  sandboxPluginsIn,
  sandboxSettingIn,
  workspaceSandbox,
  type HeldChangeAnswer,
  type SandboxNetwork,
  type SetByItself,
  type SandboxSetting,
  type WorkspaceSandboxCheck,
} from "../shared/sandbox.ts";
import { alsoReachesIn } from "../shared/sandbox-places.ts";
import type { Hub } from "./hub.ts";
import { assertSandboxCanRun, NO_SANDBOX_CONTROL, profileSandboxBlocker, type SandboxControl } from "./sandbox/sandbox-control.ts";
import { sandboxLeft, sandboxLeftWritableFolders } from "./sandbox/hooks-off.ts";
import { belongsToSandbox, workspaceSandboxActive } from "./sandbox/sandboxes.ts";
import type { Store } from "./store.ts";

/** Why an agent of this profile can't run in a workspace's sandbox, where it gets none of a room's choices of its environment; null where it can. */
const workspaceProfileBlocker = (profile: Profile, store: Pick<Store, "sandboxSignInOf">) => profileSandboxBlocker(profile, NO_ENVIRONMENT_CHOICES, store.sandboxSignInOf(profile.id));

/** What a workspace's sandbox setting needs of its conversations. */
export interface WorkspaceConversations {
  /** They leave the processes they ran on, and start afresh as they next go on; a change that leaves them with less stops their turns. */
  startAfreshUnderNewSetup(conversationIds: string[], change: { stopsTurn: boolean }): void;
  /** Tells the pages what the conversations are now. */
  republishAll(conversationIds: string[]): void;
}

/**
 * The conversations' terminal tabs that run their agent on this computer, its sign-in and Claude Code's own panels, and
 * their shells in the sandbox.
 */
export interface AgentTerminals {
  closeAgentPrograms(conversationId: string): void;
  conversationsLeftSandbox(conversationIds: string[]): void;
}

/**
 * Whether a workspace's own conversations, outside its rooms, run their agents in a sandbox of the workspace's, one VM
 * they share, which sees the workspace's folder and nothing of a room's or another workspace's; each conversation may
 * run on this computer instead.
 */
export class WorkspaceSandboxes {
  private sandboxes: SandboxControl = NO_SANDBOX_CONTROL;
  private pluginsChangedListener: (workspaceId: string, removed: string[]) => void = () => {};
  /** Each workspace's last sandbox change in flight, so saves go one after another and new conversations wait for them. */
  private readonly settingsSaved = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: Store,
    private readonly hub: Hub,
    private readonly conversations: WorkspaceConversations,
    private readonly terminals: AgentTerminals,
  ) {}

  keepsSandboxesWith(sandboxes: SandboxControl) {
    this.sandboxes = sandboxes;
  }

  hearPluginsChangedWith(listener: (workspaceId: string, removed: string[]) => void) {
    this.pluginsChangedListener = listener;
  }

  /** Resolves once every sandbox change already asked for on `workspaceId` has settled. */
  whenSaved(workspaceId: string): Promise<void> {
    return (this.settingsSaved.get(workspaceId) ?? Promise.resolve()).then(() => undefined);
  }

  private serialize<T>(workspaceId: string, run: () => Promise<T> | T): Promise<T> {
    const previous = this.settingsSaved.get(workspaceId) ?? Promise.resolve();
    let settled!: Promise<unknown>;
    const saved = previous.then(async () => {
      try {
        return await run();
      } finally {
        if (this.settingsSaved.get(workspaceId) === settled) this.settingsSaved.delete(workspaceId);
      }
    });
    settled = saved.catch(() => {});
    this.settingsSaved.set(workspaceId, settled);
    return saved;
  }

  private afterSaved(workspaceId: string, run: () => void): Promise<void> | void {
    if (this.settingsSaved.has(workspaceId)) return this.serialize(workspaceId, run);
    run();
  }

  /**
   * Whether the workspace's new conversations start in its sandbox, and how the sandbox works. Turned on, existing
   * conversations stay on this computer unless `bringConversationsIn` brings them in (worktrees always stay out); those
   * brought in start afresh and close their host sign-in and panel tabs. Turned off, sandboxed conversations stay in the
   * sandbox unless `takeConversationsOut` moves them out; the sandbox VM leaves only once the workspace switch is off
   * and no conversation remains in it; those moved out close their shells in it. A sandbox is turned on only where nothing stands in its way, and one that shares
   * this computer's kernel only where the owner allowed that.
   */
  setSandbox(workspaceId: string, given: unknown, bringConversationsIn: boolean, takeConversationsOut = false): Promise<void> {
    return this.serialize(workspaceId, () => this.saveSandbox(workspaceId, given, bringConversationsIn, takeConversationsOut));
  }

  private async saveSandbox(workspaceId: string, given: unknown, bringConversationsIn: boolean, takeConversationsOut: boolean) {
    const workspace = this.existingWorkspace(workspaceId);
    const beforeInSandbox = this.conversationsInSandboxOf(workspaceId);
    const raw = keepingSetByItselfOf(workspace.sandbox, sandboxSettingIn(given, { keepsSharedKernelWhenOff: true }));
    const turnsOn = raw.on && !workspace.sandbox.on;
    const turnsOff = workspace.sandbox.on && !raw.on;
    const takingOut = !raw.on && takeConversationsOut && beforeInSandbox.length > 0;
    const staysActive = raw.on || (!takingOut && beforeInSandbox.length > 0);
    const sandbox: SandboxSetting = {
      ...raw,
      allowsSharedKernel: !staysActive ? false : turnsOff ? workspace.sandbox.allowsSharedKernel : raw.allowsSharedKernel,
    };
    if (sameSandbox(sandbox, workspace.sandbox) && !takingOut) return;
    if (turnsOn) assertSandboxCanRun(await this.sandboxCheck(workspaceId), sandbox);
    const settingsChanged = !sameSandbox({ ...sandbox, on: workspace.sandbox.on }, workspace.sandbox);

    if (turnsOn) {
      const newlyBroughtIn = bringConversationsIn ? this.bringConversationsIn(workspaceId) : [];
      const changing = settingsChanged ? this.conversationsInSandboxOf(workspaceId) : newlyBroughtIn;
      this.storeSandbox(workspaceId, sandbox);
      if (changing.length > 0) this.conversations.startAfreshUnderNewSetup(changing, { stopsTurn: narrowsSandbox(workspace.sandbox, sandbox) });
      newlyBroughtIn.forEach((id) => this.terminals.closeAgentPrograms(id));
      this.prepareSandbox(workspaceId);
      return;
    }

    if (takingOut) {
      this.store.setInSandbox(beforeInSandbox, false);
      this.terminals.conversationsLeftSandbox(beforeInSandbox);
      this.sandboxLeaves(workspace.id, workspace.path);
      this.storeSandbox(workspaceId, sandbox);
      this.conversations.startAfreshUnderNewSetup(beforeInSandbox, { stopsTurn: false });
      return;
    }

    if (!staysActive) {
      if (workspace.sandbox.on) this.sandboxLeaves(workspace.id, workspace.path);
      this.storeSandbox(workspaceId, sandbox);
      return;
    }

    this.storeSandbox(workspaceId, sandbox);
    if (settingsChanged) {
      this.conversations.startAfreshUnderNewSetup(beforeInSandbox, { stopsTurn: narrowsSandbox({ ...workspace.sandbox, on: sandbox.on }, sandbox) });
      this.prepareSandbox(workspaceId);
    }
  }

  /** The image the workspace's sandbox runs on changed, where it is active: its agents start afresh on the new one. */
  sandboxImageChanged(workspaceId: string) {
    if (!this.isActive(workspaceId)) return;
    this.conversations.startAfreshUnderNewSetup(this.conversationsInSandboxOf(workspaceId), { stopsTurn: false });
    this.prepareSandbox(workspaceId);
  }

  /** Brings the workspace's own conversations outside worktrees into the sandbox; returns the ids that moved in. */
  private bringConversationsIn(workspaceId: string) {
    const moving = this.ownConversationsOf(workspaceId)
      .filter(({ worktree, inSandbox }) => worktree === undefined && !inSandbox)
      .map(({ id }) => id);
    if (moving.length > 0) this.store.setInSandbox(moving, true);
    return moving;
  }

  /**
   * One of the workspace's own conversations, with its side chats, runs its agent in the workspace's sandbox from its next
   * start on, or on this computer: it starts afresh then, and a turn under way stops at once. Works whether or not new
   * conversations in the workspace start in the sandbox. Going in, nothing stands in the sandbox's way and nothing of its
   * agent goes on on this computer; going out, the sandbox no longer takes its turn's canvas calls, and leaves if the
   * workspace switch is off and no conversation remains in it. A side chat goes where its conversation does, a room's
   * agent where its room has it, and a conversation in a worktree, which the sandbox can't see, stays on this computer.
   */
  async setConversationSandboxed(conversationId: string, sandboxed: boolean, allowsSharedKernel?: boolean) {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) throw new HostProblemError({ code: "no-such-conversation", id: conversationId });
    return this.serialize(conversation.workspaceId, () => this.saveConversationSandboxed(conversationId, sandboxed, allowsSharedKernel));
  }

  private async saveConversationSandboxed(conversationId: string, sandboxed: boolean, allowsSharedKernel?: boolean) {
    const conversation = this.store.findConversation(conversationId);
    if (!conversation) throw new HostProblemError({ code: "no-such-conversation", id: conversationId });
    if (conversation.sideChatOf !== undefined || worksForARoom(conversation)) throw new HostProblemError({ code: "sandbox-follows-elsewhere" });
    const workspace = this.existingWorkspace(conversation.workspaceId);
    if (sandboxed && conversation.worktree) throw new HostProblemError({ code: "worktree-outside-sandbox" });
    if (sandboxed === Boolean(conversation.inSandbox)) return;
    if (sandboxed) {
      const effective: SandboxSetting =
        allowsSharedKernel === true && !workspace.sandbox.allowsSharedKernel ? { ...workspace.sandbox, allowsSharedKernel: true } : workspace.sandbox;
      assertSandboxCanRun(await this.sandboxCheck(workspace.id), { ...effective, on: true });
      if (effective.allowsSharedKernel !== workspace.sandbox.allowsSharedKernel) this.storeSandbox(workspace.id, effective);
      this.store.setInSandbox([conversationId], true);
      const moving = [conversationId, ...this.store.sideChatsOf(conversationId)];
      this.conversations.startAfreshUnderNewSetup(moving, { stopsTurn: true });
      moving.forEach((id) => this.terminals.closeAgentPrograms(id));
      const profile = conversation.profileId === null ? undefined : this.store.findProfile(conversation.profileId);
      this.sandboxes.prepare(workspaceSandbox(workspace.id), profile && workspaceProfileBlocker(profile, this.store) === null ? [profile] : []);
      return;
    }
    this.store.setInSandbox([conversationId], false);
    const moving = [conversationId, ...this.store.sideChatsOf(conversationId)];
    this.conversations.startAfreshUnderNewSetup(moving, { stopsTurn: true });
    this.terminals.conversationsLeftSandbox(moving);
    this.sandboxes.conversationsLeft(moving);
    this.leaveIfUnused(workspace.id);
  }

  /** A deleted conversation that was the last one in an otherwise-off workspace sandbox lets its VM leave. */
  conversationGone(conversation: Pick<Conversation, "workspaceId" | "roomId" | "inSandbox">) {
    if (conversation.roomId === undefined && conversation.inSandbox) this.leaveIfUnused(conversation.workspaceId);
  }

  /** What the workspace's sandbox reaches besides the model and Mirador, while it is active: from now on, in sessions under way too. */
  setNetwork(workspaceId: string, network: SandboxNetwork) {
    return this.afterSaved(workspaceId, () => this.changeSetByItself(workspaceId, { network }));
  }

  /** The places the workspace's sandbox also reaches, while it is active: from now on, in sessions under way too. */
  setAlsoReaches(workspaceId: string, given: string[]) {
    return this.afterSaved(workspaceId, () => this.changeSetByItself(workspaceId, { alsoReaches: alsoReachesIn(given) }));
  }

  /**
   * The Mirador plugins opted in for this workspace's sandbox; conversations running in it start afresh so their tools
   * and instructions stay in sync, stopping turns under way when a plugin turns off.
   */
  setPlugins(workspaceId: string, plugins: string[]) {
    return this.afterSaved(workspaceId, () => this.savePlugins(workspaceId, plugins));
  }

  private savePlugins(workspaceId: string, plugins: string[]) {
    const workspace = this.existingWorkspace(workspaceId);
    const chosen = sandboxPluginsIn(plugins);
    if (chosen.length === workspace.sandboxPlugins.length && chosen.every((name, index) => name === workspace.sandboxPlugins[index])) return;
    const removed = workspace.sandboxPlugins.filter((name) => !chosen.includes(name));
    const stopsTurn = removed.length > 0;
    this.store.setWorkspaceSandboxPlugins(workspaceId, chosen);
    this.hub.broadcast({ type: "workspace.upserted", workspace: this.existingWorkspace(workspaceId) });
    this.pluginsChangedListener(workspaceId, removed);
    if (this.isActive(workspaceId)) {
      this.conversations.startAfreshUnderNewSetup(this.conversationsInSandboxOf(workspaceId), { stopsTurn });
    }
  }

  /** Whether what the package managers download in the workspace's sandbox is kept, from its VM's next start on; what was kept goes once it no longer is. */
  setKeepsCaches(workspaceId: string, keepsCaches: boolean) {
    return this.afterSaved(workspaceId, () => this.changeSetByItself(workspaceId, { keepsCaches }));
  }

  private changeSetByItself(workspaceId: string, change: Partial<SetByItself>) {
    const { sandbox } = this.existingWorkspace(workspaceId);
    const changed = { ...sandbox, ...change };
    if (this.isActive(workspaceId) && !sameSandbox(changed, sandbox)) this.storeSandbox(workspaceId, changed);
  }

  private prepareSandbox(workspaceId: string) {
    const startsOn = this.startsOnProfile(workspaceId);
    this.sandboxes.prepare(workspaceSandbox(workspaceId), startsOn && workspaceProfileBlocker(startsOn, this.store) === null ? [startsOn] : []);
  }

  private leaveIfUnused(workspaceId: string) {
    const workspace = this.store.findWorkspace(workspaceId);
    if (!workspace || this.isActive(workspaceId)) return;
    if (workspace.sandbox.allowsSharedKernel) this.storeSandbox(workspaceId, { ...workspace.sandbox, allowsSharedKernel: false });
    this.sandboxLeaves(workspaceId, workspace.path);
  }

  private isActive(workspaceId: string) {
    return workspaceSandboxActive(this.store, workspaceId);
  }

  private storeSandbox(workspaceId: string, sandbox: SandboxSetting) {
    this.store.setWorkspaceSandbox(workspaceId, sandbox);
    this.sandboxes.networkChanged(workspaceSandbox(workspaceId));
    this.hub.broadcast({ type: "workspace.upserted", workspace: this.existingWorkspace(workspaceId) });
  }

  /** The workspace's own conversations, outside its rooms, in its sandbox or not. */
  private ownConversationsOf(workspaceId: string) {
    return this.store.listConversations().filter((conversation) => conversation.workspaceId === workspaceId && conversation.roomId === undefined);
  }

  private conversationsInSandboxOf(workspaceId: string) {
    return this.store
      .listConversations()
      .filter((conversation) => belongsToSandbox(conversation, workspaceSandbox(workspaceId)))
      .map(({ id }) => id);
  }

  /**
   * What stands in the way of the workspace's sandbox, and whether the profile its new conversations start on can run in
   * it, which doesn't keep the sandbox off: a conversation may pick another, and the workspace one of the profiles that can.
   */
  async sandboxCheck(workspaceId: string): Promise<WorkspaceSandboxCheck> {
    const workspace = this.existingWorkspace(workspaceId);
    const refused = await this.sandboxes.workspaceRefusal(workspace.path, this.isActive(workspaceId) ? undefined : workspaceSandbox(workspaceId));
    const startsOnProfile = this.startsOnProfile(workspaceId);
    return {
      availability: await this.sandboxes.availabilityNow(),
      blockers: refused ? [refused] : [],
      startsOn: startsOnProfile ? workspaceProfileBlocker(startsOnProfile, this.store) : null,
      profilesThatRun: this.store
        .listProfiles()
        .filter((profile) => workspaceProfileBlocker(profile, this.store) === null)
        .map(({ id }) => id),
    };
  }

  /** The profile the workspace's new conversations start on, where it has one. */
  private startsOnProfile(workspaceId: string) {
    const { profileId } = this.existingWorkspace(workspaceId).defaultLaunch;
    return profileId === null ? undefined : this.store.findProfile(profileId);
  }

  async answerHeldChange(workspaceId: string, changeId: string, answer: HeldChangeAnswer) {
    this.existingWorkspace(workspaceId);
    if (!isHeldChangeAnswer(answer)) throw new Error("A held change is allowed or discarded.");
    await this.sandboxes.answerHeldChange(workspaceSandbox(workspaceId), changeId, answer);
  }

  /** The deleted workspace's VM stops, and what it held goes unanswered; its folder and its folders read and write keep their repositories' hooks off a while yet. */
  workspaceGone(workspaceId: string) {
    const workspace = this.store.findWorkspace(workspaceId);
    if (workspace && this.isActive(workspaceId)) this.sandboxLeaves(workspaceId, workspace.path);
    void this.sandboxes.ownerGone(workspaceSandbox(workspaceId));
  }

  private sandboxLeaves(workspaceId: string, path: string) {
    sandboxLeft(this.store, path);
    sandboxLeftWritableFolders(this.store, workspaceSandbox(workspaceId));
    void this.sandboxes.ownerLeft(workspaceSandbox(workspaceId));
  }

  private existingWorkspace(workspaceId: string) {
    const workspace = this.store.findWorkspace(workspaceId);
    if (!workspace) throw new HostProblemError({ code: "workspace-gone" });
    return workspace;
  }
}
