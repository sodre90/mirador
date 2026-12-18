// First, so that what any module logs as it loads is stamped too.
import "./stamped-log.ts";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { serveCanvasAssets } from "./canvas/assets.ts";
import { authorityFingerprint, namesToCover, servingCertificate } from "./certificates.ts";
import { CanvasMcpEndpoints } from "./canvas/mcp.ts";
import { AppDocuments } from "./apps/documents.ts";
import { broughtAppCatalogFor, runBroughtAppTool } from "./apps/tools.ts";
import { defaultPluginsIn, installDefaultPlugins } from "./apps/default-plugins.ts";
import { commitsOf, InstalledPlugins, pluginLooksOf } from "./apps/installed-plugins.ts";
import { applyReadyUpdatesAtStart, ReadyPluginUpdates } from "./apps/ready-plugin-updates.ts";
import { loadPlugins, pluginFolders, watchViews } from "./apps/plugins.ts";
import { NO_CANVAS_PLUGINS } from "./canvas/guidance.ts";
import { CanvasPlugins } from "./canvas/plugins.ts";
import { APP_TOOLS, PLUGIN_LOAD_TOOL, USE_TOOL_TOOL } from "./canvas/tool-names.ts";
import { PluginSettingsStore } from "./plugin-settings.ts";
import { officialPluginInstaller, PluginCatalog, revokedWhileRunning } from "./plugin-catalog.ts";
import { CanvasService } from "./canvas/service.ts";
import { restoreCanvas } from "./canvas/canvas-calls.ts";
import { DAY_MS, workingCopyIdOf, type AskItem, type Profile } from "../shared/model.ts";
import { agentLogsDirectory, loadConfig } from "./config.ts";
import { keepWarmAskWaitMs } from "./prompt-cache-keep-alive.ts";
import { ConversationService } from "./conversations.ts";
import { DeviceService } from "./devices.ts";
import { ownerKey } from "./person-keys.ts";
import { JoinRequestService } from "./join-requests.ts";
import { MachineRelays } from "./machine-relays.ts";
import { forgetMachine, forgetSignInAt, leftEveryRoomAt } from "./machine-sign-in.ts";
import { MachineTunnels } from "./machine-tunnels.ts";
import { MachineWatch } from "./machine-watch.ts";
import { BroughtAgents, broughtAgentsFolder } from "./brought-agents.ts";
import { ownPageOrigins } from "./addresses.ts";
import { ConversationSearch } from "./search.ts";
import { signedInWith } from "./sign-in.ts";
import { SignInCodes, signInLink } from "./sign-in-codes.ts";
import { Hub } from "./hub.ts";
import { DroppedFiles } from "./dropped-files.ts";
import { ImageStore } from "./images.ts";
import { Voice } from "./voice/voice.ts";
import { engineSources } from "./voice/engine/catalog.ts";
import { VoiceEngineInstaller } from "./voice/engine/installer.ts";
import { VoiceEngineServers } from "./voice/engine/servers.ts";
import { VoiceEngine } from "./voice/engine/engine.ts";
import { MUTED_LIST_FILE, NotifierMute } from "./notifier.ts";
import { agentEnvironment } from "./acp/environment.ts";
import { installedHarnesses } from "./acp/harnesses.ts";
import { basicEnvironment } from "../shared/room-agent-setup.ts";
import { giveEveryWorkspaceAProfile, moveProfilelessOntoProfiles, ProfileService } from "./profiles.ts";
import { RoomService } from "./rooms.ts";
import { RoomGifService, RoomGifStore } from "./room-gifs.ts";
import { RoomImageStore } from "./room-images.ts";
import { RoomEmojiStore } from "./room-emojis.ts";
import { RoomQuestions } from "./room-questions.ts";
import { RoomReadingService } from "./room-reading.ts";
import { applyConfigFile } from "./settings-file/config-file.ts";
import { SettingsImport } from "./settings-file/import-settings.ts";
import { HostRestart, relaunch, stoppedWithinTimeout, takeRelaunchEnvironment, takeTurnsStoppedForRestart } from "./restart.ts";
import { DesktopAppCheck } from "./desktop-app-check.ts";
import { switchOf, type PluginUpdate } from "../shared/apps.ts";
import { englishProblem } from "../shared/host-problems.ts";
import type { ConfigFileStatus } from "../shared/settings-file.ts";
import { imageSandboxRunsOn, imageSetupOf, reachWhenActive, type SandboxEngines, type SandboxOwner } from "../shared/sandbox.ts";
import { Lookout } from "./lookout.ts";
import { NewerVersionWatcher, newerVersionLookup, pullCheckout } from "./newer-version.ts";
import { desktopAppCode } from "../shared/desktop-app-code.ts";
import { SandboxImageFiles } from "./sandbox-image-files.ts";
import { readSandboxFile } from "./sandbox/sandbox-file-read.ts";
import { startServer } from "./server.ts";
import { BUILT_IN_BROKER, BUILT_IN_BROWSERS, PeerToPeer, peerToPeerSettings, peerToPeerUnlessBuiltInFails } from "./p2p/service.ts";
import { dialProgram } from "./p2p/dial.ts";
import { downloadedSidecar } from "./p2p/sidecar-download.ts";
import { PageRebuilds } from "./page-rebuilds.ts";
import { SourceWatcher } from "./source-watcher.ts";
import { StatuslineService } from "./statusline.ts";
import { SystemNotifications } from "./system-notifications.ts";
import { PushNotifications } from "./push-notifications.ts";
import { Store } from "./store.ts";
import { TerminalSessionWatcher } from "./terminal-sessions.ts";
import { TerminalService } from "./terminals.ts";
import { KeepAwakeHold } from "./keep-awake.ts";
import { keepDataFolderToHostAccount } from "./windows-folder-access.ts";
import { stopIgnoringCtrlC } from "./windows-processes.ts";
import { askFormOnCanvas } from "./acp/elicitation.ts";
import { conversationCanvasToken } from "./canvas-token.ts";
import { currentPath } from "./current-path.ts";
import { homedir } from "node:os";
import { agentToolsOf } from "./sandbox/agent-version.ts";
import { computersOwnOnLinux } from "./sandbox/podman.ts";
import { appleEnginesHere, linuxEnginesHere } from "./sandbox/engines.ts";
import { belongsToSandbox, sandboxActive, Sandboxes } from "./sandbox/sandboxes.ts";
import { SandboxNetworkLog } from "./sandbox/network-log.ts";
import { heldForSandbox, NetworkQuestions, type SandboxMembers } from "./sandbox/network-questions.ts";
import { ALSO_REACHES_MOST } from "../shared/sandbox-places.ts";
import type { SandboxControl } from "./sandbox/sandbox-control.ts";
import { WorkspaceSandboxes } from "./workspace-sandbox.ts";
import { otherSandboxesOf, SandboxFolderService } from "./sandbox-folders.ts";

if (process.platform === "win32") stopIgnoringCtrlC();
const config = loadConfig();
if (process.platform === "win32") keepDataFolderToHostAccount(config.dataDir);
const relaunchHow = takeRelaunchEnvironment(process.env, process.platform, typeof process.execve === "function");
const { network } = config.reachability;
const certificate = network && servingCertificate(config.dataDir, namesToCover(config.publicOrigin && new URL(config.publicOrigin).hostname), network.ownCertificate);
const store = new Store(config.databasePath);
moveProfilelessOntoProfiles(store, installedHarnesses(store.claudeProgramSetting()));
giveEveryWorkspaceAProfile(store);
store.rememberPublicAddress(config.publicOrigin ? { origin: config.publicOrigin, canvasOrigin: config.canvasAssetsOrigin } : null);
const ownAuthorityFingerprint = certificate?.authority ? authorityFingerprint(certificate.authority) : null;
store.rememberAuthorityFingerprint(ownAuthorityFingerprint);
store.forgetExpiredDeletedCanvases();
const forgettingDeletedCanvases = setInterval(() => store.forgetExpiredDeletedCanvases(), DAY_MS);
const hub = new Hub();
const images = new ImageStore(join(config.dataDir, "images"));
const roomGifStore = new RoomGifStore(join(config.dataDir, "room-gifs"));
const roomImageStore = new RoomImageStore(join(config.dataDir, "room-images"));
const roomEmojiStore = new RoomEmojiStore(join(config.dataDir, "room-emojis"));
const roomGifs = new RoomGifService(roomGifStore, store, {
  klipyApiUrl: config.klipyApiUrl,
  giphyApiUrl: config.giphyApiUrl,
  klipyApiKey: config.klipyApiKey,
  giphyApiKey: config.giphyApiKey,
  allowLoopbackGifUrls: config.allowLoopbackGifUrls,
});
const droppedFiles = new DroppedFiles(join(config.dataDir, "dropped-files"));
const pushes = new PushNotifications(store, { grantRelay: config.pushGrantRelay });
const notifications = new SystemNotifications(store, hub, pushes);
const notifierMute = new NotifierMute(config.notifierDir, join(config.dataDir, MUTED_LIST_FILE));
notifierMute.unmuteSessionsOfEarlierRuns();
const sourceDir = dirname(import.meta.dir);
const pluginsFolder = join(config.dataDir, "plugins");
const loadedPluginNames = new Set<string>();
const catalog = new PluginCatalog(store, config.pluginCatalogUrl, (name) => loadedPluginNames.has(name) || existsSync(join(pluginsFolder, name)));
const defaultPlugins = config.defaultPluginsFile ? await defaultPluginsIn(config.defaultPluginsFile) : [];
if (defaultPlugins.length > 0) {
  const defaultsInstaller = new InstalledPlugins(pluginsFolder, []);
  defaultsInstaller.refusesRevokedFrom(catalog);
  await installDefaultPlugins(defaultPlugins, defaultsInstaller, store);
}
const officialDefaults = () => defaultPlugins.map(({ name, repo, previousRepos, tag, commit }) => ({ name, repo, previousRepos, release: tag.replace(/^v/, ""), commit }));
const officialPlugins = () => [...catalog.all, ...officialDefaults()];
const latestOfficialPlugins = () => [...catalog.latest, ...officialDefaults()];
const pluginsUpdatedAtStart = await applyReadyUpdatesAtStart(pluginsFolder, store, sourceDir, catalog, officialPlugins(), {
  latestOfficial: latestOfficialPlugins(),
});
const pluginCommitsAtStart = await commitsOf(pluginFolders(pluginsFolder));
const loadedPlugins = await loadPlugins(pluginsFolder, (folder) => catalog.revocationOf(pluginCommitsAtStart.get(folder) ?? null));
for (const { folder, message } of loadedPlugins.problems) console.warn(`The plugin in ${folder} didn't load: ${message}`);
const canvasPlugins = new CanvasPlugins(store, hub, loadedPlugins.canvases);
for (const { manifest } of [...loadedPlugins.canvases, ...loadedPlugins.apps]) loadedPluginNames.add(manifest.name);
const revokedPluginsRunning = () => revokedWhileRunning([...loadedPlugins.canvases, ...loadedPlugins.apps], pluginCommitsAtStart, catalog);
catalog.tellsRevocationsTo(() => hub.broadcast({ type: "plugins.revoked-running", plugins: revokedPluginsRunning() }));
void catalog.refresh();
canvasPlugins.offersFrom(catalog);
const pluginLooks = await pluginLooksOf([...loadedPlugins.canvases, ...loadedPlugins.apps]);
const pluginSettings = new PluginSettingsStore(
  store,
  [...loadedPlugins.canvases, ...loadedPlugins.apps].map(({ manifest }) => manifest),
  canvasPlugins.checkingProfiles(),
  canvasPlugins.describingSettings(),
);
let broughtAgentsRef: BroughtAgents | null = null;
const conversations = new ConversationService(store, hub, config, notifierMute, images, droppedFiles, notifications, (conversationId) => {
  const brought = broughtAgentsRef?.pluginCatalogFor(conversationId);
  if (brought) return { ...NO_CANVAS_PLUGINS, instructions: brought.instructions, toolNames: brought.tools.map(({ name }) => name) };
  return canvasPlugins.guidanceFor(conversationId);
});
canvasPlugins.notifiesWith((workspace, said) => notifications.fromPlugin(workspace, said));
canvasPlugins.sendsPromptsWith((conversationId, text, { afterTurn, fromPlugin }) => conversations.send(conversationId, text, [], { afterTurn, fromPlugin }));
canvasPlugins.startsConversationsWith((callerId, plugin, profileName, prompt, title, choices, worktree) =>
  !worktree
    ? conversations.startBeside(callerId, plugin, profileName, prompt, title, choices)
    : conversations.startInOwnWorktree(callerId, plugin, profileName, prompt, title, choices, worktree === "own" ? undefined : worktree.from),
);
canvasPlugins.stopsConversationsWith((callerId, plugin, conversationId) => conversations.stopStarted(callerId, plugin, conversationId));
canvasPlugins.deletesConversationsWith((callerId, plugin, conversationId) => conversations.deleteStarted(callerId, plugin, conversationId));
canvasPlugins.promptsStartedWith((callerId, plugin, pluginTitle, conversationId, text) => conversations.promptStarted(callerId, plugin, pluginTitle, conversationId, text));
canvasPlugins.readsUsageWith((callerId, plugin, conversationId) => conversations.usageOf(callerId, plugin, conversationId));
canvasPlugins.readsModelRequestsWith((conversationId, since) => conversations.modelRequestsOf(conversationId, since));
canvasPlugins.readsPlanQuotasWith((profileId, now) => conversations.allPlanQuotasOfProfile(profileId, now));
canvasPlugins.readsSubagentUsageWith((conversationId, toolCallIds) => conversations.subagentUsage(conversationId, toolCallIds));
canvasPlugins.checksAgentCommandWith((conversationId, command) => conversations.agentHasCommand(conversationId, command));
canvasPlugins.startsWorkspaceConversationsWith((workspaceId, pluginTitle, start, ownedBy) => conversations.startForPlugin(workspaceId, pluginTitle, start, ownedBy));
canvasPlugins.bringsUpConversationsWith((workspaceId, plugin, conversationId) => conversations.bringUpForPlugin(workspaceId, plugin, conversationId));
canvasPlugins.asksProfileChoicesWith((profileId) => conversations.profileChoicesForPlugin(profileId));
canvasPlugins.knowsProfileChoicesWith((profileId) => conversations.lastKnownProfileChoices(profileId));
conversations.hearProfileChoicesWith(() => canvasPlugins.profilesChanged());
conversations.hearRepliesWith(
  (started, startedBy, reply) => canvasPlugins.replied(started, startedBy, reply),
  (plugin) => canvasPlugins.tellsItsCaller(plugin),
);
conversations.hearActivityWith((conversationId, activity) => {
  canvasPlugins.activity(conversationId, activity);
  if (activity.kind === "turn-ended") canvas.turnEnded(conversationId);
  const conversation = activity.kind === "turn-ended" ? store.findConversation(conversationId) : undefined;
  if (conversation) apps.filesMayHaveChanged(workingCopyIdOf(conversation));
});
const canvasAssetsOrigins = [
  ...new Set([
    config.canvasAssetsOrigin,
    `http://127.0.0.1:${config.canvasAssetsPort}`,
    ...(network && certificate ? certificate.names.map((name) => `https://${name}:${network.canvasPort}`) : []),
  ]),
];
const canvas = new CanvasService(store, hub, conversations, notifications, canvasAssetsOrigins);
conversations.askFormsWith((conversationId, request, signal) => askFormOnCanvas(canvas, conversationId, request, signal, { asksSecrets: !store.findConversation(conversationId)?.roomId }));
conversations.withdrawsQuestionsWith((conversationId) => canvas.withdrawWaitingAsks(conversationId));
conversations.seesAnswersAwaitedWith((itemId) => canvas.hasWaiter(itemId));
conversations.closesQuestionsWrittenPastWith((conversationId) => canvas.closeAsksWrittenPast(conversationId));
conversations.hearFinishedToolCallsWith((conversationId, toolCallId, ending) => canvas.toolCallFinished(conversationId, toolCallId, ending));
conversations.restoresCanvasWith((conversationId, source, readHistory) => restoreCanvas(conversationId, source, readHistory, store, canvas, canvasPlugins));
// The checklist plugin's note about the user's ticks came before the page errors when the checklist was Mirador's own.
conversations.hearCanvasNotesFrom((conversationId, from) => [...canvasPlugins.notesForAgent(conversationId, from), ...canvas.notesForAgent(conversationId)]);
conversations.hearClassifierNotesFrom((conversationId, toolUseId) => canvas.takeClassifierNote(conversationId, toolUseId));
const plugins = new InstalledPlugins(pluginsFolder, loadedPlugins.problems, loadedPlugins.canvases);
const readyPluginUpdates = new ReadyPluginUpdates(pluginsFolder, plugins, store, officialPlugins, {
  changed: () => hub.announcePluginUpdates(readyPluginUpdates.marked(pluginUpdates.current ?? [])),
  latestOfficial: latestOfficialPlugins,
});
readyPluginUpdates.refusesRevokedFrom(catalog);
plugins.decidesUpdatesByItselfWith(readyPluginUpdates.updatesByItself);
plugins.followsPinsWith(readyPluginUpdates.pins);
plugins.refusesRevokedFrom(catalog);
await readyPluginUpdates.started(pluginsUpdatedAtStart, loadedPlugins.problems);
canvas.installsPluginsWith(officialPluginInstaller(catalog, plugins, (listed) => hub.broadcast(listed)));
const apps = new AppDocuments(store, loadedPlugins.apps, {
  openAppsChanged: (openApps) => hub.broadcast({ type: "apps.open", openApps }),
  stateChanged: (state) => hub.publishAppState(state),
});
canvasPlugins.enableableAppsFrom(
  (conversationId) => apps.enableableFor(conversationId),
  () => apps.enableableByDefault(),
);
conversations.hearWorktreeRemovalsWith((folderId) => apps.forgetFolder(folderId));
await apps.reopenAll();
const stopWatchingViews = watchViews(loadedPlugins, () =>
  hub.broadcast({ type: "plugins.views", installedApps: apps.installed(), canvasViews: canvasPlugins.viewPaths() }),
);
const rooms = new RoomService(
  store,
  hub,
  conversations,
  notifications,
  config.dataDir,
  () => basicEnvironment(agentEnvironment()),
  undefined,
  undefined,
  undefined,
  undefined,
  config.canvasAssetsOrigin,
);
rooms.withGifs(roomGifStore);
rooms.withImages(roomImageStore, images);
rooms.withEmojis(roomEmojiStore);
rooms.readsConversationSpendWith((conversationId, since) => canvasPlugins.conversationSpend(conversationId, since));
canvasPlugins.sendsRoomPromptsWith((roomId, personId, profileId, answeringMessageId, text) => void rooms.writeFromPlugin(roomId, personId, profileId, answeringMessageId, text));
canvasPlugins.approvesHostActionsWith((conversationId, request) => rooms.approveHostAction(conversationId, request));
rooms.withdrawsQuestionsWith((conversationId) => canvas.withdrawWaitingAsks(conversationId));
conversations.followsRoomRulesOf(rooms);
const roomQuestions = new RoomQuestions(
  store,
  hub,
  canvas,
  undefined,
  (roomId, agentId, itemId, chosen, answers, authorId, answerer) => rooms.deliverBroughtAskAnswer(roomId, agentId, itemId, chosen, answers, authorId, answerer),
  (roomId, agentId, itemId) => rooms.withdrawBroughtAsk(roomId, agentId, itemId),
);
const roomReading = new RoomReadingService(store, hub, notifications);
rooms.hearPostsWith((message, newlyTagged, by) => {
  roomReading.posted(message, newlyTagged, by);
  if (message.answers !== undefined && "profileId" in message.author) {
    canvasPlugins.roomAnswered(message.roomId, {
      roomId: message.roomId,
      messageId: message.answers,
      answerId: message.id,
      agentId: message.author.profileId,
      ended: message.ended ?? "finished",
      at: message.at,
    });
  }
});
rooms.hearRoomChangedWith((roomId) => canvasPlugins.roomChanged(roomId));
canvasPlugins.postsInRoomsWith((roomId, pluginTitle, post) => {
  const posted = rooms.postFromPlugin(roomId, pluginTitle, post);
  return { id: posted.id, roomId: posted.roomId, at: posted.at };
});
rooms.hearWaitingWith((roomId, approvals, tasks, workspace) => roomReading.waitingChanged(roomId, approvals, tasks, workspace));
roomReading.countsWaitingWith((roomId) => rooms.countWaiting(roomId));
const roomQuestionChanged = (roomId: string, item: AskItem, startsWaiting: boolean) => {
  const room = store.findRoom(roomId);
  if (!room) return;
  roomQuestions.changed(room, item);
  roomReading.questionChanged(room, item, startsWaiting);
};
canvas.hearRoomQuestionsWith(roomQuestionChanged);
rooms.hearBroughtQuestionsWith(roomQuestionChanged);
const mcp = new CanvasMcpEndpoints({
  canvas,
  conversations,
  assetsOrigin: config.canvasAssetsOrigin,
  apps,
  canvasPlugins,
  catalog,
  store,
  rooms,
  roomsWorkspaces: { callInWorkspace: (conversationId, call, signal) => broughtAgents.callInWorkspace(conversationId, call, signal) },
  broughtCanvas: {
    forwardShow: (conversationId, item) => broughtAgents.forwardShow(conversationId, item),
    forwardAsk: (conversationId, item) => broughtAgents.forwardAsk(conversationId, item),
  },
  broughtPlugins: {
    pluginCatalogFor: (conversationId) => broughtAgents.pluginCatalogFor(conversationId),
    callRoomPlugin: (conversationId, tool, args, signal) => broughtAgents.callRoomPlugin(conversationId, tool, args, signal),
  },
  approveHostAction: (conversationId, request) => rooms.approveHostAction(conversationId, request),
  antigravityAskWaitMs: config.antigravityAskWaitMs,
  deepseekAskWaitMs: config.deepseekAskWaitMs,
  keepWarmAskWaitMs: keepWarmAskWaitMs(config.keepWarmEveryMs),
});
rooms.proxiesPluginsWith({
  catalogFor: (roomPlugins) => {
    const canvasCatalog = canvasPlugins.broughtCatalogFor(roomPlugins);
    const appCatalog = broughtAppCatalogFor(apps, roomPlugins, (app) => catalog.all.find(({ name }) => name === app)?.tagline ?? null);
    return { tools: [...canvasCatalog.tools, ...appCatalog.tools], instructions: [...canvasCatalog.instructions, ...appCatalog.instructions] };
  },
  isReadOnlyTool: (tool, args) => tool === "app_state" || tool === PLUGIN_LOAD_TOOL || (tool === USE_TOOL_TOOL && args.input === undefined),
  describeCall: (roomId, agentId, tool, args) => {
    if (tool === "app_open") {
      const app = typeof args.app === "string" ? args.app : "app";
      const file = typeof args.file === "string" ? args.file : "";
      return { title: `Open ${app} on ${file || "a file"}`, detail: file || null, allowanceKey: `brought:app_open:${app}:${file}` };
    }
    if (tool === "apply") {
      const app = typeof args.app === "string" ? args.app : "app";
      return { title: `Apply change to ${app}`, detail: JSON.stringify(args.op ?? {}).slice(0, 140), allowanceKey: `brought:apply:${app}` };
    }
    if (tool === "app_run") {
      const task = typeof args.task === "string" ? args.task : "";
      const app = typeof args.app === "string" ? args.app : undefined;
      try {
        const target = apps.describeTaskForApproval(`${roomId}/${agentId}`, app, task);
        return { title: `Run ${target.appTitle} task “${target.taskTitle}”`, detail: `${target.app}:${task} on ${target.file}`, allowanceKey: `brought:app_run:${target.app}:${task}` };
      } catch {
        return { title: `Run app task “${task}”`, detail: app ? `${app}:${task}` : task, allowanceKey: `brought:app_run:${app ?? ""}:${task}` };
      }
    }
    const targetTool = tool === USE_TOOL_TOOL && typeof args.tool === "string" ? args.tool : tool;
    const preview = JSON.stringify(tool === USE_TOOL_TOOL ? (args.input ?? {}) : args).slice(0, 140);
    return { title: `Run plugin tool “${targetTool}”`, detail: preview === "{}" ? null : preview, allowanceKey: `brought:plugin:${targetTool}` };
  },
  run: (roomId, agentId, answeringMessageId, tool, args, signal) =>
    APP_TOOLS.includes(tool)
      ? runBroughtAppTool(apps, roomId, agentId, tool, args)
      : canvasPlugins.runBroughtTool(roomId, agentId, answeringMessageId, tool, args, signal),
  forgetAgent: (roomId, agentId) => apps.forgetBroughtAgent(roomId, agentId),
});
rooms.hearPluginsChangedWith((roomId, removed) => {
  if (removed.length > 0) {
    apps.forgetRoomApps(roomId, removed);
    apps.revokeRoomMedia(roomId);
  }
  canvasPlugins.roomPluginsChanged(roomId);
  mcp.toolsChangedForRoom(roomId);
});
const sandboxSettingOf = (owner: SandboxOwner) => (owner.kind === "room" ? store.findRoom(owner.id) : store.findWorkspace(owner.id))?.sandbox;
const activeSandboxSettingOf = (owner: SandboxOwner) => {
  const setting = sandboxSettingOf(owner);
  return setting && sandboxActive(store, owner) ? { ...setting, on: true } : undefined;
};
const sandboxImageFiles = new SandboxImageFiles(store, hub, readSandboxFile, (owner) =>
  owner.kind === "room" ? rooms.sandboxImageChanged(owner.id) : workspaceSandboxes.sandboxImageChanged(owner.id),
);
const onLinux = process.platform === "linux";
const enginesHere = onLinux
  ? linuxEnginesHere(config.sandboxContainer, store.sandboxEngineSetting(), currentPath() ?? "", { selinuxEnforce: config.selinuxEnforceFile, kvm: config.kvmDevice })
  : appleEnginesHere(config.sandboxContainer, currentPath() ?? "");
const sandboxEnginesNow = (): SandboxEngines => ({ ...enginesHere.engines(), chosen: store.sandboxEngineSetting() });
const belongsToSandboxOf = (owner: SandboxOwner, conversationId: string) => {
  const conversation = store.findConversation(conversationId);
  return conversation !== undefined && belongsToSandbox(conversation, owner);
};
const broughtIntoSandboxOf = (owner: SandboxOwner, agentId: string) =>
  owner.kind === "room" && (store.findRoom(owner.id)?.agents ?? []).some((agent) => agent.profileId === agentId && agent.brought);
const sandboxMembers: SandboxMembers = { belongs: belongsToSandboxOf, broughtInto: broughtIntoSandboxOf };
const sandboxNetworkLog = new SandboxNetworkLog(store, sandboxMembers, (owner, conversationIds) => hub.broadcast({ type: "sandbox.network-written", owner, conversationIds }));
const networkQuestions = new NetworkQuestions({
  allow: (owner, place) => {
    const setting = activeSandboxSettingOf(owner);
    if (!setting || setting.alsoReaches.length >= ALSO_REACHES_MOST) return false;
    const alsoReaches = [...setting.alsoReaches, place];
    if (owner.kind === "room") rooms.setSandboxAlsoReaches(owner.id, alsoReaches);
    else workspaceSandboxes.setAlsoReaches(owner.id, alsoReaches);
    return true;
  },
  changed: (questions, conversationIds) => {
    hub.broadcast({ type: "sandbox.network-questions", questions });
    conversations.republishAll(conversationIds);
  },
  asked: ({ owner, conversationId, place }) => {
    const reason = { kind: "permission", ask: { kind: "network", place } } as const;
    if (conversationId !== null) return notifications.notify(conversationId, reason);
    const room = owner.kind === "room" ? store.findRoom(owner.id) : undefined;
    if (room) notifications.roomTaskHeld(room, reason);
  },
}, Date.now, config.networkHoldMs);
const sandboxes = new Sandboxes(enginesHere.launcher, {
  dataDir: config.dataDir,
  places: {
    home: homedir(),
    dataDir: config.dataDir,
    checkout: sourceDir,
    get computersOwn() {
      return onLinux ? computersOwnOnLinux(homedir(), enginesHere.storage()) : [];
    },
  },
  workspaceOf: (owner) => store.findWorkspace(owner.kind === "room" ? (store.findRoom(owner.id)?.workspaceId ?? "") : owner.id)?.path ?? null,
  canvasOf: (owner) => ({
    belongs: (conversationId) => belongsToSandboxOf(owner, conversationId),
    tokenOf: (conversationId) => conversationCanvasToken(config.mcpToken, conversationId),
    handle: (conversationId, request) => mcp.handleFromSandbox(conversationId, request),
  }),
  atWork: (owner) => {
    const working =
      owner.kind === "room"
        ? (store.findRoom(owner.id)?.agents ?? []).filter(({ answering, brought }) => answering !== null && !brought).map(({ profileId, conversationId }) => ({ profileId, id: conversationId }))
        : store.listConversations().filter((conversation) => belongsToSandbox(conversation, owner) && conversations.isAtWork(conversation.id));
    return {
      agents: [...new Set(working.flatMap(({ profileId }) => profileId ?? []))],
      conversationIds: working.flatMap(({ id }) => id ?? []),
    };
  },
  setupChanged: (owner, setup) => hub.broadcast({ type: "sandbox.setup", owner, setup }),
  baseImageOf: (owner) => imageSandboxRunsOn(sandboxImageFiles.imageOf(owner) ?? undefined, store.sandboxBaseImageSetting()),
  imageSetupOf: (owner) => {
    const image = sandboxImageFiles.imageOf(owner);
    return image ? imageSetupOf(image) : null;
  },
  lookAtImageFile: (owner) => sandboxImageFiles.lookAtFileOf(owner),
  heldChanged: (owner, changes, full) => hub.broadcast({ type: "sandbox.held-changes", owner, changes, full }),
  foldersOf: (owner) => store.sandboxFoldersOf(owner),
  reachOf: (owner) => reachWhenActive(sandboxSettingOf(owner), sandboxActive(store, owner)),
  keepsCachesOf: (owner) => sandboxSettingOf(owner)?.keepsCaches === true,
  networkWatchOf: (owner, broughtAgent) => ({
    ...sandboxNetworkLog.watchOf(owner, broughtAgent),
    held: (asked, refusal, place) => heldForSandbox(networkQuestions, owner, broughtAgent, asked, refusal, place, sandboxMembers),
  }),
  otherSandboxes: (owner) => otherSandboxesOf(store, owner),
  agentsVmChanged: (owner) => sandboxFolders.vmChanged(owner),
  runtimeChanged: () => hub.broadcast({ type: "settings.sandbox-engines", sandboxEngines: sandboxEnginesNow() }),
});
const sandboxFolders = new SandboxFolderService(store, hub, conversations, sandboxes);
conversations.startsSandboxedAgentsIn(sandboxes);
const sandboxControl: SandboxControl = {
  availability: () => sandboxes.availability(),
  availabilityNow: () => sandboxes.availabilityNow(),
  prepare: (owner, profiles) =>
    void agentToolsOf(profiles, store.claudeProgramSetting()).then((agents) => (agents.length > 0 ? agents : [null]).forEach((agent) => sandboxes.prepareInBackground(owner, agent))),
  answerHeldChange: (owner, changeId, answer) => sandboxes.answerHeldChange(owner, changeId, answer),
  workspaceRefusal: (workspace, turningOn) => sandboxes.workspaceRefusal(workspace, turningOn),
  launchForBrought: (call) => sandboxes.launchForBrought(call),
  stopBrought: (owner, agentId) => sandboxes.stopBrought(owner, agentId),
  turnEnded: (owner) => sandboxes.turnEnded(owner),
  networkChanged: (owner) => {
    sandboxes.networkChanged(owner);
    networkQuestions.reachChanged(owner, activeSandboxSettingOf(owner));
  },
  ownerLeft: (owner) => {
    networkQuestions.reachChanged(owner, undefined);
    if (owner.kind === "room") terminals.conversationsLeftSandbox(conversationIdsOfRoom(owner.id));
    return sandboxes.ownerLeft(owner);
  },
  conversationsLeft: (conversationIds) => networkQuestions.conversationsLeft(conversationIds),
  broughtAgentLeft: (owner, agentId) => networkQuestions.broughtAgentLeft(owner, agentId),
  ownerGone: (owner) => {
    sandboxFolders.ownerGone(owner);
    networkQuestions.reachChanged(owner, undefined);
    return sandboxes.ownerGone(owner);
  },
};
rooms.keepsSandboxesWith(sandboxControl);
const terminals = new TerminalService(hub, store);
terminals.startsSandboxShellsWith((shell) => sandboxes.shell(shell));
const conversationIdsOfRoom = (roomId: string) => store.listConversations().flatMap((conversation) => (conversation.roomId === roomId ? [conversation.id] : []));
const workspaceSandboxes = new WorkspaceSandboxes(store, hub, conversations, terminals);
workspaceSandboxes.keepsSandboxesWith(sandboxControl);
conversations.waitsForWorkspaceSandboxWith((workspaceId) => workspaceSandboxes.whenSaved(workspaceId));
workspaceSandboxes.hearPluginsChangedWith((workspaceId, removed) => {
  if (removed.length > 0) apps.forgetWorkspaceSandboxApps(workspaceId, removed);
  mcp.toolsChangedForWorkspaceSandbox(workspaceId);
});
sandboxImageFiles.lookAtEvery();
void sandboxes
  .reapLeftovers()
  .then(async () => sandboxes.removeToolsNoneUses(await agentToolsOf(store.listProfiles(), store.claudeProgramSetting())))
  .catch((error: unknown) => console.error("removing the sandboxes a previous run left failed:", error));
const appViewCode = (pathname: string) => apps.viewCode(pathname) ?? canvasPlugins.viewCode(pathname);
const appMediaFile = (pathname: string) => apps.mediaFile(pathname);
const assetsServer = serveCanvasAssets(config.canvasAssetsPort, { knownOrigins: canvasAssetsOrigins, appViewCode, appMediaFile });
const networkAssetsServer = network && certificate && serveCanvasAssets(network.canvasPort, { certificate, knownOrigins: canvasAssetsOrigins, appViewCode, appMediaFile });
const profiles = new ProfileService(store, hub, conversations, pluginSettings.shownProfileSettings(), (plugin) => {
  const pluginSwitch = switchOf(pluginSettings.all().find((each) => each.plugin === plugin)?.profileSettings);
  const givesConversations = canvasPlugins.conversationPlugins().some((each) => each.plugin === plugin && each.scope !== "workspace");
  return pluginSwitch || givesConversations ? { pluginSwitch } : undefined;
});
profiles.whenProfilesChange(() => {
  canvasPlugins.profilesChanged();
  mcp.forgetDeletedOpencodeProfiles();
});
profiles.whenSavedOver((previous, saved) => {
  const toolsOf = (profile: Profile) => [...canvasPlugins.pluginsOffFor(profile), "|", ...canvasPlugins.directToolsForProfile(profile)].join("\n");
  if (toolsOf(previous) !== toolsOf(saved)) mcp.toolsChangedForProfile(saved.id);
});
const statusline = new StatuslineService(store, conversations, canvasPlugins, config.runsUserStatusLine);
const restart = new HostRestart(hub, conversations, config.dataDir, stopServices, relaunchHow && (() => relaunch(relaunchHow)));
const desktopApp = new DesktopAppCheck(
  () => desktopAppCode(join(sourceDir, "desktop")),
  (outdated) => hub.broadcast({ type: "desktop-app.outdated", outdated }),
);
const newerVersion = new NewerVersionWatcher(newerVersionLookup(sourceDir, config.latestReleaseUrl), (found) => hub.announceNewerVersion(found));
// Prepared after every look, not only when what was found changed, so a clone that failed is tried again. Each fetching look
// reads the catalog first, so an official plugin updates to the release it pins now.
const pluginUpdates = new Lookout(
  async (fetching, last: PluginUpdate[] | null) => {
    if (fetching) await catalog.refresh();
    const { found, checked } = await plugins.findUpdates(last);
    void readyPluginUpdates.prepare(found, { checked, catalogRefreshed: catalog.refreshed });
    return found;
  },
  (found) => hub.announcePluginUpdates(readyPluginUpdates.marked(found ?? [])),
);
catalog.tellsChangesTo(() => pluginUpdates.recount());
const devices = new DeviceService(store);
const ownersKey = ownerKey(config.dataDir);
const joinRequests = new JoinRequestService(store, devices, ownAuthorityFingerprint);
const signInCodes = new SignInCodes(store);
const p2pSettings = peerToPeerSettings(process.env, { sidecar: downloadedSidecar(config.dataDir), broker: BUILT_IN_BROKER, browsers: BUILT_IN_BROWSERS });
const p2p = p2pSettings && peerToPeerUnlessBuiltInFails(process.env, () => new PeerToPeer({ ...p2pSettings, canvasAssetsPort: config.canvasAssetsPort }, join(config.dataDir, "p2p"), store));
const search = new ConversationSearch(store);
const signedIn = signedInWith(config.browserToken, devices, store.ownerId());
const tunnels = new MachineTunnels(store, join(config.dataDir, "machine-tunnels"), dialProgram(process.env, downloadedSidecar(config.dataDir)), config.relayPorts);
const watch = new MachineWatch(
  store,
  { id: store.hostId(), origins: ownPageOrigins(config, certificate) },
  (status) => hub.broadcast({ type: "machine.status", status }),
  () => hub.broadcast({ type: "machines.changed", machines: store.listMachines() }),
  (notification) => hub.notifyThisComputer(notification),
  (notification) => notifications.passOnFromJoinedRoom(notification),
  machineSignedOut,
  tunnels,
);
const broughtAgents = new BroughtAgents(store, hub, watch, conversations, notifications, broughtAgentsFolder(config.dataDir), undefined, undefined, canvasAssetsOrigins);
broughtAgentsRef = broughtAgents;
broughtAgents.hearPluginToolsChangedWith((conversationId) => mcp.toolsChangedForConversation(conversationId));
broughtAgents.answersCanvasWith(canvas);
canvas.hearAskCancelledWith((conversationId, itemId) => broughtAgents.cancelAsk(conversationId, itemId));
watch.hearRoomMachinesWith({
  opened: (machineId) => broughtAgents.connected(machineId),
  closed: (machineId) => broughtAgents.disconnected(machineId),
  heard: (machineId, message) => broughtAgents.heard(machineId, message),
});
conversations.followsBroughtTasksOf(broughtAgents);
conversations.followsNetworkAsksOf(networkQuestions);
conversations.hearTurnsWith({
  turnStarted: (conversationId, turnSeq) => {
    rooms.turnStarted(conversationId, turnSeq);
    broughtAgents.turnStarted(conversationId, turnSeq);
  },
  turnEnded: (conversationId, turnSeq) => {
    rooms.turnEnded(conversationId, turnSeq);
    broughtAgents.turnEnded(conversationId, turnSeq);
  },
  turnLost: (conversationId, cutShortByCrash) => rooms.settleLost(conversationId, cutShortByCrash),
  eventAppended: (conversationId, event) => broughtAgents.eventAppended(conversationId, event),
  backgroundChanged: (conversationId, background) => {
    rooms.backgroundChanged(conversationId, background);
    broughtAgents.backgroundChanged(conversationId, background);
  },
});
const relays = new MachineRelays(
  store,
  config.relayPorts,
  `http://127.0.0.1:${config.canvasAssetsPort}`,
  join(config.dataDir, "relay-cache"),
  [config.appOrigin, `http://localhost:${config.port}`],
  (request, fromThisComputer) => signedIn(request, fromThisComputer)?.isOwner === true,
  (machineId) => {
    hub.broadcast({ type: "machines.changed", machines: store.listMachines() });
    watch.start(machineId);
  },
  machineSignedOut,
  ownersKey,
  tunnels,
);
relays.hearPersonWritesWith((machineId, write) => broughtAgents.wroteInRoom(machineId, write));
broughtAgents.readsRoomImagesWith((machineId, path) => relays.fetchAsPerson(machineId, path), images);
tunnels.startAll();
relays.startAll();
watch.startAll();
const voiceDir = join(config.dataDir, "voice");
const voiceEngineChanged = () => hub.broadcast({ type: "voice.engine", engine: voiceEngine.status() });
const voiceEngineInstaller = new VoiceEngineInstaller({
  voiceDir,
  logsDir: agentLogsDirectory(config.dataDir),
  sources: engineSources(config.voiceModelsUrl),
  fakePython: config.voiceEnginePython,
  memoryBytes: config.voiceEngineMemoryBytes ?? undefined,
  onChange: voiceEngineChanged,
});
const voiceEngine = new VoiceEngine(
  voiceEngineInstaller,
  new VoiceEngineServers({
    installer: voiceEngineInstaller,
    voiceDir,
    logsDir: agentLogsDirectory(config.dataDir),
    idleMs: () => store.voiceSettings().engineIdleMinutes * 60_000,
    onChange: voiceEngineChanged,
  }),
);
voiceEngineInstaller.load().catch((error) => console.error(`reading how voice is set up on this Mac failed:`, error));
const voice = new Voice(() => store.voiceSettings(), (profileId) => store.findProfile(profileId), voiceEngine.use);
const keepAwake = new KeepAwakeHold(store.keepAwake());
hub.whenRunningTurnsCounted((count) => keepAwake.setRunningTurns(count));
const settingsImport = new SettingsImport({
  dataDir: config.dataDir,
  store,
  hub,
  profiles,
  conversations,
  workspaceSandboxes,
  plugins,
  pluginSettings,
  pluginTransfers: () => canvasPlugins.workspaceTransferHosts(),
});
const configFile = config.userConfigFile === null ? null : await applyConfigFile(config.userConfigFile, settingsImport, store);
if (configFile) reportConfigFile(configFile);
const server = startServer({ config, store, hub, conversations, sandboxes, sandboxEngines: { now: sandboxEnginesNow, askAgain: () => enginesHere.askAgain() }, canvas, mcp, apps, plugins, canvasPlugins, pluginSettings, pluginLooks, catalog, profiles, statusline, terminals, images, droppedFiles, voice, voiceEngine, restart, desktopApp, newerVersion, pullNewerVersion: () => pullCheckout(sourceDir), pluginUpdates, readyPluginUpdates, revokedPluginsRunning, devices, ownerKey: ownersKey, joinRequests, signInCodes, search, relays, watch, tunnels, certificate, keepAwake, p2p, pushes, notifications, rooms, roomGifs, roomImages: roomImageStore, roomEmojis: roomEmojiStore, workspaceSandboxes, sandboxImageFiles, sandboxFolders, sandboxNetworkLog, networkQuestions, roomQuestions, roomReading, broughtAgents, settingsImport, configFile });
const pageRebuilds = new PageRebuilds({ rebuild: server.rebuildUi, hostRunsOlderCode: () => restart.codeChanged });
const sourceWatcher = new SourceWatcher(sourceDir, {
  uiEdited: (edited) => {
    // Bun's development server watches and rebuilds web/ and shared/ itself, so PageRebuilds only drives WebBundle.
    if (!config.developmentMode) pageRebuilds.edited(edited);
    newerVersion.recount();
  },
  hostEdited: (edited) => {
    restart.hostCodeEdited(edited);
    newerVersion.recount();
  },
});
if (config.watchesSource) sourceWatcher.start();
if (config.checksForNewerVersion) newerVersion.start();
if (config.checksForPluginUpdates) pluginUpdates.start();
conversations.resumeAfterRestart(takeTurnsStoppedForRestart(config.dataDir));
void conversations.deleteUnusedPictures().catch((error: unknown) => console.error("deleting unused pictures failed:", error));
void roomGifStore.deleteUnused((roomId) => store.usedRoomGifIds(roomId), Date.now() - DAY_MS).catch((error: unknown) => console.error("deleting unused room GIFs failed:", error));
void roomImageStore.deleteUnused((roomId) => store.usedRoomImageIds(roomId), Date.now() - DAY_MS).catch((error: unknown) => console.error("deleting unused room images failed:", error));
conversations.startReminders();
canvasPlugins.startBackgroundWork();
const terminalSessions = new TerminalSessionWatcher(
  () => conversations.claudeConfigDirs(),
  (activityBySession) => conversations.showTerminalActivity(activityBySession),
);
terminalSessions.start();

if (process.stdout.isTTY) console.log(`Mirador is running. Open:\n\n  ${signInLink(config.appOrigin, signInCodes.mint())}\n`);
else console.log(`Mirador is running at ${config.appOrigin}. To sign a browser in, open the link mirador sign-in prints.`);
console.log(`data: ${config.dataDir}  agent logs: ${agentLogsDirectory(config.dataDir)}`);
if (network) console.log(`other devices: ${config.publicOrigin} (HTTPS on port ${network.port} of every network this machine is on)`);

function reportConfigFile({ path, found, added, overwritten, problems }: ConfigFileStatus) {
  if (!found) return;
  if (added.length + overwritten.length > 0) console.log(`The config file ${path} added ${added.length} and changed ${overwritten.length} of Mirador's settings.`);
  problems.forEach((problem) => console.warn(`The config file ${path}: ${englishProblem(problem)}`));
}

function machineSignedOut(machineId: string) {
  broughtAgents.forgotMachine(machineId);
  if (leftEveryRoomAt(store, machineId)) forgetMachine({ store, relays, watch, tunnels }, machineId);
  else {
    forgetSignInAt(store, tunnels, machineId);
    watch.stop(machineId);
  }
  hub.broadcast({ type: "machines.changed", machines: store.listMachines() });
}

async function stopServices() {
  stopWatchingViews();
  rooms.shutdown();
  const voiceEngineStopped = voiceEngine.stop();
  terminalSessions.stop();
  sourceWatcher.stop();
  pageRebuilds.stop();
  newerVersion.stop();
  pluginUpdates.stop();
  const childrenExited = Promise.all([terminals.shutdown(), conversations.shutdown()]);
  server.stop();
  assetsServer.stop(true);
  networkAssetsServer?.stop(true);
  relays.stopAll();
  watch.stopAll();
  tunnels.stopAll();
  keepAwake.stop();
  clearInterval(forgettingDeletedCanvases);
  apps.stop();
  const sandboxesStopped = childrenExited.then(() => sandboxes.stopAll());
  // An agent's exit is handled before its stop resolves, and that handling still reads and writes the store.
  await Promise.all([childrenExited, voiceEngineStopped, sandboxesStopped]);
  sandboxNetworkLog.stop();
  store.close();
}

let stopping = false;
async function shutdown() {
  if (stopping) process.exit(0);
  stopping = true;
  await stoppedWithinTimeout(stopServices).catch((error) => console.error(`stopping the services failed:`, error));
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    console.log(`received ${signal}, stopping`);
    shutdown();
  });
}
process.on("exit", () => {
  tunnels.stopAll();
  rooms.shutdown();
  conversations.shutdown();
  voiceEngine.killServersNow();
});
