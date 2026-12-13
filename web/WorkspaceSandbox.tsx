import { useEffect, useRef, useState, type CSSProperties, type Dispatch } from "react";
import type { InstalledApp } from "../shared/apps.ts";
import type { Conversation, ConversationPlace, Profile, Workspace } from "../shared/model.ts";
import { holdsTooMany, NO_SANDBOX, ofSandbox, roomSandbox, setupOf, workspaceSandbox, type HeldChange, type SandboxBlocker, type SandboxFolders, type SandboxSetting, type SandboxSetup, type WorkspaceSandboxCheck } from "../shared/sandbox.ts";
import type { NetworkQuestion } from "../shared/sandbox-network.ts";
import { createConversationIn } from "./actions.ts";
import { placedBelow, useClosing } from "./BarMenu.tsx";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import type { WorkspaceSandboxPage } from "./i18n/en/shell.ts";
import { launchLabel } from "./launch-label.ts";
import { LineIcon } from "./LineIcon.tsx";
import { Modal } from "./Palette.tsx";
import { PluginIcon } from "./PluginIcon.tsx";
import { conversationPlugins, looksOfPlugins } from "./plugin-settings.ts";
import { sandboxBlockerText } from "./problem-text.ts";
import { RoomSection, WhatItMeans } from "./RoomSection.tsx";
import { HeldChangeCard, NetworkChoice, SandboxImageField, SandboxSwitchHeader, useSandboxSwitch, WorkFreelyField, type SandboxSwitchWords } from "./Sandbox.tsx";
import { KeptCachesField } from "./SandboxCaches.tsx";
import { SandboxFolderList } from "./SandboxFolders.tsx";
import { SandboxSignInPanel } from "./SandboxSignInPanel.tsx";
import { sandboxPageBadges, sandboxPendingBanners } from "./sandbox-badges.ts";
import { workspaceAskerOf } from "./sandbox-connection-text.ts";
import { ConversationNetworkActivityDialog, SandboxNetworkActivityPage } from "./SandboxNetworkActivity.tsx";
import { ImageFileField, imageFileOfSandbox, type ImageFileOfSandbox } from "./SandboxImageFile.tsx";
import { settingsPanel, SettingsPageList } from "./SettingsPages.tsx";
import { StartsAfreshWarning, useChangeStartingAfresh } from "./RoomAgentSetup.tsx";
import type { AppAction, AppState } from "./state.ts";
import { isSubscriptionSandboxBlocker, useWorkspaceSandboxCheck } from "./workspace-sandbox-check.ts";

const words = t.shell.workspaceSandbox;

const switchWords: SandboxSwitchWords = { turnOn: words.turnOn, checking: words.checking, stillAsks: words.profileModeApplies, workFreelyMeaning: words.workFreelyMeaning };

const SANDBOX_PAGES: WorkspaceSandboxPage[] = ["general", "network", "activity", "image", "folders", "plugins"];
const APP_TOOL_NAMES = ["app_open", "apply", "app_state", "app_run"];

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

/**
 * Whether sandboxed conversations move back to this computer when turning the workspace sandbox off; left in by default
 * so disabling the workspace switch only affects new conversations.
 */
function TakeConversationsOut({ count, taking, onChange }: { count: number; taking: boolean; onChange: (taking: boolean) => void }) {
  return (
    <div className="workspace-sandbox-bring-in workspace-sandbox-take-out">
      <label className="room-agent-choice">
        <input type="checkbox" checked={taking} onChange={(event) => onChange(event.target.checked)} />
        {words.takeOut(count)}
      </label>
      <p className="hint">{taking ? words.takeOutNote : words.leaveInNote}</p>
    </div>
  );
}

const profileName = (profiles: Profile[]) => (profileId: string) => profiles.find(({ id }) => id === profileId)?.name ?? t.rooms.agentGone;

/**
 * That new conversations here start on a profile that can't run in the sandbox, and why, with the sandbox sign-in when
 * it's a Claude subscription profile and the profiles that can to start them on instead; or, where none can, the kind
 * of profile that would.
 */
function StartsOnRefused({
  workspace,
  profiles,
  why,
  profilesThatRun,
  unfinished,
  onStartSignIn,
}: {
  workspace: Workspace;
  profiles: Profile[];
  why: SandboxBlocker;
  profilesThatRun: string[];
  unfinished: boolean;
  onStartSignIn: (profileId: string) => void;
}) {
  const runnable = profiles.filter(({ id }) => profilesThatRun.includes(id));
  const defaultProfileId = workspace.defaultLaunch.profileId;
  const canSignIn = isSubscriptionSandboxBlocker(why) && defaultProfileId !== null;
  const startOn = (profileId: string) => {
    const profile = runnable.find(({ id }) => id === profileId);
    if (profile) connection.send({ type: "workspace.set-default-launch", workspaceId: workspace.id, launch: { harness: profile.harness, profileId } });
  };
  return (
    <div className="workspace-sandbox-warning workspace-sandbox-starts-on">
      <p className="workspace-sandbox-starts-on-why">{words.startsOnRefused(sandboxBlockerText(why, t.problems))}</p>
      {unfinished && (
        <p className="sandbox-sign-in-unfinished" role="status">
          {t.chat.notice.sandboxSignInUnfinished}
        </p>
      )}
      {canSignIn && (
        <div className="workspace-sandbox-starts-on-sign-in">
          <button
            type="button"
            className="primary"
            data-hint={hints.signInForSandboxDialog}
            onClick={() => onStartSignIn(defaultProfileId)}
          >
            {t.chat.entry.signInForSandbox}
          </button>
        </div>
      )}
      {runnable.length === 0 ? (
        !canSignIn && <p className="workspace-sandbox-no-profile-runs">{words.noProfileRuns}</p>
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
 * Installed canvas and app plugins opted in for this workspace's sandbox. Changing them restarts conversations already
 * working in the sandbox so their tools and instructions stay in sync, stopping turns under way when a plugin turns off.
 */
function WorkspaceSandboxPlugins({
  shown,
  disabled,
  installedApps,
  onToggle,
  confirmation,
}: {
  shown: string[];
  disabled: boolean;
  installedApps: InstalledApp[];
  onToggle: (plugin: string, on: boolean) => void;
  confirmation: React.ReactNode;
}) {
  const byName = new Map<string, { plugin: string; title: string; tools: string[] }>();
  for (const entry of conversationPlugins()) byName.set(entry.plugin, entry);
  for (const app of installedApps) {
    const existing = byName.get(app.name);
    if (existing) byName.set(app.name, { ...existing, tools: [...existing.tools, ...APP_TOOL_NAMES] });
    else byName.set(app.name, { plugin: app.name, title: app.title, tools: APP_TOOL_NAMES });
  }
  const installed = [...byName.values()].toSorted((a, b) => a.title.localeCompare(b.title));
  const looks = looksOfPlugins();
  return (
    <RoomSection title={words.plugins} meaning={words.pluginsHint}>
      {installed.length === 0 ? (
        <p className="hint">{words.noPluginsInstalled}</p>
      ) : (
        <div className="plugin-rows">
          {installed.map(({ plugin, title, tools }) => {
            const on = shown.includes(plugin);
            const look = looks[plugin];
            return (
              <section key={plugin} className={`plugin-row${on ? " on" : ""}`} data-sandbox-plugin={plugin}>
                <div className="plugin-row-head">
                  <div className="plugin-row-label">
                    <PluginIcon name={plugin} title={title} icon={look?.icon ?? null} />
                    <span className="plugin-text">
                      <span className="plugin-row-name">
                        <span className="plugin-row-title">{title}</span>
                      </span>
                      <span className="plugin-summary">{look?.tagline ?? tools.join(", ")}</span>
                    </span>
                  </div>
                  <label className="plugin-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={words.usePluginInSandbox(title)}
                      checked={on}
                      disabled={disabled}
                      onChange={(event) => onToggle(plugin, event.target.checked)}
                    />
                    <span className="plugin-switch-track" aria-hidden="true" />
                  </label>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {confirmation}
    </RoomSection>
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
  installedApps,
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
  installedApps: InstalledApp[];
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
  const check = useWorkspaceSandboxCheck(workspace, profiles, { freshOnMount: true });
  const [bringingIn, setBringingIn] = useState(false);
  const [takingOut, setTakingOut] = useState(false);
  const [confirmingMoveAllOut, setConfirmingMoveAllOut] = useState(false);
  const [signingInProfileId, setSigningInProfileId] = useState<string | null>(null);
  const [signInUnfinished, setSignInUnfinished] = useState(false);
  const signingIn = signingInProfileId !== null;
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const [page, setPage] = useState<WorkspaceSandboxPage>("general");
  const own = ownConversations(workspace, conversations);
  const inSandbox = own.filter(({ inSandbox }) => inSandbox);
  const inSandboxCount = conversationsOfTheirOwn(inSandbox).length;
  const canComeIn = own.filter(({ inSandbox, worktree }) => !inSandbox && worktree === undefined);
  const startsAfreshFor = (next: SandboxSetting) => {
    if (!workspace.sandbox.on && next.on) return bringingIn ? withAgentSessions(canComeIn) : [];
    if (workspace.sandbox.on && !next.on) return takingOut ? withAgentSessions(inSandbox) : [];
    return withAgentSessions(inSandbox);
  };
  const inWorktrees = own.filter(({ worktree }) => worktree !== undefined).length;
  const outside = workspace.sandbox.on ? conversationsOfTheirOwn(own.filter(({ inSandbox }) => !inSandbox)).length : 0;
  const toBringIn = conversationsOfTheirOwn(canComeIn).length;
  const sandboxActive = workspace.sandbox.on || inSandbox.length > 0;
  const control = useSandboxSwitch({
    id: `workspace-${workspace.id}`,
    setting: workspace.sandbox,
    check,
    send: (sandbox) => {
      connection.send({
        type: "workspace.set-sandbox",
        workspaceId: workspace.id,
        sandbox,
        bringConversationsIn: bringingIn,
        takeConversationsOut: !sandbox.on && takingOut,
      });
      if (!sandbox.on) setTakingOut(false);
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
    startsAfresh: startsAfreshFor,
    keepSharedKernelOnOff: !takingOut && inSandbox.length > 0,
  });
  const pluginsControl = useChangeStartingAfresh(workspace.sandboxPlugins, (plugins) =>
    connection.send({ type: "workspace.set-sandbox-plugins", workspaceId: workspace.id, plugins }),
  );
  const switchedProfile = switchedTo && !check?.startsOn && workspace.defaultLaunch.profileId === switchedTo ? profiles.find(({ id }) => id === switchedTo) : undefined;
  const { shown, saved, pending, pendingOrigin } = control;
  const shownActive = shown.on || (inSandbox.length > 0 && !(pending !== null && !shown.on && takingOut));
  const hasPending = pending !== null || pluginsControl.pending !== null || confirmingMoveAllOut;
  const id = `workspace-${workspace.id}`;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || signingIn) return;
      if (pending !== null) control.keep();
      else if (pluginsControl.pending !== null) pluginsControl.keep();
      else if (confirmingMoveAllOut) setConfirmingMoveAllOut(false);
      else onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [pending, control.keep, pluginsControl.pending, pluginsControl.keep, confirmingMoveAllOut, signingIn, onClose]);

  const startsAfreshText = (conversationIds: string[], stopsTurn: boolean) => (stopsTurn ? words.stopsAndStartsAfresh(conversationIds.length) : words.startsAfresh(conversationIds.length));
  const warning = pending ? (
    <StartsAfreshWarning
      text={startsAfreshText(control.startsAfresh, pending.narrows)}
      onConfirm={control.confirm}
      onKeep={control.keep}
    />
  ) : null;
  const pluginsStartsAfresh = withAgentSessions(inSandbox);
  const moveAllOut = () => {
    setConfirmingMoveAllOut(false);
    connection.send({
      type: "workspace.set-sandbox",
      workspaceId: workspace.id,
      sandbox: { ...workspace.sandbox, on: false, allowsSharedKernel: false },
      bringConversationsIn: false,
      takeConversationsOut: true,
    });
  };
  const askMoveAllOut = () => (pluginsStartsAfresh.length > 0 ? setConfirmingMoveAllOut(true) : moveAllOut());
  const pluginsWarning = pluginsControl.pending ? (
    <StartsAfreshWarning
      text={startsAfreshText(pluginsStartsAfresh, pluginsControl.pending.narrows)}
      onConfirm={pluginsControl.confirm}
      onKeep={pluginsControl.keep}
    />
  ) : null;
  const togglePlugin = (plugin: string, on: boolean) => {
    const next = on ? [...new Set([...pluginsControl.shown, plugin])].sort() : pluginsControl.shown.filter((name) => name !== plugin);
    pluginsControl.change(next, pluginsStartsAfresh, pluginsControl.saved.some((name) => !next.includes(name)));
  };
  const warningInPage = (page === "general" && pendingOrigin === "work") || (page === "image" && pendingOrigin === "image");
  const pages: Record<WorkspaceSandboxPage, () => React.ReactNode> = {
    general: () => <WorkFreelyField id={id} shown={shown} pending={pending} choose={control.choose} stillAsks={switchWords.stillAsks} meaning={switchWords.workFreelyMeaning} confirmation={pendingOrigin === "work" ? warning : null} />,
    network: () => <NetworkChoice id={id} owner={workspaceSandbox(workspace.id)} setting={workspace.sandbox} active={sandboxActive} othersReachToo={switchWords.othersReachToo} />,
    activity: () => <SandboxNetworkActivityPage owner={workspaceSandbox(workspace.id)} setting={workspace.sandbox} active={sandboxActive} askerOf={workspaceAskerOf(own)} />,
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
    folders: () => (
      <>
        <SandboxFolderList folders={sandboxFolders} homeDir={homeDir} />
        <KeptCachesField owner={workspaceSandbox(workspace.id)} setting={workspace.sandbox} active={sandboxActive} />
      </>
    ),
    plugins: () => (
      <WorkspaceSandboxPlugins
        shown={pluginsControl.shown}
        disabled={pending !== null}
        installedApps={installedApps}
        onToggle={togglePlugin}
        confirmation={pluginsWarning}
      />
    ),
  };

  const badges = sandboxPageBadges(
    {
      setup,
      heldChanges,
      hasProfileWarning: Boolean(check?.startsOn),
      hasBlockers: control.reasons.length > 0,
      needsSharedKernelApproval: shownActive && control.kernelShared && !shown.allowsSharedKernel,
      inWorktrees,
      imageFile,
      sandboxFolders,
    },
    t.rooms.sandbox.badges,
  );
  const pendingBanners = shownActive ? sandboxPendingBanners(badges, page) : [];

  return (
    <Modal label={words.title(workspace.name)} className="workspace-sandbox" onClose={() => { if (!hasPending) onClose(); }}>
      <header>
        <h2>{words.title(workspace.name)}</h2>
        <button type="button" className="icon" title={t.settings.close} aria-label={t.settings.close} disabled={hasPending} onClick={onClose}>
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
            active={shownActive}
            whileOff={toBringIn > 0 ? <BringConversationsIn count={toBringIn} bringing={bringingIn} onChange={setBringingIn} /> : null}
            whileOn={inSandboxCount > 0 ? <TakeConversationsOut count={inSandboxCount} taking={takingOut} onChange={setTakingOut} /> : null}
          />
          {!warningInPage && warning}
          {page !== "plugins" && pluginsWarning}
          {!saved.on && inSandboxCount > 0 && (
            <div className="workspace-sandbox-still-in">
              <p className="hint workspace-sandbox-outside">
                {words.stillInSandbox(inSandboxCount)}{" "}
                {!confirmingMoveAllOut && (
                  <button type="button" className="link" disabled={hasPending} onClick={askMoveAllOut}>
                    {inSandboxCount === 1 ? words.moveOut : words.moveAllOut}
                  </button>
                )}
              </p>
              {confirmingMoveAllOut && (
                <StartsAfreshWarning
                  text={startsAfreshText(pluginsStartsAfresh, false)}
                  onConfirm={moveAllOut}
                  onKeep={() => setConfirmingMoveAllOut(false)}
                />
              )}
            </div>
          )}
          {signingInProfileId ? (
            <div className="workspace-sandbox-warning workspace-sandbox-starts-on">
              <SandboxSignInPanel
                profileId={signingInProfileId}
                workspaceId={workspace.id}
                primaryDoneLabel={words.done}
                onComplete={() => {
                  setSignInUnfinished(false);
                  setSigningInProfileId(null);
                }}
                onUnfinished={() => {
                  setSignInUnfinished(true);
                  setSigningInProfileId(null);
                }}
                onCancel={() => setSigningInProfileId(null)}
              />
            </div>
          ) : (
            check?.startsOn && (
              <StartsOnRefused
                workspace={workspace}
                profiles={profiles}
                why={check.startsOn}
                profilesThatRun={check.profilesThatRun}
                unfinished={signInUnfinished}
                onStartSignIn={(profileId) => {
                  setSignInUnfinished(false);
                  setSigningInProfileId(profileId);
                }}
              />
            )
          )}
          {switchedProfile && (
            <p className="hint workspace-sandbox-switched-profile" role="status">
              {words.switchedDefaultProfile(launchLabel({ harness: switchedProfile.harness, profileId: switchedProfile.id }, profiles))}
            </p>
          )}
          {saved.on && shown.on && outside > 0 && <p className="hint workspace-sandbox-outside">{words.outsideCount(outside)}</p>}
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
        {shownActive && (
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
        {!shownActive && <WhatItMeans text={words.meaning} />}
        <button type="button" className="primary" disabled={hasPending} onClick={onClose}>
          {words.done}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Shown when `+` (or ⌘N / palette) tries to start a conversation in a sandboxed workspace whose default profile can't
 * run in its sandbox: avoids starting a failing conversation, offering sandbox sign-in or another profile that runs
 * there, or opening the workspace's sandbox settings.
 */
export function SandboxStartBlockedDialog({
  workspace,
  profiles,
  initialCheck,
  prompt,
  startsIn,
  dispatch,
  onClose,
}: {
  workspace: Workspace;
  profiles: Profile[];
  initialCheck: WorkspaceSandboxCheck;
  prompt?: string;
  startsIn?: ConversationPlace;
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const liveCheck = useWorkspaceSandboxCheck(workspace, profiles);
  const check = liveCheck ?? initialCheck;
  const why = check.startsOn;
  const runnable = profiles.filter(({ id }) => check.profilesThatRun.includes(id));
  const defaultProfileId = workspace.defaultLaunch.profileId;
  const canSignIn = isSubscriptionSandboxBlocker(why) && defaultProfileId !== null;
  const [signingIn, setSigningIn] = useState(false);
  const [unfinished, setUnfinished] = useState(false);
  const [chosenProfileId, setChosenProfileId] = useState(() => runnable[0]?.id ?? "");

  const selectedRunnable = runnable.find(({ id }) => id === chosenProfileId) ?? runnable[0];

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || signingIn) return;
      onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [signingIn, onClose]);

  const startOnDefault = () => {
    onClose();
    createConversationIn(workspace.id, dispatch, { prompt, startsIn });
  };

  const startOnProfile = (profile: Profile) => {
    onClose();
    createConversationIn(workspace.id, dispatch, { launch: { harness: profile.harness, profileId: profile.id }, prompt, startsIn });
  };

  const openSettings = () => openWorkspaceSandbox(dispatch, workspace.id);

  return (
    <Modal label={words.startBlockedTitle} className="sandbox-start-blocked" onClose={onClose}>
      <header>
        <h2>{words.startBlockedTitle}</h2>
        <button type="button" className="icon" title={t.settings.close} aria-label={t.settings.close} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="sandbox-start-blocked-body">
        {signingIn && defaultProfileId ? (
          <>
            {(why ?? initialCheck.startsOn) && <p className="sandbox-start-blocked-why">{sandboxBlockerText((why ?? initialCheck.startsOn)!, t.problems)}</p>}
            <SandboxSignInPanel
              profileId={defaultProfileId}
              workspaceId={workspace.id}
              primaryDoneLabel={words.startConversation}
              onComplete={startOnDefault}
              onUnfinished={() => {
                setUnfinished(true);
                setSigningIn(false);
              }}
              onCancel={() => setSigningIn(false)}
            />
          </>
        ) : why ? (
          <>
            <p className="sandbox-start-blocked-why">{sandboxBlockerText(why, t.problems)}</p>
            {unfinished && (
              <p className="sandbox-sign-in-unfinished" role="status">
                {t.chat.notice.sandboxSignInUnfinished}
              </p>
            )}
            <div className="sandbox-start-blocked-choices">
              {canSignIn && (
                <button
                  type="button"
                  className="primary"
                  data-hint={hints.signInForSandboxDialog}
                  onClick={() => {
                    setUnfinished(false);
                    setSigningIn(true);
                  }}
                >
                  {t.chat.entry.signInForSandbox}
                </button>
              )}
              {runnable.length === 1 && selectedRunnable && (
                <button type="button" className={canSignIn ? undefined : "primary"} onClick={() => startOnProfile(selectedRunnable)}>
                  {words.startOnProfile(launchLabel({ harness: selectedRunnable.harness, profileId: selectedRunnable.id }, profiles))}
                </button>
              )}
              {runnable.length > 1 && selectedRunnable && (
                <div className="sandbox-start-blocked-other">
                  <label>
                    {words.startOnOther}
                    <select value={selectedRunnable.id} onChange={(event) => setChosenProfileId(event.target.value)}>
                      {runnable.map(({ id, harness }) => (
                        <option key={id} value={id}>
                          {launchLabel({ harness, profileId: id }, profiles)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className={canSignIn ? undefined : "primary"} onClick={() => startOnProfile(selectedRunnable)}>
                    {words.startConversation}
                  </button>
                </div>
              )}
              {runnable.length === 0 && !canSignIn && <p className="workspace-sandbox-no-profile-runs">{words.noProfileRuns}</p>}
            </div>
          </>
        ) : (
          <div className="sandbox-start-blocked-ready">
            <p className="sandbox-sign-in-status" role="status">
              {t.chat.notice.sandboxSignedIn}
            </p>
            <button type="button" className="primary" onClick={startOnDefault}>
              {words.startConversation}
            </button>
          </div>
        )}
      </div>
      <div className="form-actions">
        <button type="button" className="link" onClick={openSettings}>
          {words.sandboxSettings}
        </button>
        {!signingIn && (
          <button type="button" onClick={onClose}>
            {t.shell.worktrees.cancel}
          </button>
        )}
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
  /** Installed Mirador plugins opted in for the workspace's sandbox. */
  sandboxPlugins: string[];
  /** Per-workspace plugin overrides for normal (non-sandbox) conversations in this workspace. */
  workspacePlugins?: Record<string, boolean>;
  /** The owner's questions about places the conversation's connections wait on in the sandbox, or were refused at for now. */
  networkQuestions: NetworkQuestion[];
}

export function conversationSandboxOf(
  state: Pick<AppState, "workspaces" | "rooms" | "conversations" | "roomConversations" | "heldChanges" | "sandboxesHoldingTooMany" | "sandboxSetups" | "sandboxImageFiles" | "networkQuestions">,
  { id, workspaceId, roomId, inSandbox }: Conversation,
): ConversationSandbox {
  const owner = workspaceSandbox(workspaceId);
  const workspace = state.workspaces.find((each) => each.id === workspaceId);
  const setting = workspace?.sandbox ?? NO_SANDBOX;
  const workspaceSandboxed = roomId === undefined && setting.on;
  const sandboxed = roomId === undefined && inSandbox === true;
  return {
    sandboxed,
    outside: workspaceSandboxed && !sandboxed,
    heldChanges: roomId === undefined ? state.heldChanges.filter((change) => ofSandbox(owner)(change) && change.conversationIds.includes(id)) : [],
    holdsTooMany: holdsTooMany(state.sandboxesHoldingTooMany, owner),
    setup: setupOf(state.sandboxSetups, roomId === undefined ? owner : roomSandbox(roomId)),
    imageFile: sandboxed ? imageFileOfSandbox(state, owner) : null,
    setting,
    sandboxPlugins: workspace?.sandboxPlugins ?? [],
    workspacePlugins: roomId === undefined ? (workspace?.plugins ?? {}) : undefined,
    networkQuestions: sandboxed ? state.networkQuestions.filter((question) => ofSandbox(owner)(question) && question.conversationId === id) : [],
  };
}

/** Why a conversation can't go into its workspace's sandbox or out of it by itself; null where it can. */
export function sandboxFixedBy({ sideChatOf, worktree }: Conversation, sandboxed: boolean) {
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
