import { useEffect, useRef, useState, type CSSProperties, type Dispatch } from "react";
import type { Conversation, Profile, Workspace } from "../shared/model.ts";
import { holdsTooMany, NO_SANDBOX, ofSandbox, roomSandbox, setupOf, workspaceSandbox, type HeldChange, type SandboxBlocker, type SandboxFolders, type SandboxSetting, type SandboxSetup, type WorkspaceSandboxCheck } from "../shared/sandbox.ts";
import type { NetworkQuestion } from "../shared/sandbox-network.ts";
import { placedBelow, useClosing } from "./BarMenu.tsx";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import type { SandboxPage } from "./i18n/en/shell.ts";
import { launchLabel } from "./launch-label.ts";
import { LineIcon } from "./LineIcon.tsx";
import { Modal } from "./Palette.tsx";
import { sandboxBlockerText } from "./problem-text.ts";
import { WhatItMeans } from "./RoomSection.tsx";
import { HeldChangeCard, NetworkChoice, SandboxImageField, SandboxSwitchHeader, useSandboxSwitch, WorkFreelyField, type SandboxSwitchWords } from "./Sandbox.tsx";
import { SandboxFolderList } from "./SandboxFolders.tsx";
import { sandboxPageBadges, sandboxPendingBanners } from "./sandbox-badges.ts";
import { workspaceAskerOf } from "./sandbox-connection-text.ts";
import { ConversationNetworkActivityDialog, SandboxNetworkActivityPage } from "./SandboxNetworkActivity.tsx";
import { ImageFileField, imageFileOfSandbox, type ImageFileOfSandbox } from "./SandboxImageFile.tsx";
import { settingsPanel, SettingsPageList } from "./SettingsPages.tsx";
import { StartsAfreshWarning } from "./RoomAgentSetup.tsx";
import type { AppAction, AppState } from "./state.ts";

const words = t.shell.workspaceSandbox;

const switchWords: SandboxSwitchWords = { turnOn: words.turnOn, checking: words.checking, stillAsks: words.profileModeApplies, workFreelyMeaning: words.workFreelyMeaning };

const SANDBOX_PAGES: SandboxPage[] = ["general", "network", "activity", "image", "folders"];

/** What the host's check of the workspace hangs on: its folder, the profile its new conversations start on, and every profile, any of which may start them. */
function checkedAgainst(workspace: Workspace, profiles: Profile[]) {
  return JSON.stringify([workspace.path, workspace.defaultLaunch.profileId, profiles.map(({ id, harness, environment }) => [id, harness, environment])]);
}

/** Whether this computer and the workspace can have a sandbox, asked again whenever the workspace's folder, default profile or the profiles change. */
function useWorkspaceSandboxCheck(workspace: Workspace, profiles: Profile[]) {
  const [check, setCheck] = useState<WorkspaceSandboxCheck | null>(null);
  const against = checkedAgainst(workspace, profiles);
  useEffect(() => {
    let wanted = true;
    connection
      .sendAndAwait(
        (requestId) => ({ type: "workspace.check-sandbox", requestId, workspaceId: workspace.id }),
        (message, requestId) =>
          message.type === "workspace.sandbox-checked" && message.requestId === requestId
            ? { availability: message.availability, blockers: message.blockers, startsOn: message.startsOn, profilesThatRun: message.profilesThatRun }
            : undefined,
      )
      .then(
        (got) => wanted && setCheck(got),
        () => {},
      );
    return () => {
      wanted = false;
    };
  }, [workspace.id, against]);
  return check;
}

/** The workspace's own conversations, those of its rooms aside. */
const ownConversations = (workspace: Workspace, conversations: Conversation[]) => conversations.filter(({ workspaceId, roomId }) => workspaceId === workspace.id && roomId === undefined);

/** Those a side chat isn't of, which go into the sandbox or stay out of it with their side chats. */
const conversationsOfTheirOwn = (own: Conversation[]) => own.filter(({ sideChatOf }) => sideChatOf === undefined);

const withAgentSessions = (conversations: Conversation[]) => conversations.filter(({ acpSessionId }) => acpSessionId !== null).map(({ id }) => id);

/**
 * Whether the conversations a workspace has come into its sandbox as it is turned on, left out unless the owner says;
 * either way, what the agents outside can do to what the sandboxed ones write.
 */
function BringConversationsIn({ count, bringing, onChange }: { count: number; bringing: boolean; onChange: (bringing: boolean) => void }) {
  return (
    <div className="workspace-sandbox-bring-in">
      <label className="room-agent-choice">
        <input type="checkbox" checked={bringing} onChange={(event) => onChange(event.target.checked)} />
        {words.bringIn(count)}
      </label>
      <p className="hint">{bringing ? words.bringInNote : words.leaveOutNote}</p>
    </div>
  );
}

const profileName = (profiles: Profile[]) => (profileId: string) => profiles.find(({ id }) => id === profileId)?.name ?? t.rooms.agentGone;

/**
 * That new conversations here start on a profile that can't run in the sandbox, and why, with the profiles that can to
 * start them on instead; or, where none can, the kind of profile that would.
 */
function StartsOnRefused({ workspace, profiles, why, profilesThatRun }: { workspace: Workspace; profiles: Profile[]; why: SandboxBlocker; profilesThatRun: string[] }) {
  const runnable = profiles.filter(({ id }) => profilesThatRun.includes(id));
  const startOn = (profileId: string) => {
    const profile = runnable.find(({ id }) => id === profileId);
    if (profile) connection.send({ type: "workspace.set-default-launch", workspaceId: workspace.id, launch: { harness: profile.harness, profileId } });
  };
  return (
    <div className="workspace-sandbox-warning workspace-sandbox-starts-on">
      <p className="workspace-sandbox-starts-on-why">{words.startsOnRefused(sandboxBlockerText(why, t.problems))}</p>
      {runnable.length === 0 ? (
        <p className="workspace-sandbox-no-profile-runs">{words.noProfileRuns}</p>
      ) : (
        <label className="workspace-sandbox-start-on">
          {words.startOn}
          <select value="" onChange={(event) => startOn(event.target.value)}>
            <option value="" disabled>
              {words.pickProfile}
            </option>
            {runnable.map(({ id, harness }) => (
              <option key={id} value={id}>
                {launchLabel({ harness, profileId: id }, profiles)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/**
 * The workspace's sandbox, on its own: the switch with what keeps it off, the profile its new conversations start on
 * where that can't run in it, with those that can to pick, its conversations in worktrees, which can't go on there, the
 * folders of this computer it sees, the changes it holds for the owner's OK, and the long story folded away.
 */
export function WorkspaceSandboxDialog({
  workspace,
  profiles,
  conversations,
  setup,
  heldChanges,
  holdsTooMany,
  sandboxFolders,
  homeDir,
  defaultBaseImage,
  imageFile,
  onClose,
}: {
  workspace: Workspace;
  profiles: Profile[];
  conversations: Conversation[];
  setup: SandboxSetup;
  heldChanges: HeldChange[];
  holdsTooMany: boolean;
  sandboxFolders: SandboxFolders;
  homeDir: string;
  defaultBaseImage: string | null;
  /** The workspace's mirador-sandbox.json, while its sandbox is on and it has one. */
  imageFile: ImageFileOfSandbox | null;
  onClose: () => void;
}) {
  const check = useWorkspaceSandboxCheck(workspace, profiles);
  const [bringingIn, setBringingIn] = useState(false);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const [page, setPage] = useState<SandboxPage>("general");
  const own = ownConversations(workspace, conversations);
  const inSandbox = own.filter(({ outsideSandbox }) => !outsideSandbox);
  const canComeIn = own.filter(({ worktree }) => worktree === undefined);
  const startsAfresh = withAgentSessions(workspace.sandbox.on ? inSandbox : bringingIn ? canComeIn : []);
  const inWorktrees = own.filter(({ worktree }) => worktree !== undefined).length;
  const outside = workspace.sandbox.on ? conversationsOfTheirOwn(own.filter(({ outsideSandbox }) => outsideSandbox)).length : 0;
  const toBringIn = conversationsOfTheirOwn(canComeIn).length;
  const control = useSandboxSwitch({
    id: `workspace-${workspace.id}`,
    setting: workspace.sandbox,
    check,
    send: (sandbox) => {
      connection.send({ type: "workspace.set-sandbox", workspaceId: workspace.id, sandbox, bringConversationsIn: bringingIn });
      if (sandbox.on && !workspace.sandbox.on && check?.startsOn && check.profilesThatRun.length === 1) {
        const only = profiles.find(({ id }) => id === check.profilesThatRun[0]);
        if (only) {
          connection.send({ type: "workspace.set-default-launch", workspaceId: workspace.id, launch: { harness: only.harness, profileId: only.id } });
          setSwitchedTo(only.id);
        }
      } else if (!sandbox.on) {
        setSwitchedTo(null);
      }
    },
    startsAfresh,
  });
  const switchedProfile = switchedTo && !check?.startsOn && workspace.defaultLaunch.profileId === switchedTo ? profiles.find(({ id }) => id === switchedTo) : undefined;
  const { shown, saved, pending, pendingOrigin } = control;
  const id = `workspace-${workspace.id}`;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pending !== null) control.keep();
      else onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [pending, control.keep, onClose]);

  const startsAfreshText = (conversationIds: string[], stopsTurn: boolean) => (stopsTurn ? words.stopsAndStartsAfresh(conversationIds.length) : words.startsAfresh(conversationIds.length));
  const warning = pending ? (
    <StartsAfreshWarning
      text={startsAfreshText(startsAfresh, pending.narrows)}
      onConfirm={control.confirm}
      onKeep={control.keep}
    />
  ) : null;
  const warningInPage = (page === "general" && pendingOrigin === "work") || (page === "image" && pendingOrigin === "image");
  const pages: Record<SandboxPage, () => React.ReactNode> = {
    general: () => <WorkFreelyField id={id} shown={shown} pending={pending} choose={control.choose} stillAsks={switchWords.stillAsks} meaning={switchWords.workFreelyMeaning} confirmation={pendingOrigin === "work" ? warning : null} />,
    network: () => <NetworkChoice id={id} owner={workspaceSandbox(workspace.id)} setting={workspace.sandbox} othersReachToo={switchWords.othersReachToo} />,
    activity: () => <SandboxNetworkActivityPage owner={workspaceSandbox(workspace.id)} setting={workspace.sandbox} askerOf={workspaceAskerOf(own)} />,
    image: () => (imageFile ? <ImageFileField of={imageFile} homeDir={homeDir} defaultBaseImage={defaultBaseImage} /> : (
      <SandboxImageField
        id={id}
        setting={shown}
        savedSetting={saved}
        placeholder={defaultBaseImage === null ? t.rooms.sandbox.baseImage.placeholder : t.rooms.sandbox.baseImage.fromSettings(defaultBaseImage)}
        kind={control.kind}
        disabled={pending !== null}
        onUse={(image) => control.choose({ ...shown, ...image }, "image")}
        confirmation={pendingOrigin === "image" ? warning : null}
      />
    )),
    folders: () => <SandboxFolderList folders={sandboxFolders} homeDir={homeDir} />,
  };

  const badges = sandboxPageBadges(
    {
      setup,
      heldChanges,
      hasProfileWarning: Boolean(check?.startsOn),
      hasBlockers: control.reasons.length > 0,
      needsSharedKernelApproval: shown.on && control.kernelShared && !shown.allowsSharedKernel,
      inWorktrees,
      imageFile,
      sandboxFolders,
    },
    t.rooms.sandbox.badges,
  );
  const pendingBanners = shown.on ? sandboxPendingBanners(badges, page) : [];

  return (
    <Modal label={words.title(workspace.name)} className="workspace-sandbox" onClose={() => { if (pending === null) onClose(); }}>
      <header>
        <h2>{words.title(workspace.name)}</h2>
        <button type="button" className="icon" title={t.settings.close} aria-label={t.settings.close} disabled={pending !== null} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="workspace-sandbox-body">
        <p className="hint workspace-sandbox-lead">{words.lead}</p>
        <div className="workspace-sandbox-switch">
          <SandboxSwitchHeader
            id={id}
            control={control}
            switchWords={switchWords}
            setup={setup}
            whileOff={toBringIn > 0 ? <BringConversationsIn count={toBringIn} bringing={bringingIn} onChange={setBringingIn} /> : null}
          />
          {!warningInPage && warning}
          {check?.startsOn && <StartsOnRefused workspace={workspace} profiles={profiles} why={check.startsOn} profilesThatRun={check.profilesThatRun} />}
          {switchedProfile && (
            <p className="hint workspace-sandbox-switched-profile" role="status">
              {words.switchedDefaultProfile(launchLabel({ harness: switchedProfile.harness, profileId: switchedProfile.id }, profiles))}
            </p>
          )}
          {outside > 0 && <p className="hint workspace-sandbox-outside">{words.outsideCount(outside)}</p>}
          {inWorktrees > 0 && <p className="workspace-sandbox-warning workspace-sandbox-in-worktrees">{words.inWorktrees(inWorktrees)}</p>}
          <HeldChangeCard changes={heldChanges} holdsTooMany={holdsTooMany} agentName={profileName(profiles)} countOf={t.rooms.approvalPosition} homeDir={homeDir} unknownAgent={words.anAgentHere} />
          {pendingBanners.map((banner) => (
            <div key={banner.page} className={`sandbox-pending-banner ${banner.tone}`} role="status">
              <span>{banner.text}</span>
              <button type="button" className="link" onClick={() => setPage(banner.page)}>
                {t.rooms.sandbox.badges.openPage(words.tabs[banner.page])}
              </button>
            </div>
          ))}
        </div>
        {shown.on && (
          <>
            <SettingsPageList
              orientation="horizontal"
              idPrefix="workspace-sandbox"
              className="workspace-sandbox-tabs"
              pages={SANDBOX_PAGES}
              labels={words.tabs}
              label={words.title(workspace.name)}
              page={page}
              badges={badges}
              onChoose={setPage}
            />
            <div className="workspace-sandbox-page" {...settingsPanel(page, "workspace-sandbox")}>
              {pages[page]()}
            </div>
          </>
        )}
      </div>
      <div className="form-actions">
        {!shown.on && <WhatItMeans text={words.meaning} />}
        <button type="button" className="primary" disabled={pending !== null} onClick={onClose}>
          {words.done}
        </button>
      </div>
    </Modal>
  );
}

/** Marks a sandboxed workspace and opens its sandbox settings; a wordless one is its shield alone, where room is short. */
export function SandboxedMark({ className, hint, wordless = false, onOpen }: { className: string; hint: string; wordless?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className={`sandboxed-mark ${className}`} aria-label={wordless ? t.rooms.sandboxed : undefined} data-hint={hint} onClick={onOpen}>
      <LineIcon shape="shield" />
      {!wordless && t.rooms.sandboxed}
    </button>
  );
}

export const openWorkspaceSandbox = (dispatch: Dispatch<AppAction>, workspaceId: string) => dispatch({ type: "open-overlay", overlay: { kind: "workspace-sandbox", workspaceId } });

/**
 * What a conversation shows of its workspace's sandbox: whether its agent runs there, or on this computer while the
 * workspace has one, and the changes held as it worked; and how far sandboxes are set up on this computer, which a
 * conversation waiting for its sandbox shows.
 */
export interface ConversationSandbox {
  sandboxed: boolean;
  outside: boolean;
  heldChanges: HeldChange[];
  holdsTooMany: boolean;
  setup: SandboxSetup;
  /** The workspace's mirador-sandbox.json, where the conversation's agent runs in the workspace's sandbox and it has one. */
  imageFile: ImageFileOfSandbox | null;
  /** The workspace's sandbox, as its owner set it. */
  setting: SandboxSetting;
  /** The owner's questions about places the conversation's connections wait on in the sandbox, or were refused at for now. */
  networkQuestions: NetworkQuestion[];
}

export function conversationSandboxOf(
  state: Pick<AppState, "workspaces" | "rooms" | "conversations" | "roomConversations" | "heldChanges" | "sandboxesHoldingTooMany" | "sandboxSetups" | "sandboxImageFiles" | "networkQuestions">,
  { id, workspaceId, roomId, outsideSandbox }: Conversation,
): ConversationSandbox {
  const owner = workspaceSandbox(workspaceId);
  const setting = state.workspaces.find((workspace) => workspace.id === workspaceId)?.sandbox ?? NO_SANDBOX;
  const workspaceSandboxed = roomId === undefined && setting.on;
  const sandboxed = workspaceSandboxed && !outsideSandbox;
  return {
    sandboxed,
    outside: workspaceSandboxed && outsideSandbox === true,
    heldChanges: roomId === undefined ? state.heldChanges.filter((change) => ofSandbox(owner)(change) && change.conversationIds.includes(id)) : [],
    holdsTooMany: holdsTooMany(state.sandboxesHoldingTooMany, owner),
    setup: setupOf(state.sandboxSetups, roomId === undefined ? owner : roomSandbox(roomId)),
    imageFile: sandboxed ? imageFileOfSandbox(state, owner) : null,
    setting,
    networkQuestions: sandboxed ? state.networkQuestions.filter((question) => ofSandbox(owner)(question) && question.conversationId === id) : [],
  };
}

/** Why a conversation can't go into its workspace's sandbox or out of it by itself; null where it can. */
function sandboxFixedBy({ sideChatOf, worktree }: Conversation, sandboxed: boolean) {
  if (sideChatOf !== undefined) return words.sideChatFollows;
  return !sandboxed && worktree !== undefined ? words.worktreeStaysHere : null;
}

/**
 * Where a sandboxed workspace's conversation runs its agent, in the sandbox or on this computer, as a mark in its top bar
 * whose menu moves it to the other, asking first where its agent would forget what was said, and opens the sandbox's settings.
 */
export function ConversationSandboxMenu({ conversation, sandboxed, setting, onOpenSettings }: { conversation: Conversation; sandboxed: boolean; setting: SandboxSetting; onOpenSettings: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const [asking, setAsking] = useState(false);
  const [showingActivity, setShowingActivity] = useState(false);
  const open = placement !== null;
  const close = () => {
    setPlacement(null);
    setAsking(false);
  };
  useClosing(open, root, close);
  const fixedBy = sandboxFixedBy(conversation, sandboxed);
  const move = () => {
    close();
    connection.send({ type: "conversation.set-sandboxed", conversationId: conversation.id, sandboxed: !sandboxed });
  };
  const chooseMove = () => (conversation.acpSessionId === null ? move() : setAsking(true));
  const openSettings = () => {
    close();
    onOpenSettings();
  };
  const showActivity = () => {
    close();
    setShowingActivity(true);
  };
  return (
    <div className={`bar-menu conversation-sandbox ${sandboxed ? "conversation-sandboxed" : "conversation-outside-sandbox"}`} ref={root}>
      <button
        type="button"
        className={`sandboxed-mark${open ? " on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-hint={sandboxed ? words.conversationSandboxed : words.conversationOutside}
        onClick={(event) => (open ? close() : setPlacement(placedBelow(event.currentTarget)))}
      >
        <LineIcon shape="shield" />
        {sandboxed ? t.rooms.sandboxed : words.onThisComputer}
      </button>
      {open && !asking && (
        <ul role="menu" aria-label={words.conversationMenu} style={placement}>
          <li role="none">
            <button type="button" role="menuitemcheckbox" aria-checked={sandboxed} disabled={fixedBy !== null} onClick={chooseMove}>
              {words.runInSandbox}
            </button>
          </li>
          {fixedBy && <li className="conversation-sandbox-fixed hint">{fixedBy}</li>}
          <li role="separator" />
          <li role="none">
            <button type="button" role="menuitem" onClick={openSettings}>
              {words.sandboxSettings}
            </button>
          </li>
          {sandboxed && (
            <li role="none">
              <button type="button" role="menuitem" onClick={showActivity}>
                {t.rooms.sandbox.network.activity.menuItem}
              </button>
            </li>
          )}
        </ul>
      )}
      {open && asking && (
        <div className="conversation-sandbox-ask" role="alertdialog" aria-label={words.conversationMenu} style={placement}>
          <p>{sandboxed ? words.movesOutAfresh : words.movesInAfresh}</p>
          <div className="form-actions">
            <button type="button" className="link" onClick={close}>
              {words.keepAsIs}
            </button>
            <button type="button" className="primary" onClick={move}>
              {sandboxed ? words.moveOut : words.moveIn}
            </button>
          </div>
        </div>
      )}
      {showingActivity && <ConversationNetworkActivityDialog conversation={conversation} setting={setting} onClose={() => setShowingActivity(false)} />}
    </div>
  );
}

/** Marks a conversation whose agent runs in its workspace's sandbox in the sidebar, beside those of the workspace that run on this computer. */
export function SandboxedRowMark() {
  return (
    <span className="conversation-sandboxed-row" role="img" aria-label={words.rowSandboxed} data-hint={words.rowSandboxed}>
      <LineIcon shape="shield" />
    </span>
  );
}
