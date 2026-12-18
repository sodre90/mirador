import { isConversationOrder, type ConversationOrder } from "../shared/conversation-order.ts";
import type { DevicesAndPeople } from "../shared/devices.ts";
import { isMorningMinutes } from "../shared/reminders.ts";
import { editorState, launchRemoteEditor } from "./editor.ts";
import { isEditorSetting, isMachineEditorSetting, isValidSshHost, normalizeMachineEditor, type EditorSetting, type MachineEditorSetting } from "../shared/editors.ts";
import { isKnownTerminalShellId, isTerminalShellSetting, type TerminalShellSetting } from "../shared/terminal-shells.ts";
import { agentEnvironment, loginShell } from "./acp/environment.ts";
import { terminalShellState } from "./command-shell.ts";
import { hostEnvironment } from "./current-path.ts";
import type { ShownFile } from "../shared/shown-file.ts";
import { homedir, tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import index from "../web/index.html";
import { WebBundle } from "./web-bundle.ts";
import {
  isBroughtConversation,
  isCanvasUse,
  isKeepDeletedCanvas,
  isOlderAfter,
  isSideChatAccess,
  isConversationsShown,
  isKeepAwake,
  isPastel,
  type CanvasUse,
  type KeepDeletedCanvas,
  type OlderAfter,
  type SideChatAccess,
  type ConversationsShown,
  type KeepAwake,
  type ClientAddress,
  type FoundAddress,
  type ListedDevice,
  type PromptTemplate,
  type PublicAddress,
  type ReachabilitySettings,
  type StoredEvent,
  type Workspace,
  type WorkspaceGroup,
  type MachineSeen,
  type Pastel,
  type HarnessId,
  type Conversation,
  workingCopyIdOf,
} from "../shared/model.ts";
import { readJobWaitRequest } from "../shared/job-waits.ts";
import { readPlanUsageAlertRequest } from "../shared/plan-usage-alerts.ts";
import { avatarProblem } from "../shared/avatar.ts";
import { joinRequestNotification } from "../shared/system-notifications.ts";
import { NOTIFICATION_KINDS, type PushNotifications } from "./push-notifications.ts";
import type { PushRelayRequest } from "../shared/push.ts";
import { canvasAssetsOriginOnLoopback, DESKTOP_APP_CODE_PARAMETER, OUT_OF_ROOMS_CLOSE_CODE, PROFILE_LAUNCH_PARAMETER, TOKEN_COOKIE, TOKEN_HEADER, type ClientMessage, type ServerMessage } from "../shared/protocol.ts";
import { claudeProgramLookUps, claudeProgramReport } from "./acp/claude-program.ts";
import { installedHarnesses } from "./acp/harnesses.ts";
import { agentProgramsOf } from "./agent-programs.ts";
import { isAgentList, type UpdatableHarness } from "../shared/agent-updates.ts";
import type { CanvasMcpEndpoints } from "./canvas/mcp.ts";
import type { CanvasService } from "./canvas/service.ts";
import { AppFileRefused, type AppDocuments, type AppViewAsk } from "./apps/documents.ts";
import { WorkspaceGitRefused } from "./apps/workspace-git.ts";
import { workspaceIcon } from "./workspace-icons.ts";
import { shownProblemOf, type InstalledPlugins } from "./apps/installed-plugins.ts";
import type { CanvasPlugins, PluginActionActor } from "./canvas/plugins.ts";
import { approvesIn, type RoomRole } from "../shared/rooms.ts";
import { AppStorage } from "./apps/storage.ts";
import { AppProblem, messageOf } from "./apps/plugins.ts";
import { appKey, effectivePluginsChosenOnly, isPluginUpdateMode, isWorkspacePluginDefault, pluginEnabledInWorkspace, pluginWorkspaceDefaultsIn, withPluginWorkspaceDefault, withWorkspacePluginTurned, type PluginLook, type PluginUpdate, type PluginUpdateMode, type RevokedPlugin, type WorkspacePluginDefault } from "../shared/apps.ts";
import type { ReadyPluginUpdates } from "./apps/ready-plugin-updates.ts";
import type { PluginSettingsStore } from "./plugin-settings.ts";
import { answerPluginsList, pluginsListed as listedPlugins, type PluginCatalog } from "./plugin-catalog.ts";
import { FileAlreadyThere } from "./canvas/save-to-project.ts";
import { saveExportedSettings } from "./settings-file/save-export.ts";
import { OutsideWorkspace } from "./changes.ts";
import { extensionFor, isImageId } from "../shared/images.ts";
import { DEFLATED_MESSAGES_HEADER, type LowDataSubscription } from "../shared/low-data.ts";
import { sidebarIdsAfterMove } from "../shared/sidebar-order.ts";
import { checkGroupMove, checkLanding, type SidebarNow } from "./sidebar-moves.ts";
import { withChunksCoalesced } from "../shared/timeline.ts";
import { authorityFingerprint as fingerprintOf, type ServingCertificate } from "./certificates.ts";
import { publicAddressOf, SETTINGS_ADDRESS_NAMES, reachability, savedNetwork, saveNetwork, savedPublicAddress, savePublicAddress, type HostConfig } from "./config.ts";
import { HERE_PATH, addressedLocally, addressesThatAnswer, addressesUsed, ownPageOrigins, rememberAddressUsed, type AddressCandidate } from "./addresses.ts";
import { servePortOnTailnet, tailnetName, tailscaleCommand } from "./tailscale.ts";
import { errorMessage, type ConversationService, type DeleteOptions } from "./conversations.ts";
import { deviceName, inviteKey, type DeviceService } from "./devices.ts";
import { JobWaitRefused } from "./job-waits.ts";
import { JoinRequestRefused, SenderAndOverallLimit, SenderLimit, senderForLimits, type JoinRequestService } from "./join-requests.ts";
import type { ConversationSearch } from "./search.ts";
import type { RoomService } from "./rooms.ts";
import type { RoomQuestions } from "./room-questions.ts";
import type { RoomReadingService } from "./room-reading.ts";
import type { BroughtAgents } from "./brought-agents.ts";
import { distinctName, reachedAt, RoomInvites, type ReachedAt } from "./room-invites.ts";
import { BrowserReaders, UNNAMED_READER, type PendingReader, type ReaderAdmitted, type ReaderConnection } from "./browser-readers.ts";
import { newShareKey } from "./share-keys.ts";
import { dtlsBinding, newLinkSecret, originBinding, SENT_BY_BROWSER_READERS, SHARE_SOCKET_PATH, shareLink, SITE_CANVAS_ASSETS_PATH } from "../shared/browser-readers.ts";
import type { OwnerKey } from "./person-keys.ts";
import { DEVICE_ROUTES, OPEN_TO_PEOPLE, SOCKETS_OPEN_TO_PEOPLE, THIS_MACHINE_ROUTES, type RouteHandlers } from "./routes.ts";
import { admittedFromPerson, type PersonInRooms } from "./person-admission.ts";
import { RoomPresenceService } from "./room-presence.ts";
import { broughtAgentNamesIn, conversationBehindStandIn, isReadable, namesOthersGoBy, namesShownIn, personView } from "./person-view.ts";
import { sharedPagePart } from "./shared-page.ts";
import { scrubbingOf } from "./share-scrubbing.ts";
import { scrubbedRawOutput, shareName } from "./shared-view.ts";
import { shareBecomingRoom, startedFromPart } from "./started-from.ts";
import { invitedInto, isShareLasting, isShareRoom, isShareVisibility, linkReaderPersonId, linkReaderRoomIdOf, shareExpiresAfterSaving, type ShareLasting, type ShareVisibility } from "../shared/shares.ts";
import type { SystemNotifications } from "./system-notifications.ts";
import { fittedMachineName, inviteConnectFor, inviteIn, isRoomId, isRoomInviteConnect, joinedMachineRequest, machineAddress, roomInviteText, type RoomInviteConnect } from "../shared/machines.ts";
import { nameRefused, nameTaken, readsAsMiradorsWords } from "../shared/people.ts";
import { personName } from "../shared/person-names.ts";
import { MIRADOR_VERSION } from "../shared/version.ts";
import { shownAsWritten } from "../shared/written-text.ts";
import { placesIn, type InviteTunnel } from "../shared/tunnel.ts";
import { isLoopback, pageOnHost, showsFilesItself, SIGNED_OUT_CLOSE_CODE, socketData, webSocketCompression, type BrowserSocket, type Hub, type SignedIn, type SocketData } from "./hub.ts";
import { insertWorkspaceOf } from "./new-workspace.ts";
import { newestOnly } from "./newest-only.ts";
import { isRelayedSocket, relayedSocketHandler, type MachineRelays, type RelayedSocket } from "./machine-relays.ts";
import { forgetMachine } from "./machine-sign-in.ts";
import type { MachineWatch } from "./machine-watch.ts";
import type { MachineTunnels } from "./machine-tunnels.ts";
import { machineCandidateOrigins, wayToMachine } from "./machine-trust.ts";
import { sameSecret, signedInWith } from "./sign-in.ts";
import { AGENT_TOKENS_ONLY_HERE, BROWSER_TOKEN_ONLY_HERE, fromThisComputer } from "./from-this-computer.ts";
import { MAX_DROPPED_FILE_BYTES, type DroppedFiles } from "./dropped-files.ts";
import { MAX_IMAGE_BYTES, type ImageStore } from "./images.ts";
import type { RoomImageStore } from "./room-images.ts";
import { MAX_ROOM_GIF_BYTES, type RoomGifService } from "./room-gifs.ts";
import { isRoomGifId, type GifSearchSettingsRequest } from "../shared/room-gifs.ts";
import type { RoomEmojiStore } from "./room-emojis.ts";
import { isRoomEmojiId, isRoomEmojiName, MAX_ROOM_CUSTOM_EMOJIS, MAX_ROOM_EMOJI_BYTES, type RoomCustomEmoji } from "../shared/room-emojis.ts";
import { imagesOf, lowDataEvents, lowDataHistoryMessage, pageHistoryBefore, readersPageBefore, wholeToolOutput } from "./low-data.ts";
import { localImage } from "./local-images.ts";
import { FileGrants, grantedFileResponse } from "./shown-files.ts";
import { completeDirectories, createsDirectory, directoryToAdd, existingDirectory, onSameFolder } from "./paths.ts";
import { profileFor, type ProfileService } from "./profiles.ts";
import { errorResponse, problemResponse } from "./problem-response.ts";
import { savePromptTemplate } from "./prompt-templates.ts";
import { collectPluginWorkspaceData, exportedSettings, pluginsOnDisk, settingsFileText } from "./settings-file/export-settings.ts";
import type { SettingsImport } from "./settings-file/import-settings.ts";
import type { ConfigFileStatus } from "../shared/settings-file.ts";
import type { DesktopAppCheck } from "./desktop-app-check.ts";
import type { Lookout } from "./lookout.ts";
import type { NewerVersionWatcher } from "./newer-version.ts";
import type { HostRestart } from "./restart.ts";
import { signInLink, type SignInCodes } from "./sign-in-codes.ts";
import { showWithNotifySend } from "./notify-send.ts";
import type { StatuslineService } from "./statusline.ts";
import { sandboxOfConversation, workspaceSandboxActive, type Sandboxes } from "./sandbox/sandboxes.ts";
import type { WorkspaceSandboxes } from "./workspace-sandbox.ts";
import { sandboxesOnOf, type SandboxFolderService } from "./sandbox-folders.ts";
import type { Store } from "./store.ts";
import type { TerminalService } from "./terminals.ts";
import { VoiceUnavailable, type Voice } from "./voice/voice.ts";
import type { VoiceEngine } from "./voice/engine/engine.ts";
import type { KeepAwakeHold } from "./keep-awake.ts";
import { computerName } from "./machine-name.ts";
import { TunnelRefused, type PeerToPeer, type TunnelEnd, type TunnelListener } from "./p2p/service.ts";
import { thisMacModelsInUse, voiceSettingsProblem, voiceSettingsWithoutKeys, type VoiceSettings } from "../shared/voice.ts";
import { described, englishProblem, HostProblemError, problemFieldsOf, problemOf, type DescribedProblem, type HostProblem } from "../shared/host-problems.ts";
import { conversationCanvasToken, opencodeProfileCanvasToken } from "./canvas-token.ts";
import { isImageName, isSandboxNetwork, isSandboxOwner, roomSandbox, workspaceSandbox, type SandboxEngines, type SandboxKind, type SandboxOwner } from "../shared/sandbox.ts";
import { imageIn, isSandboxFileAnswer } from "../shared/sandbox-file.ts";
import { isSandboxKept, type SandboxDisk, type SandboxKept } from "../shared/sandbox-disk.ts";
import { agentToolsByProfile } from "./sandbox/agent-version.ts";
import type { SandboxNetworkLog } from "./sandbox/network-log.ts";
import type { NetworkQuestions } from "./sandbox/network-questions.ts";
import type { SandboxImageFiles } from "./sandbox-image-files.ts";

export interface HostServices {
  config: HostConfig;
  store: Store;
  hub: Hub;
  conversations: ConversationService;
  sandboxes: Pick<Sandboxes, "setupStates" | "heldChanges" | "holdingTooMany" | "heldChangeText" | "keptOnDisk" | "removeKept" | "keptCachesSize" | "clearKeptCaches">;
  /** The engines of sandboxes Mirador found as it started, each as it says now, the one it uses since, and the one chosen. */
  sandboxEngines: { now(): SandboxEngines; askAgain(): Promise<boolean> };
  canvas: CanvasService;
  mcp: CanvasMcpEndpoints;
  apps: AppDocuments;
  plugins: InstalledPlugins;
  canvasPlugins: CanvasPlugins;
  pluginSettings: PluginSettingsStore;
  /** Each loaded plugin's icon and tagline by its name, read once at start as the plugins are. */
  pluginLooks: Record<string, PluginLook>;
  catalog: PluginCatalog;
  profiles: ProfileService;
  statusline: StatuslineService;
  terminals: TerminalService;
  images: ImageStore;
  droppedFiles: DroppedFiles;
  voice: Voice;
  voiceEngine: VoiceEngine;
  restart: HostRestart;
  desktopApp: DesktopAppCheck;
  newerVersion: NewerVersionWatcher;
  pullNewerVersion: () => Promise<string | null>;
  pluginUpdates: Lookout<PluginUpdate[]>;
  readyPluginUpdates: ReadyPluginUpdates;
  /** The plugins running since the host started at a release the catalog revoked since. */
  revokedPluginsRunning: () => RevokedPlugin[];
  devices: DeviceService;
  /** Who this machine's owner is to the machines they join, and whom no room invite here admits. */
  ownerKey: OwnerKey;
  joinRequests: JoinRequestService;
  signInCodes: SignInCodes;
  search: ConversationSearch;
  relays: MachineRelays;
  watch: MachineWatch;
  /** This host's dials into the tunnels of machines it joined peer to peer. */
  tunnels: MachineTunnels;
  /** What the network listener serves with; null while the host listens on 127.0.0.1 only. */
  certificate: ServingCertificate | null;
  keepAwake: KeepAwakeHold;
  /** Null unless the environment turns peer to peer on. */
  p2p: PeerToPeer | null;
  pushes: PushNotifications;
  notifications: SystemNotifications;
  rooms: RoomService;
  roomGifs: RoomGifService;
  roomImages: RoomImageStore;
  roomEmojis: RoomEmojiStore;
  workspaceSandboxes: WorkspaceSandboxes;
  sandboxImageFiles: SandboxImageFiles;
  sandboxFolders: SandboxFolderService;
  sandboxNetworkLog: SandboxNetworkLog;
  networkQuestions: Pick<NetworkQuestions, "all" | "answer">;
  roomQuestions: RoomQuestions;
  roomReading: RoomReadingService;
  broughtAgents: BroughtAgents;
  settingsImport: SettingsImport;
  /** As it was read at this start; null when there is to be none. */
  configFile: ConfigFileStatus | null;
}

const MAX_SCRIPT_MESSAGE_BYTES = 64 * 1024;
const MAX_JOIN_BODY_BYTES = 16 * 1024;
/** How often shares whose time ran out are ended; until then their readers already read nothing more. */
const SHARES_LOOKED_AT_EVERY_MS = 60_000;
const MOST_PROFILE_CHANGES_A_MINUTE = 10;
/** Far above what joining machines and devices one after another takes, and far below what trying invite codes would. */
const MOST_JOINS_PER_SENDER_A_MINUTE = 60;
const MOST_JOINS_A_MINUTE = 120;
const MOST_JOIN_POLLS_PER_SENDER_A_MINUTE = 180;
const problemReply = (problem: HostProblem): ServerMessage => ({ type: "error", message: englishProblem(problem), problem });
type FileLink = Extract<ClientMessage, { type: "files.open" }>;

const ONLY_OWN_PAGES_SET_UP_VOICE = problemReply({ code: "only-own-pages-set-up-voice" });
const MODEL_IN_USE = problemReply({ code: "voice-model-in-use" });
/** What a failed request gets back: the error in English, and the problem it was about when the host described it. */
const failure = (error: unknown) => ({ message: errorMessage(error), ...problemOf(error) });
const appFailure = (error: unknown) => ({ message: messageOf(error), ...problemOf(error) });
/** What OpenAI's speech API takes at most: over 13 minutes of 16 kHz mono WAV. */
const MAX_SPOKEN_CLIP_BYTES = 25 * 1024 * 1024;
const MAX_REPLY_BYTES = 1024 * 1024;
const PAGE_ERROR_LOG_LIMIT = 8 * 1024;
const MAX_SPOKEN_SENTENCE_BYTES = 4 * 1024;

async function textWithin(request: Request, maxBytes: number) {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
  const text = await request.text();
  return Buffer.byteLength(text) > maxBytes ? null : text;
}
const hostRunId = crypto.randomUUID();

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const tokenCookie = (token: string, secure: boolean) =>
  `${TOKEN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure ? "; Secure" : ""}`;


/** A header the page encoded with encodeURIComponent, since headers carry Latin-1 only; null when missing or malformed. */
function decodedHeader(value: string | null) {
  if (value === null) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** A workspace file served for an app's view: sandboxed so workspace HTML or SVG can never run as Mirador if opened directly. */
export const appFileResponse = (filePath: string) =>
  new Response(Bun.file(filePath), { headers: { "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff" } });

/** Who acts on a plugin canvas item for a page's action: owners and approvers of the item's room (including brought agents' items) may approve. */
export function pluginActionActor(
  store: Pick<Store, "findCanvasItem" | "findConversation" | "findRoomBroughtCanvasItem" | "findRoom">,
  itemId: string,
  caller: { personId: string; isOwner: boolean },
): PluginActionActor {
  if (caller.isOwner) return { personId: caller.personId, isOwner: true, mayApprove: true };
  const item = store.findCanvasItem(itemId);
  const roomId = item ? store.findConversation(item.conversationId)?.roomId : store.findRoomBroughtCanvasItem(itemId)?.roomId;
  const room = roomId ? store.findRoom(roomId) : undefined;
  return { personId: caller.personId, isOwner: false, mayApprove: room !== undefined && approvesIn(room, caller.personId) };
}

export function startServer(services: HostServices) {
  const {
    config,
    store,
    hub,
    conversations,
    sandboxes,
    sandboxEngines,
    canvas,
    mcp,
    apps,
    plugins,
    canvasPlugins,
    pluginSettings,
    pluginLooks,
    catalog,
    profiles,
    statusline,
    terminals,
    images,
    droppedFiles,
    voice,
    voiceEngine,
    restart,
    desktopApp,
    newerVersion,
    pullNewerVersion,
    pluginUpdates,
    readyPluginUpdates,
    revokedPluginsRunning,
    devices,
    ownerKey,
    joinRequests,
    signInCodes,
    search,
    relays,
    watch,
    tunnels,
    certificate,
    keepAwake,
    p2p,
    pushes,
    notifications,
    rooms,
    roomGifs,
    roomImages,
    roomEmojis,
    workspaceSandboxes,
    sandboxImageFiles,
    sandboxFolders,
    sandboxNetworkLog,
    networkQuestions,
    roomQuestions,
    roomReading,
    broughtAgents,
    settingsImport,
    configFile,
  } = services;
  const appStorage = new AppStorage(store, (name) => apps.installed().some((app) => app.name === name));
  conversations.deletesWithAllItHoldsBy(deleteConversation);
  hub.showsPeople(personView(store, () => canvasPlugins.viewPaths(), apps, () => canvasPlugins.roomTabTitles(), (conversation) => scrubbingOf(store, conversation, config.browserToken), canvas.assetsOrigins));
  const roomInvites = new RoomInvites(store, devices, ownerKey.publicKey);
  const roomPresence = new RoomPresenceService(store, hub);
  rooms.hearPeopleOutOfEveryRoomWith(signOutPeopleInNoRoom);
  const { network } = config.reachability;
  const localHosts = [`127.0.0.1:${config.port}`, `localhost:${config.port}`];
  const publicHost = config.publicOrigin ? [new URL(config.publicOrigin).host] : [];
  const networkHosts = network && certificate ? certificate.names.map((name) => `${name}:${network.port}`) : [];
  const allowedHosts = new Set([...localHosts, ...publicHost, ...networkHosts]);
  /**
   * Requests that came through the peer-to-peer tunnel, and from whom. The phone's proxy reaches the tunnel at an
   * address of its own choosing, so these are checked by the socket they arrived on, not by their Host.
   */
  const tunnelEnds = new WeakMap<Request, TunnelEnd>();
  const hasAllowedHost = (request: Request) => tunnelEnds.has(request) || allowedHosts.has(request.headers.get("host") ?? "");
  const pageOrigins = ownPageOrigins(config, certificate);
  const isOwnOrigin = (origin: string, host: string | null) => origin === `http://${host}` || origin === `https://${host}`;
  /** Through the tunnel, a page is served from whatever address the device's proxy listens on, so its origin matches its Host. */
  const isPageOrigin = (request: Request) => {
    const origin = request.headers.get("origin");
    if (origin === null) return false;
    return tunnelEnds.has(request) ? isOwnOrigin(origin, request.headers.get("host")) : pageOrigins.includes(origin);
  };
  const localCanvasAssetsOrigin = `http://127.0.0.1:${config.canvasAssetsPort}`;

  /** Each page loads canvas libraries from the address it reached the host at, so it never needs to trust another. */
  function canvasAssetsOriginFor(request: Request) {
    const viewingComputersRelay = canvasAssetsOriginOnLoopback(request.headers);
    if (viewingComputersRelay) return viewingComputersRelay;
    const host = request.headers.get("host") ?? "";
    if (tunnelEnds.has(request)) return canvasProxyBeside(host) ?? config.canvasAssetsOrigin;
    if (localHosts.includes(host)) return localCanvasAssetsOrigin;
    if (network && networkHosts.includes(host)) return `https://${host.slice(0, host.lastIndexOf(":"))}:${network.canvasPort}`;
    return config.canvasAssetsOrigin;
  }

  /** A device's proxy for the canvas server listens one port above its proxy for the web server, on its own loopback. */
  function canvasProxyBeside(host: string) {
    const proxy = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(host);
    const canvasPort = proxy && Number(proxy[2]) + 1;
    return canvasPort && canvasPort <= 65535 ? `http://127.0.0.1:${canvasPort}` : null;
  }

  /** Public, so Settings can tell whether an address reaches this Mirador before it believes it; its canvas origin lets a computer showing this machine in its rail relay its canvas assets. */
  const here = (request: Request) => Response.json({ mirador: true, canvasOrigin: canvasAssetsOriginFor(request) });

  /** Public, so devices can trust Mirador's own certificate authority before they join. */
  const serveAuthority = () =>
    certificate?.authority
      ? new Response(certificate.authority, { headers: { "Content-Type": "application/x-pem-file", "Content-Disposition": 'attachment; filename="mirador-ca.pem"' } })
      : new Response("This Mirador has no certificate authority of its own.", { status: 404 });

  /** Requests the 127.0.0.1 listener took from a browser or process on this computer itself, which alone the host's own token signs in. */
  const madeOnThisComputer = new WeakSet<Request>();
  function noteWhetherMadeOnThisComputer(request: Request, server: Bun.Server<SocketData>) {
    if (fromThisComputer(request, server.requestIP(request)?.address, config.port)) madeOnThisComputer.add(request);
  }

  /** Marks each request the 127.0.0.1 listener takes from this computer itself, before the route's own checks run. */
  function onLoopbackListener<R extends Record<string, unknown>>(routes: R): R {
    return withEachHandler(routes, (_, handler) => (request, server) => {
      noteWhetherMadeOnThisComputer(request, server as Bun.Server<SocketData>);
      return handler(request, server);
    });
  }

  const refusedFromAfar = (request: Request) => (madeOnThisComputer.has(request) ? null : new Response(BROWSER_TOKEN_ONLY_HERE, { status: 403 }));

  const tokenSignIn = signedInWith(config.browserToken, devices, store.ownerId());
  const signedInWithToken = (request: Request) => tokenSignIn(request, madeOnThisComputer.has(request));
  /** Through the tunnel, only the device whose socket a request arrived on signs in, and never with this machine's own token. */
  const signedInAs = (request: Request) => {
    const end = tunnelEnds.get(request);
    if (!end) return signedInWithToken(request);
    const signedIn = "deviceId" in end ? signedInWithToken(request) : null;
    return signedIn?.deviceId && "deviceId" in end && signedIn.deviceId === end.deviceId ? signedIn : null;
  };

  const refusedPerson = () => problemResponse({ code: "only-the-owner" }, 403);

  /**
   * Who signed in to make the request, who must be the owner unless the route is one of the few open to people: anyone
   * else is refused, as is a request nobody signed in to.
   */
  function signedInCaller(request: Request, { openToPeople }: { openToPeople: boolean }): SignedIn | Response {
    const signedIn = signedInAs(request);
    if (!signedIn) return new Response("unauthorized", { status: 401 });
    return signedIn.isOwner || openToPeople ? signedIn : refusedPerson();
  }

  const personInRooms = (personId: string): PersonInRooms => ({
    roleIn: (roomId) => {
      const room = store.findRoom(roomId);
      if (!room) return null;
      if (linkReaderRoomIdOf(personId) === roomId) {
        const share = room.shares ?? room.sharesPage;
        return share && isReadable(share) && store.shareLinkSecretOf(roomId) !== null ? "guest" : null;
      }
      return room.people.find((person) => person.personId === personId)?.role ?? null;
    },
    conversationBehind: (standIn) => conversationBehindStandIn(store, personId, standIn),
    roomOfCanvasItem: (itemId) => {
      const item = store.findCanvasItem(itemId);
      if (item) {
        const share = store.pageShareOf(itemId) ?? store.shareOf(item.conversationId);
        if (share) return share.id;
        if (item.kind !== "plugin") return null;
        const roomId = store.findConversation(item.conversationId)?.roomId;
        const room = typeof roomId === "string" ? store.findRoom(roomId) : undefined;
        return room && room.plugins.includes(item.plugin) ? room.id : null;
      }
      const brought = store.findRoomBroughtCanvasItem(itemId);
      if (brought?.item.kind !== "plugin") return null;
      const room = store.findRoom(brought.roomId);
      return room && room.plugins.includes(brought.item.plugin) ? room.id : null;
    },
    isAppDocumentInRoom: (documentId, roomId, app) => apps.isOpenInRoom(documentId, roomId, app),
    isPluginEnabledInRoom: (roomId, plugin) => store.findRoom(roomId)?.plugins.includes(plugin) ?? false,
    isHumanThreadInRoom: (roomId, threadId) => {
      const thread = store.findRoomThread(threadId);
      return thread?.roomId === roomId && thread.profileId === null;
    },
    readsOnlyIn: (roomId) => {
      const room = store.findRoom(roomId);
      return isShareRoom(room) || room?.people.some((person) => person.personId === personId && person.inBrowser) === true;
    },
  });

  const AUTH_REDIRECT_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

  function authenticate(request: Request) {
    if (!hasAllowedHost(request)) return new Response("forbidden host", { status: 403 });
    const refused = refusedFromAfar(request);
    if (refused) return refused;
    const url = new URL(request.url);
    if (url.hostname !== "127.0.0.1") {
      return new Response(null, { status: 302, headers: { ...AUTH_REDIRECT_HEADERS, Location: `${config.appOrigin}${url.pathname}${url.search}` } });
    }
    const code = url.searchParams.get("code");
    const signsIn = code === null ? sameSecret(url.searchParams.get("token"), config.browserToken) : signInCodes.redeem(code);
    if (!signsIn) return new Response("This sign-in link is not valid, or was used or expired. Run mirador sign-in on this machine for a new one.", { status: 403 });
    return new Response(null, {
      status: 302,
      headers: {
        ...AUTH_REDIRECT_HEADERS,
        Location: "/",
        "Set-Cookie": tokenCookie(config.browserToken, false),
      },
    });
  }

  /** Mints a single-use sign-in code for this computer's own desktop app so WebViews avoid static tokens in URLs. */
  function mintSignInCode(request: Request) {
    const refused = refusedAgentRequest(request, config.browserToken);
    if (refused) return refused;
    return Response.json({ code: signInCodes.mint() }, { headers: { "Cache-Control": "no-store" } });
  }

  /** From a page of this host, or from no page at all, as when another Mirador joins. */
  function refusedSender(request: Request) {
    if (!hasAllowedHost(request)) return new Response("forbidden host", { status: 403 });
    if (request.headers.has("origin") && !isPageOrigin(request)) return new Response("forbidden origin", { status: 403 });
    return null;
  }

  const isSecureRequest = (request: Request) =>
    new URL(request.url).protocol === "https:" ||
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https" ||
    (request.headers.get("origin")?.startsWith("https://") ?? false);

  /** A browser joins with the cookie it gets here; an app without cookies keeps the token from the reply. */
  const admittedWith = (request: Request, token: string) => ({ "Set-Cookie": tokenCookie(token, isSecureRequest(request)) });

  /**
   * Which of this host's invites the code is decides what joining makes, never what the joiner sends: a room invite a
   * device of a person other than the owner, in its room; a device invite one of the owner's. A request made for the other
   * kind uses neither up.
   *
   * A device that joins with its tunnel key gets its place in the tunnel too. One that joins through the tunnel, with
   * an invite's one-time key, must send its own key, or it would have no way back in; that key joins with its own
   * invite's code alone.
   */
  async function join(request: Request, server: Bun.Server<SocketData>) {
    const refused = refusedSender(request) ?? refusedTooOften(joining, request, server);
    if (refused) return refused;
    const rawBody = await textWithin(request, MAX_JOIN_BODY_BYTES);
    if (rawBody === null) return new Response("request too large", { status: 413 });
    const { code, name, tunnelKey, person } = (parsedJson(rawBody) ?? {}) as { code?: unknown; name?: unknown; tunnelKey?: unknown; person?: unknown };
    if (typeof code !== "string") return problemResponse({ code: "invite-code-missing" }, 400);
    if (!joinsWithItsOwnInvite(request, code)) return problemResponse({ code: "invite-code-wrong" }, 403);
    if (roomInvites.waitsFor(code)) return joinRoom(request, server, code, name, person, tunnelKey);
    if (person !== undefined || !devices.waitsFor(code)) return problemResponse({ code: "invite-code-wrong" }, 403);
    const joiningThroughTunnel = tunnelEnds.has(request);
    const sendsKey = p2p !== null && (tunnelKey !== undefined || joiningThroughTunnel);
    const refusedKey = sendsKey ? p2p.refusedKey(tunnelKey) : null;
    if (refusedKey) return new Response(refusedKey.message, { status: refusedKey.status });
    const joined = devices.join(code, deviceName(name));
    if (!joined) return problemResponse({ code: "invite-code-wrong" }, 403);
    p2p?.inviteUsed(code);
    const tunnel = sendsKey ? p2p.register(joined.device.id, tunnelKey) : undefined;
    sendDevicesToEveryPage();
    return Response.json({ deviceId: joined.device.id, token: joined.token, tunnel }, { headers: admittedWith(request, joined.token) });
  }

  /** An invite's one-time key in the tunnel reaches a socket of that invite's own, where no other invite's code joins. */
  function joinsWithItsOwnInvite(request: Request, code: string) {
    const end = tunnelEnds.get(request);
    return !end || !("inviteKey" in end) || end.inviteKey === inviteKey(code);
  }

  /** Invite codes can't be guessed, and are not tried quickly either: so many a minute from each sender, and from all of them together. */
  const joining = new SenderAndOverallLimit(Date.now, MOST_JOINS_PER_SENDER_A_MINUTE, MOST_JOINS_A_MINUTE);
  const challengingJoins = new SenderAndOverallLimit(Date.now, MOST_JOINS_PER_SENDER_A_MINUTE, MOST_JOINS_A_MINUTE);
  function refusedTooOften(limit: SenderAndOverallLimit, request: Request, server: Bun.Server<SocketData>) {
    const allowed = limit.allowsRequest(tunnelEnds.get(request), clientAddressOf(request, server), (codeKey) => roomInvites.seatsLeftFor(codeKey));
    return allowed ? null : problemResponse({ code: "join-too-often" }, 429);
  }

  const senderOfRequest = (request: Request, server: Bun.Server<SocketData>) => senderForLimits(tunnelEnds.get(request), clientAddressOf(request, server));

  /**
   * How a Mirador joining a room reached this host, which its signature names: through the tunnel only with that
   * invite's own one-time key, by this host's own key there; or at an address of this host's, a loopback one only from
   * this computer, as every machine has those.
   */
  function roomJoinReach(request: Request, server: Bun.Server<SocketData>, code: string): ReachedAt | Response {
    const end = tunnelEnds.get(request);
    const reached = reachedAt(request, code, { authorityFingerprint, tunnelKey: p2p?.publicKey ?? null }, end);
    if (!reached) return problemResponse({ code: "room-invite-not-through-tunnel" }, 403);
    const fromAfar = !end && addressedLocally(request.headers.get("host") ?? "") && !madeOnThisComputer.has(request);
    return fromAfar ? problemResponse({ code: "room-invite-loopback-from-afar" }, 403) : reached;
  }

  /**
   * Through the tunnel, the joining Mirador sends a tunnel key of its own, which the person's new device comes back in
   * with from then on; at an address it sends none, as it gets no place in the tunnel there. One whose invite asks the
   * owner's OK first is told it waits, and the owner is told who knocks.
   */
  function joinRoom(request: Request, server: Bun.Server<SocketData>, code: string, name: unknown, person: unknown, tunnelKey: unknown) {
    const reached = roomJoinReach(request, server, code);
    if (reached instanceof Response) return reached;
    if (person === undefined) return problemResponse({ code: "room-invite-needs-mirador" }, 403);
    const tunnelForDevice = "tunnelKey" in reached ? p2p : null;
    if (!tunnelForDevice && tunnelKey !== undefined) return problemResponse({ code: "room-invite-not-through-tunnel" }, 403);
    const refusedKey = tunnelForDevice?.refusedKey(tunnelKey);
    if (refusedKey) return new Response(refusedKey.message, { status: refusedKey.status });
    try {
      const joined = roomInvites.redeem(code, deviceName(name), person, reached, p2p);
      const tunnel = tunnelForDevice?.register(joined.device.id, tunnelKey);
      if (joined.replacedDeviceIds.length > 0) {
        const replaced = new Set(joined.replacedDeviceIds);
        hub.disconnectWhere((socket) => socket.data.deviceId !== null && replaced.has(socket.data.deviceId), "replaced by new sign-in");
      }
      if (joined.waiting) tellOwnerOfKnock(joined.roomId, joined.personId);
      else personCameIn(joined.roomId, joined.personId, joined.previousRole);
      roomJoinersChanged(joined.personId);
      sendRoomInvitesToEveryPage();
      sendDevicesToEveryPage();
      return Response.json({ deviceId: joined.device.id, token: joined.token, roomId: joined.roomId, waiting: joined.waiting, tunnel });
    } catch (error) {
      if (error instanceof HostProblemError) return problemResponse(error.problem, 403);
      throw error;
    }
  }

  function personCameIn(roomId: string, personId?: string, previousRole?: Parameters<RoomService["personCameIn"]>[2]) {
    rooms.personCameIn(roomId, personId, previousRole);
    roomPeopleChanged(roomId);
  }

  /** By the name they presented as the room would let them take it, with who they are already known as in another room when different. */
  function tellOwnerOfKnock(roomId: string, personId: string) {
    const room = store.findRoom(roomId);
    const joiner = roomInvites.joiner(roomId, personId);
    if (!room || !joiner) return;
    const shown = joiner.knownAs ? (joiner.name ? `${joiner.name} (${joiner.knownAs})` : joiner.knownAs) : joiner.name;
    notifications.roomKnock(room, shown);
  }

  /** In the room only once `room.upserted` went out, so their Mirador never takes a wait that ended for a refusal. */
  function letIntoRoom(roomId: string, personId: string) {
    roomInvites.letIn(roomId, personId);
    personCameIn(roomId);
    roomJoinersChanged(personId);
  }

  /** Told they wait no more before their devices go, if they are then in no room here. */
  function turnAwayFromRoom(roomId: string, personId: string) {
    roomInvites.turnAway(roomId, personId);
    roomJoinersChanged(personId);
    signOutPeopleInNoRoom(store.peopleInNoRoom([personId]));
    store.pruneUnusedPeople();
  }

  /** Turns away everyone waiting at the room's door and withdraws its after-OK invites. */
  function turnAwayAllFromRoom(roomId: string) {
    const { personIds, withdrawnCodeKeys } = roomInvites.turnAwayAll(roomId);
    withdrawnCodeKeys.forEach((withdrawn) => p2p?.inviteWithdrawn(withdrawn));
    roomJoinersChanged(...personIds);
    sendRoomInvitesToEveryPage();
    signOutPeopleInNoRoom(store.peopleInNoRoom(personIds));
    store.pruneUnusedPeople();
  }

  /** The owner's pages list who waits to join which room, and the person's own pages learn which rooms they still wait at. */
  function roomJoinersChanged(...personIds: string[]) {
    hub.broadcast({ type: "room-joiners.listed", joiners: roomInvites.joiners() });
    new Set(personIds).forEach((personId) => hub.publishWhere(({ data }) => data.personId === personId && !data.isOwner, waitingToJoin(personId)));
  }

  const waitingToJoin = (personId: string): ServerMessage => ({ type: "rooms.waiting-to-join", personId, roomIds: roomInvites.roomsWaitedForBy(personId) });

  /** What the Mirador joining with a room invite's code signs, to show the key it presents is its own. */
  async function challengeRoomJoin(request: Request, server: Bun.Server<SocketData>) {
    const refused = refusedSender(request) ?? refusedTooOften(challengingJoins, request, server);
    if (refused) return refused;
    const rawBody = await textWithin(request, MAX_JOIN_BODY_BYTES);
    if (rawBody === null) return new Response("request too large", { status: 413 });
    const { code } = (parsedJson(rawBody) ?? {}) as { code?: unknown };
    if (typeof code !== "string") return problemResponse({ code: "invite-code-missing" }, 400);
    if (!joinsWithItsOwnInvite(request, code)) return problemResponse({ code: "invite-code-wrong" }, 404);
    const reached = roomJoinReach(request, server, code);
    if (reached instanceof Response) return reached;
    const challenge = roomInvites.challenge(code, reached, senderOfRequest(request, server));
    return challenge === null ? problemResponse({ code: "invite-code-wrong" }, 404) : Response.json({ challenge });
  }

  const sendRoomInvitesToEveryPage = () => hub.broadcast({ type: "room-invites.listed", invites: roomInvites.waiting() });

  /** A person in no room here any more has nothing left to sign in for: their devices go at once, with their sockets and places in the tunnel. */
  function signOutPeopleInNoRoom(personIds: string[]) {
    const leaving = new Set(personIds.filter((personId) => personId !== store.ownerId()));
    const theirDevices = devices.list().filter(({ personId }) => leaving.has(personId));
    revokeDevices(theirDevices.map(({ id }) => id), { reason: "out of every room", code: OUT_OF_ROOMS_CLOSE_CODE });
  }

  /** A device that joined some other way, or has a new key, takes its place in the tunnel here. */
  async function registerTunnel(request: Request) {
    const refused = refusedSender(request);
    if (refused) return refused;
    if (!p2p) return new Response("This Mirador doesn't connect peer to peer.", { status: 404 });
    const caller = signedInCaller(request, { openToPeople: false });
    if (caller instanceof Response) return caller;
    const { deviceId } = caller;
    if (!deviceId) return new Response("Only a device that joined this Mirador has a place in its tunnel.", { status: 401 });
    const { tunnelKey } = (await request.json().catch(() => ({}))) as { tunnelKey?: unknown };
    try {
      return Response.json(p2p.register(deviceId, tunnelKey));
    } catch (error) {
      if (error instanceof TunnelRefused) return new Response(error.message, { status: error.status });
      throw error;
    }
  }

  const fileGrants = new FileGrants();
  const askingToJoin = new SenderLimit();
  const pollingJoinRequests = new SenderLimit(Date.now, MOST_JOIN_POLLS_PER_SENDER_A_MINUTE);
  const changingOwnProfile = new SenderLimit(Date.now, MOST_PROFILE_CHANGES_A_MINUTE);
  const changingOwnAvatar = new SenderLimit(Date.now, MOST_PROFILE_CHANGES_A_MINUTE);
  const sendJoinRequestsToEveryPage = () => hub.broadcast({ type: "join-requests.listed", joinRequests: joinRequests.waiting() });

  /** The share socket of each browser that has not begun to read yet, by its connection, and what ties its signature to it. */
  const readerSockets = new Map<ReaderConnection, BrowserSocket>();
  const pendingReaders = new WeakMap<SocketData, PendingReader & { connection?: ReaderConnection }>();
  /** Sockets of browsers reading a share, which send only what reading needs. */
  const browserReaderSockets = new WeakSet<SocketData>();
  const browserReaders = new BrowserReaders({
    shareWithKey: (shareKey) => {
      const room = store.shareWithKey(shareKey);
      if (!room) return undefined;
      const share = room.shares ?? room.sharesPage;
      if (!share) return { roomId: room.id, name: room.name, pairs: false };
      return isReadable(share) ? { roomId: room.id, name: room.name, pairs: true, linkSecret: store.shareLinkSecretOf(room.id) } : undefined;
    },
    readerWithKey: (roomId, readerKey) => {
      const reader = store.browserReader(roomId, readerKey);
      return reader && { roomId, ...reader };
    },
    goesBy: browserReaderGoesBy,
    admit: admitBrowserReader,
    admitByLink: (roomId) => ({ roomId, personId: linkReaderPersonId(roomId), deviceId: null }),
    reading: browserBeginsReading,
    waitingChanged: () => hub.broadcast({ type: "browser-readers.waiting", waiting: browserReaders.waiting() }),
    now: Date.now,
  });

  /** A browser's reader can't choose another name later, so one that reads as taken in the share's room is numbered. */
  function browserReaderGoesBy(roomId: string, name: string) {
    const room = store.findRoom(roomId);
    return distinctName(name, room ? namesShownIn(store, room, "") : [], UNNAMED_READER);
  }

  /** A person of their own, in the share's room as its readers are, on one device: the browser, which holds no token. */
  function admitBrowserReader(roomId: string, readerKey: string, name: string): ReaderAdmitted {
    const personId = crypto.randomUUID();
    const goesBy = browserReaderGoesBy(roomId, name);
    const { device } = store.inOneTransaction(() => {
      store.insertPerson({ id: personId, name: goesBy, color: null });
      const admitted = devices.admit(goesBy, personId);
      store.setRoomPersonRole(roomId, personId, "guest");
      store.addBrowserReader(roomId, readerKey, personId, admitted.device.id);
      return admitted;
    });
    personCameIn(roomId, personId);
    return { roomId, personId, deviceId: device.id };
  }

  function browserBeginsReading(connection: ReaderConnection, { personId, deviceId }: ReaderAdmitted) {
    const socket = readerSockets.get(connection);
    readerSockets.delete(connection);
    if (!socket) return;
    pendingReaders.delete(socket.data);
    Object.assign(socket.data, { personId, deviceId, isOwner: false });
    browserReaderSockets.add(socket.data);
    socketOpened(socket);
  }

  /** Browsers read a share only at this Mirador's public address, where the page they read on is this host's own. */
  function upgradeShareReader(request: Request, server: Bun.Server<SocketData>) {
    const origin = request.headers.get("origin");
    if (tunnelEnds.has(request) || !config.publicOrigin) return new Response("not found", { status: 404 });
    if (origin !== config.publicOrigin) return new Response("forbidden origin", { status: 403 });
    const notYetSignedIn: SignedIn = { deviceId: null, personId: "", isOwner: false };
    const address = clientAddressOf(request, server);
    const data = socketData("page", notYetSignedIn, canvasAssetsOriginFor(request), address, false, false, null);
    pendingReaders.set(data, { binding: originBinding(origin), fromAddress: address.fromAddress });
    return server.upgrade(request, { data }) ? undefined : new Response("upgrade failed", { status: 400 });
  }

  /**
   * A browser reading peer to peer, whose data channel the sidecar bridged to the share socket only it reaches: its
   * headers name the offer the host answered and the DTLS fingerprints signed over, which its reader key signs to.
   */
  function upgradeBridgedReader(request: Request, server: Bun.Server<SocketData>) {
    if (new URL(request.url).pathname !== SHARE_SOCKET_PATH) return new Response("not found", { status: 404 });
    const fingerprints = request.headers.get("x-mirador-fingerprints") ?? "";
    const answered = p2p?.browserBridged(request.headers.get("x-mirador-browser") ?? "", fingerprints);
    const pageOrigin = p2p?.browserPageOrigin();
    if (!answered || !pageOrigin) return new Response("no browser was answered so", { status: 403 });
    const [sidecarFingerprint, browserFingerprint] = fingerprints.split(" ");
    const notYetSignedIn: SignedIn = { deviceId: null, personId: "", isOwner: false };
    const data = socketData("page", notYetSignedIn, `${pageOrigin}${SITE_CANVAS_ASSETS_PATH}`, { fromAddress: answered.address, tailscaleUser: null }, false, false, null);
    pendingReaders.set(data, { binding: dtlsBinding(sidecarFingerprint, browserFingerprint), fromAddress: answered.address, shareKey: answered.shareKey });
    return server.upgrade(request, { data }) ? undefined : new Response("upgrade failed", { status: 400 });
  }

  function serveBridgedReaders(socket: string): TunnelListener {
    const bridgeServer = Bun.serve(serveOptions({ unix: socket, development: config.developmentMode, fetch: upgradeBridgedReader, websocket }));
    return { stop: () => void bridgeServer.stop(true) };
  }

  function readerSocketOpened(socket: BrowserSocket, { binding, fromAddress, shareKey }: PendingReader) {
    const connection: ReaderConnection = {
      send: (message) => void socket.send(JSON.stringify(message)),
      close: () => socket.close(1000, "share socket closed"),
      binding,
      fromAddress,
      ...(shareKey !== undefined && { shareKey }),
    };
    pendingReaders.set(socket.data, { binding, fromAddress, shareKey, connection });
    readerSockets.set(connection, socket);
    browserReaders.opened(connection);
  }

  /** Disconnects every anonymous browser reading the share via its secret link. */
  function endLinkReadersOf(roomId: string) {
    const readerId = linkReaderPersonId(roomId);
    hub.disconnectWhere((socket) => socket.data.personId === readerId, "share ended", OUT_OF_ROOMS_CLOSE_CODE);
  }

  /** Browsers stop reading the room, all of them or one person's: it goes, or the owner or the reader takes them out. */
  function endBrowserReadersOf(roomId: string, personId?: string) {
    const readers = store.removeBrowserReaders(roomId, personId);
    if (personId === undefined) {
      browserReaders.shareEnded(roomId);
      endLinkReadersOf(roomId);
    }
    readers.forEach((reader) => store.removeRoomPerson(roomId, reader.personId));
    if (readers.length > 0) revokeDevices(readers.map(({ deviceId }) => deviceId), { reason: "share ended", code: OUT_OF_ROOMS_CLOSE_CODE });
    store.pruneUnusedPeople();
    forgetShareKeyNoBrowserReadsBy(roomId);
  }

  /** A room a share became keeps the share's key only while a browser let in to read the share reads on in it. */
  function forgetShareKeyNoBrowserReadsBy(roomId: string) {
    const room = store.findRoom(roomId);
    if (!room || isShareRoom(room) || store.shareKeyOf(roomId) === undefined || store.browserReadersIn(roomId).length > 0) return;
    store.forgetShareKey(roomId);
    p2p?.sharesChanged();
  }

  async function answerAboutJoining(
    request: Request,
    server: Bun.Server<SocketData>,
    limit: SenderLimit,
    tooOftenMessage: string,
    answer: (body: Record<string, unknown>) => Response | Promise<Response>,
  ) {
    if (tunnelEnds.has(request)) return new Response("Join requests are not served through a device's tunnel.", { status: 403 });
    const refused = refusedSender(request);
    if (refused) return refused;
    if (!limit.allows(senderOfRequest(request, server))) return new Response(tooOftenMessage, { status: 429 });
    const rawBody = await textWithin(request, MAX_JOIN_BODY_BYTES);
    if (rawBody === null) return new Response("request too large", { status: 413 });
    const parsed = parsedJson(rawBody);
    const body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    try {
      return await answer(body);
    } catch (error) {
      if (error instanceof JoinRequestRefused) return new Response(error.message, { status: error.status });
      throw error;
    }
  }

  /** Tailscale CGNAT (100.64.0.0/10) or ULA (fd7a:115c:a1e0::/48), or a `.ts.net` Host header forwarded by `tailscale serve`. */
  function isTailscaleSource(fromAddress: string, host: string) {
    if (/\.ts\.net(?::\d+)?$/i.test(host)) return true;
    const ip = fromAddress.replace(/^\[|\]$/g, "");
    const ipv4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
    if (ipv4) {
      const second = Number(ipv4[1]);
      return second >= 64 && second <= 127;
    }
    return ip.toLowerCase().startsWith("fd7a:115c:a1e0:");
  }

  /** Behind a proxy on this machine, such as `tailscale serve`, the device's own address is the one the proxy forwards. */
  function clientAddressOf(request: Request, server: Bun.Server<SocketData>): ClientAddress {
    if (tunnelEnds.has(request)) return { fromAddress: "the peer-to-peer tunnel", tailscaleUser: null };
    const peer = server.requestIP(request)?.address ?? "an unknown address";
    const viaProxyHere = isLoopback(peer);
    const fromAddress = (viaProxyHere && request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim()) || peer;
    const trustsTailscaleHeader = viaProxyHere && isTailscaleSource(fromAddress, request.headers.get("host") ?? "");
    return { fromAddress, tailscaleUser: trustsTailscaleHeader ? request.headers.get("tailscale-user-login") : null };
  }

  const openJoinRequest = (request: Request, server: Bun.Server<SocketData>) =>
    answerAboutJoining(request, server, askingToJoin, "This device asked to join too often. Try again in a minute.", ({ name, commitment, authorityFingerprint: sentAuthority }) => {
      const { fromAddress, tailscaleUser } = clientAddressOf(request, server);
      const opened = joinRequests.open({ name, commitment, authorityFingerprint: sentAuthority, fromAddress, tailscaleUser });
      sendJoinRequestsToEveryPage();
      return Response.json(opened, { status: 201 });
    });

  const revealJoinRequestNonce = (request: Bun.BunRequest<"/join-requests/:id/reveal">, server: Bun.Server<SocketData>) =>
    answerAboutJoining(request, server, pollingJoinRequests, "Too many join request checks. Try again in a minute.", async ({ secret, nonce }) => {
      const waiting = await joinRequests.reveal(request.params.id, secret, nonce);
      sendJoinRequestsToEveryPage();
      const notification = joinRequestNotification(waiting);
      if (!hub.notifyThisComputer(notification)) void showWithNotifySend(notification, waiting.expiresAt, () => signInLink(config.appOrigin, signInCodes.mint()));
      return new Response(null, { status: 204 });
    });

  const pollJoinRequest = (request: Bun.BunRequest<"/join-requests/:id/poll">, server: Bun.Server<SocketData>) =>
    answerAboutJoining(request, server, pollingJoinRequests, "Too many join request checks. Try again in a minute.", ({ secret }) => {
      const answer = joinRequests.poll(request.params.id, secret);
      if (answer.answer === "waiting") return Response.json(answer);
      sendJoinRequestsToEveryPage();
      if (answer.answer === "denied") return Response.json(answer);
      sendDevicesToEveryPage();
      return Response.json(answer, { headers: admittedWith(request, answer.token) });
    });

  const authorityFingerprint = certificate?.authority ? fingerprintOf(certificate.authority) : null;
  function reachabilitySettings(): ReachabilitySettings {
    const running = config.reachability;
    const afterRestart = reachability(process.env, config.dataDir, config.port);
    return {
      publicAddress: running.publicAddress,
      savedPublicAddress: savedPublicAddress(config.dataDir),
      publicAddressSetByEnvironment: running.publicAddressSetByEnvironment,
      port: config.port,
      canvasAssetsPort: config.canvasAssetsPort,
      network: running.network !== null,
      savedNetwork: savedNetwork(config.dataDir),
      networkSetByEnvironment: running.networkSetByEnvironment,
      networkPort: running.network?.port ?? config.port + 2,
      networkCanvasPort: running.network?.canvasPort ?? config.port + 3,
      restartNeeded: JSON.stringify(afterRestart) !== JSON.stringify(running),
      authorityFingerprint,
    };
  }
  /** The addresses other devices could reach this host at: its tailnet name, and the addresses devices already used, each one asked.
   * With `serve` the host first puts both of its ports on the tailnet, so a machine with Tailscale needs no commands typed anywhere. */
  async function foundAddresses(serve: boolean) {
    const command = tailscaleCommand();
    const name = command && (await tailnetName(command));
    let problem: DescribedProblem | null = null;
    if (serve && command && name) {
      for (const port of [config.port, config.canvasAssetsPort]) {
        problem ??= await servePortOnTailnet(command, port);
      }
    }
    const candidates: AddressCandidate[] = [
      ...(name ? [{ origin: `https://${name}:${config.port}`, how: "tailnet" as const }] : []),
      ...addressesUsed().map((host) => ({ origin: `https://${host}`, how: "devices" as const })),
    ];
    return { addresses: await addressesThatAnswer(candidates, config.canvasAssetsPort), tailscale: command ? ("present" as const) : ("absent" as const), ...(problem ?? { problem: null }) };
  }

  /** The devices that joined this machine; a browser reading a share joins none, and its owner sees it among the share's readers. */
  const listedDevices = (): ListedDevice[] => {
    const connections = hub.deviceConnections();
    const readingInBrowsers = store.browserReaderDeviceIds();
    return devices.list().flatMap((device) => (readingInBrowsers.has(device.id) ? [] : [{ ...device, connection: connections.get(device.id) ?? null }]));
  };
  /** The joined device a socket signed in as, by its name, for the host log. */
  const deviceOf = ({ data: { deviceId } }: BrowserSocket) =>
    deviceId === null ? "the host's own link" : `device ${store.listDevices().find(({ id }) => id === deviceId)?.name ?? deviceId}`;

  const devicesListed = (socket: BrowserSocket): ServerMessage => ({
    type: "devices.listed",
    devices: listedDevices(),
    thisDeviceId: socket.data.deviceId,
    reachability: reachabilitySettings(),
    peerToPeer: p2p?.peerToPeerStatus() ?? null,
    roomInvitesConnect: store.roomInvitesConnect(),
    browserLinksConnect: p2p?.browsersRead() ? store.browserLinksConnect() : null,
  });
  const sendDevicesToEveryPage = () => hub.sendEach(devicesListed);
  const pluginsListed = () => listedPlugins(plugins, catalog);

  async function showChangedPlugins() {
    hub.broadcast(await pluginsListed());
    pluginUpdates.recount();
  }

  /** Answers whoever asked for the change, then shows the plugins as they are now on every page. */
  async function changePlugins(socket: BrowserSocket, requestId: string, change: () => Promise<unknown>) {
    const problem = await change().then(() => null, shownProblemOf);
    hub.send(socket, { type: "plugins.changed", requestId, ...(problem ?? { problem: null }) });
    if (problem === null) await showChangedPlugins();
  }

  /** Makes the change, or says what is wrong with it. */
  function problemChanging(change: () => void): DescribedProblem | { problem: null } {
    try {
      change();
    } catch (error) {
      return problemFieldsOf(error, errorMessage(error));
    }
    return { problem: null };
  }

  /** Saves a setting from Settings for the next start, or says what is wrong with it. */
  function problemSaving(save: () => void): DescribedProblem | { problem: null } {
    const saved = problemChanging(save);
    if (saved.problem === null) sendDevicesToEveryPage();
    return saved;
  }

  function savePublicAddressFromSettings(address: PublicAddress | null) {
    if (config.reachability.publicAddressSetByEnvironment) throw new HostProblemError({ code: "address-set-by-environment" });
    savePublicAddress(config.dataDir, address && publicAddressOf(address.origin.trim(), address.canvasOrigin.trim(), SETTINGS_ADDRESS_NAMES));
  }

  function saveNetworkFromSettings(on: boolean) {
    if (config.reachability.networkSetByEnvironment) throw new HostProblemError({ code: "network-set-by-environment" });
    saveNetwork(config.dataDir, on);
  }

  /** Their places in the tunnel go before the devices themselves, then the sockets they had open; a person signs in only with a device of theirs. */
  function revokeDevices(deviceIds: string[], closing: { reason: string; code?: number } = { reason: "device revoked" }) {
    const revoked = new Set(deviceIds);
    const theirPeople = new Set(devices.list().flatMap(({ id, personId }) => (revoked.has(id) && personId !== store.ownerId() ? [personId] : [])));
    deviceIds.forEach((deviceId) => {
      p2p?.forget(deviceId);
      devices.revoke(deviceId);
    });
    hub.disconnectWhere((socket) => socket.data.deviceId !== null && revoked.has(socket.data.deviceId), closing.reason, closing.code);
    relays.disconnectDevices(revoked, closing.code ?? SIGNED_OUT_CLOSE_CODE, closing.reason);
    theirPeople.forEach((personId) => apps.revokePersonMedia(personId));
    takeOutAgentsOfPeopleWithoutDevices(theirPeople);
    sendDevicesToEveryPage();
  }

  /** The agents a person brought run on their own Mirador, which a person without a device here no longer reaches it through. */
  function takeOutAgentsOfPeopleWithoutDevices(personIds: Set<string>) {
    const withDevices = new Set(devices.list().map(({ personId }) => personId));
    personIds.forEach((personId) => withDevices.has(personId) || rooms.takeOutAgentsOfEverywhere(personId));
  }

  const broadcastMachines = () => hub.broadcast({ type: "machines.changed", machines: store.listMachines() });
  const broadcastHiddenMachines = () => hub.broadcast({ type: "machines.hidden", machines: store.hiddenMachines() });

  /**
   * With an invite link, this host joins the machine right away, and says which room a room invite let its owner into;
   * otherwise its place in the window asks for a code. A room invite's link records that this computer's owner joins it
   * as a person, which only a room invite then does. One that carries the machine's tunnel is joined through it wherever
   * this computer dials tunnels, and the machine is known by its key in the tunnel from then on; `wayToMachine` says
   * when its address will do instead. A join through such a link that fails leaves nothing added, so the link can be
   * pasted again.
   */
  async function addMachine(name: string, address: string): Promise<{ machineId: string | null; roomId: string | null; waiting: boolean } & (DescribedProblem | { problem: null })> {
    const parsed = machineAddress(address);
    if (!parsed) throw new HostProblemError({ code: "not-a-machine-address", address });
    const { joinCode, authorityFingerprint, forRoom } = parsed;
    if (pageOrigins.includes(parsed.origin) || (parsed.tunnel && parsed.tunnel.hostKey === p2p?.publicKey)) throw new HostProblemError({ code: "that-is-this-machine" });
    const whyNotDialing = parsed.tunnel ? await tunnels.whyNotDialing() : null;
    const { origin, tunnel, trustsOnFirstUse } = wayToMachine(parsed, whyNotDialing);
    const already = machineCandidateOrigins(parsed, origin).map((candidate) => store.findMachineByOrigin(candidate)).find(Boolean);
    if (already) throw new HostProblemError({ code: "machine-already-added", origin: already.origin, name: already.name });
    const machineId = crypto.randomUUID();
    const shownName = fittedMachineName(name) || nameInInvite(parsed.tunnel?.name ?? parsed.name) || fittedMachineName(new URL(origin).hostname);
    store.insertMachine({ id: machineId, name: shownName, origin, createdAt: Date.now() });
    if (tunnel) store.setMachineTunnelPlaces(machineId, placesIn(tunnel));
    if (forRoom) store.setMachineJoinedAs(machineId, { asPerson: true, relayKey: null });
    store.showMachineAgain({ origin, hostId: null });
    relays.start(store.findMachine(machineId)!);
    broadcastMachines();
    broadcastHiddenMachines();
    if (!joinCode) return { machineId, roomId: null, waiting: false, problem: null };
    const leavesNothingAdded = parsed.tunnel !== null;
    return relays.join(machineId, joinCode, authorityFingerprint, tunnel, { trustsOnFirstUse }).then(
      ({ roomId, waiting }) => ({ machineId, roomId, waiting, problem: null }),
      (error) => {
        if (leavesNothingAdded) forgetMachineNotJoined(machineId);
        return { machineId: leavesNothingAdded ? null : machineId, roomId: null, waiting: false, ...problemFieldsOf(error, errorMessage(error)) };
      },
    );
  }

  /** Unlike a machine removed, which is hidden, it is gone as if never added. */
  function forgetMachineNotJoined(machineId: string) {
    forgetMachine({ store, relays, watch, tunnels }, machineId);
    broadcastMachines();
  }

  /** The name the machine gave itself in the invite, on one line and as long as a machine's name may be, unless it reads other than it is written. */
  function nameInInvite(given: string | null) {
    const name = fittedMachineName(shownAsWritten(given ?? ""));
    return name && !nameRefused(name) ? name : null;
  }

  function colorMachine(machineId: string, color: Pastel | null) {
    if (color !== null && !isPastel(color)) throw new HostProblemError({ code: "unknown-machine-colour", value: color });
    store.setMachineColor(machineId, color);
    broadcastMachines();
  }

  function setMachineEditor(machineId: string, setting: MachineEditorSetting | null) {
    const machine = store.findMachine(machineId);
    if (!machine || machine.asPerson) throw new HostProblemError({ code: "machine-cannot-open-in-editor" });
    if (setting !== null && !isMachineEditorSetting(setting)) throw new HostProblemError({ code: "invalid-ssh-host", value: "" });
    const normalized = normalizeMachineEditor(setting);
    if (normalized && normalized.sshHost !== "" && !isValidSshHost(normalized.sshHost)) {
      throw new HostProblemError({ code: "invalid-ssh-host", value: normalized.sshHost });
    }
    store.setMachineEditor(machineId, normalized);
    broadcastMachines();
  }

  function openInRemoteMachineEditor(machineId: string, project: string, file: string, line: number): { opened: boolean } & (DescribedProblem | { problem: null }) {
    const machine = store.findMachine(machineId);
    if (!machine || machine.asPerson) return { opened: false, ...described({ code: "machine-cannot-open-in-editor" }) };
    if (!machine.editor) return { opened: false, problem: null };
    try {
      launchRemoteEditor(store.editorSetting(), machine.editor, { project, file, line });
      return { opened: true, problem: null };
    } catch (error) {
      return { opened: false, ...problemFieldsOf(error, errorMessage(error)) };
    }
  }

  /** What this computer calls the machine in its rail and lists; the machine's own Mirador keeps its own name. */
  function renameMachine(machineId: string, name: string) {
    const shown = fittedMachineName(name);
    if (!shown || !store.findMachine(machineId)) return;
    store.renameMachine(machineId, shown);
    broadcastMachines();
    broughtAgents.relabeled();
  }

  /** It stays out of the rail too, where it would come back while another machine has joined it. */
  function removeMachine(machineId: string) {
    const machine = store.findMachine(machineId);
    if (!machine) return;
    broughtAgents.forgotMachine(machineId);
    forgetMachine({ store, relays, watch, tunnels }, machineId);
    store.hideMachine({ name: machine.name, origin: machine.origin, hostId: machine.hostId });
    broadcastMachines();
    broadcastHiddenMachines();
  }

  function hideMachine({ name, origin, hostId }: MachineSeen) {
    store.hideMachine({ name, origin, hostId });
    broadcastHiddenMachines();
  }

  function showMachineAgain({ origin, hostId }: MachineSeen) {
    store.showMachineAgain({ origin, hostId });
    broadcastHiddenMachines();
  }

  /** Agents, the scripts they start and commands call from this computer itself, with the host's token and, unlike a browser's POST, no Origin header. */
  function refusedAgentRequest(request: Request, token: string) {
    if (!madeOnThisComputer.has(request)) return new Response(AGENT_TOKENS_ONLY_HERE, { status: 403 });
    if (request.headers.has("origin")) return new Response("forbidden", { status: 403 });
    const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "");
    return sameSecret(bearer, token) ? null : new Response("unauthorized", { status: 401 });
  }

  /** Each conversation's canvas server takes only the token made for that conversation, which its agent alone is given. */
  function serveMcp(request: Request, conversationId: string) {
    const refused = refusedAgentRequest(request, conversationCanvasToken(config.mcpToken, conversationId));
    if (refused) return refused;
    if (!store.findConversation(conversationId)) return new Response("unknown conversation", { status: 404 });
    return mcp.handle(conversationId, request);
  }

  /**
   * Shared non-room, non-sandbox opencode processes keep one "canvas" MCP server per directory across sibling
   * conversations, so they talk to a profile-scoped endpoint that stays up when a sibling conversation is deleted.
   */
  function serveOpencodeProfileMcp(request: Request, profileId: string, worktree: boolean) {
    const refused = refusedAgentRequest(request, opencodeProfileCanvasToken(config.mcpToken, profileId));
    if (refused) return refused;
    const profile = store.findProfile(profileId);
    if (!profile || profile.harness !== "opencode") return new Response("unknown profile", { status: 404 });
    return mcp.handleOpencodeProfile(profileId, worktree, request);
  }

  /** A script knows only the agent session it was started from, so it reaches the conversation running that session. */
  const conversationRunning = (sessionId: string) => store.listConversations().find(({ acpSessionId }) => acpSessionId === sessionId);
  const noConversationRuns = () => new Response("No Mirador conversation runs this agent session.", { status: 404 });

  async function scriptRequestText(request: Request) {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_SCRIPT_MESSAGE_BYTES) return null;
    const text = await request.text();
    return text.length > MAX_SCRIPT_MESSAGE_BYTES ? null : text;
  }

  async function receiveScriptMessage(request: Bun.BunRequest<"/sessions/:sessionId/messages">) {
    const refused = refusedAgentRequest(request, config.scriptToken);
    if (refused) return refused;
    const conversation = conversationRunning(request.params.sessionId);
    if (!conversation) return noConversationRuns();
    const text = await scriptRequestText(request);
    if (text === null) return new Response("message too long", { status: 413 });
    if (!text.trim()) return new Response("empty message", { status: 400 });
    conversations.send(conversation.id, text, [], { fromScript: true }).catch(() => {});
    return Response.json({ conversationId: conversation.id }, { status: 202 });
  }

  /** From `mirador when-done`, which an agent runs after starting a job it leaves running. */
  async function receiveJobWait(request: Bun.BunRequest<"/sessions/:sessionId/job-waits">) {
    const refused = refusedAgentRequest(request, config.scriptToken);
    if (refused) return refused;
    const conversation = conversationRunning(request.params.sessionId);
    if (!conversation) return noConversationRuns();
    const body = await scriptRequestText(request);
    if (body === null) return new Response("message too long", { status: 413 });
    const waitRequest = readJobWaitRequest(parsedJson(body));
    if (typeof waitRequest === "string") return new Response(waitRequest, { status: 400 });
    try {
      const wait = await conversations.waitForJob(conversation.id, waitRequest);
      return Response.json({ conversationId: conversation.id, wait }, { status: 201 });
    } catch (error) {
      return new Response(errorMessage(error), { status: error instanceof JobWaitRefused ? 400 : 500 });
    }
  }

  /** From `mirador when-usage`, which an agent runs to hear when its plan's usage limit reaches a percent. */
  async function receivePlanUsageAlert(request: Bun.BunRequest<"/sessions/:sessionId/plan-usage-alerts">) {
    const refused = refusedAgentRequest(request, config.scriptToken);
    if (refused) return refused;
    const conversation = conversationRunning(request.params.sessionId);
    if (!conversation) return noConversationRuns();
    const body = await scriptRequestText(request);
    if (body === null) return new Response("message too long", { status: 413 });
    const alertRequest = readPlanUsageAlertRequest(parsedJson(body));
    if (typeof alertRequest === "string") return new Response(alertRequest, { status: 400 });
    const { reply, refused: notArmed } = conversations.planUsageAlertRequest(conversation.id, alertRequest);
    if (notArmed) return new Response(reply, { status: 400 });
    return Response.json({ conversationId: conversation.id, reply });
  }

  /**
   * Only the owner's own pages, signed in with the browser cookie, may read or add a conversation's images and dropped files,
   * or read an app's files. WebView2 on Windows can send a page's same-origin POST without an Origin; Sec-Fetch-Site, which
   * page scripts cannot set, then says it is same-origin instead. Invited people never hold a browser cookie on this host —
   * their Mirador relays requests from a sandboxed opaque-origin frame, so older relays may still forward Sec-Fetch-Site: cross-site.
   */
  function pageRequestCaller(request: Request, { openToPeople }: { openToPeople: boolean }): SignedIn | Response {
    if (!hasAllowedHost(request)) return new Response("forbidden host", { status: 403 });
    const caller = signedInCaller(request, { openToPeople });
    if (caller instanceof Response) return caller;
    const site = request.headers.get("sec-fetch-site");
    if (caller.isOwner && site && site !== "same-origin") return new Response("forbidden", { status: 403 });
    const sameOriginWithoutOrigin = site === "same-origin" && !request.headers.has("origin");
    if (request.method !== "GET" && !sameOriginWithoutOrigin && !isPageOrigin(request)) return new Response("forbidden origin", { status: 403 });
    return caller;
  }

  function refusedPageRequest(request: Request) {
    const caller = pageRequestCaller(request, { openToPeople: false });
    return caller instanceof Response ? caller : null;
  }

  function refusedAttachmentRequest(request: Request, conversationId: string) {
    const refused = refusedPageRequest(request);
    if (refused) return refused;
    if (!store.findConversation(conversationId)) return new Response("unknown conversation", { status: 404 });
    return null;
  }

  /** The network listener drops a request still arriving after Bun's default 10 s; an upload from a signed-in page may take longer. */
  const letUploadTakeItsTime = (request: Request, server: Bun.Server<SocketData>) => server.timeout(request, 0);

  async function addImage(request: Bun.BunRequest<"/conversations/:conversationId/images">, server: Bun.Server<SocketData>) {
    const { conversationId } = request.params;
    const refused = refusedAttachmentRequest(request, conversationId);
    if (refused) return refused;
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return problemResponse({ code: "image-at-most", megabytes: MAX_IMAGE_BYTES / 1024 / 1024 }, 413);
    try {
      const imageId = await images.save(conversationId, request.headers.get("content-type") ?? "", await request.arrayBuffer());
      return Response.json({ imageId });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  /** What a clip the user spoke says, ready for the message box; sent as WAV, which every speech server reads. */
  async function dictate(request: Bun.BunRequest<"/conversations/:conversationId/speech">, server: Bun.Server<SocketData>) {
    const refused = refusedAttachmentRequest(request, request.params.conversationId);
    if (refused) return refused;
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_SPOKEN_CLIP_BYTES) return problemResponse({ code: "spoken-clip-too-long" }, 413);
    const clip = await request.blob();
    if (clip.size > MAX_SPOKEN_CLIP_BYTES) return problemResponse({ code: "spoken-clip-too-long" }, 413);
    return voiceAnswer(async () => Response.json(await voice.dictation(clip, request.signal)));
  }

  /** A reply of the agent, sent as text, summed up for reading aloud a sentence at a time. */
  async function sumUpReply(request: Bun.BunRequest<"/conversations/:conversationId/reply-summary">) {
    const refused = refusedAttachmentRequest(request, request.params.conversationId);
    if (refused) return refused;
    const reply = await textWithin(request, MAX_REPLY_BYTES);
    if (reply === null) return problemResponse({ code: "reply-too-long-to-sum-up" }, 413);
    return voiceAnswer(async () => Response.json({ sentences: await voice.replySummary(reply, request.signal) }));
  }

  /** A sentence of a reply's summary, sent as text, spoken as MP3. */
  async function speakSentence(request: Bun.BunRequest<"/conversations/:conversationId/spoken-sentence">) {
    const refused = refusedAttachmentRequest(request, request.params.conversationId);
    if (refused) return refused;
    const sentence = await textWithin(request, MAX_SPOKEN_SENTENCE_BYTES);
    if (sentence === null) return problemResponse({ code: "sentence-too-long-to-speak" }, 413);
    return voiceAnswer(async () => new Response(await voice.spoken(sentence, request.signal), { headers: { "Content-Type": "audio/mpeg" } }));
  }

  /** 409 when Settings → Voice can change what failed. */
  async function voiceAnswer(work: () => Promise<Response>) {
    try {
      return await work();
    } catch (error) {
      return errorResponse(error, error instanceof VoiceUnavailable ? 409 : 502);
    }
  }

  const voiceSettingsFor = (socket: BrowserSocket): ServerMessage => {
    const settings = store.voiceSettings();
    return { type: "voice.settings", settings: socket.data.readsProfileLaunch ? settings : voiceSettingsWithoutKeys(settings) };
  };

  /** Says what is wrong instead of saving, as a problem for Settings to show; settings of another shape, as from an older page, get an answer too. */
  function saveVoiceSettingsFrom(socket: BrowserSocket, settings: VoiceSettings): DescribedProblem | { problem: null } {
    if (!socket.data.readsProfileLaunch) return described({ code: "only-own-pages-change-voice-settings" });
    try {
      saveVoiceSettings(settings);
      return { problem: null };
    } catch (error) {
      return problemFieldsOf(error, errorMessage(error));
    }
  }

  function saveVoiceSettings(settings: VoiceSettings) {
    const problem = voiceSettingsProblem(settings);
    if (problem) throw new HostProblemError(problem);
    const idleMinutesBefore = store.voiceSettings().engineIdleMinutes;
    store.setVoiceSettings(settings);
    if (settings.engineIdleMinutes !== idleMinutesBefore) voiceEngine.idleTimeChanged();
    void voiceEngine.unloadAllBut(thisMacModelsInUse(settings));
    hub.sendEach(voiceSettingsFor);
  }

  /** The browser gives a dropped file's contents but not its path; the host keeps a copy and answers where it is. */
  async function addDroppedFile(request: Bun.BunRequest<"/conversations/:conversationId/files">, server: Bun.Server<SocketData>) {
    const { conversationId } = request.params;
    const refused = refusedAttachmentRequest(request, conversationId);
    if (refused) return refused;
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_DROPPED_FILE_BYTES) {
      return problemResponse({ code: "dropped-file-at-most", megabytes: MAX_DROPPED_FILE_BYTES / 1024 / 1024 }, 413);
    }
    const name = decodedHeader(request.headers.get("x-file-name"));
    if (!name) return problemResponse({ code: "dropped-file-needs-name" }, 400);
    try {
      return Response.json({ path: await droppedFiles.save(conversationId, name, await request.blob()) });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function serveImage(request: Bun.BunRequest<"/conversations/:conversationId/images/:imageId">) {
    const { conversationId, imageId } = request.params;
    const refused = refusedAttachmentRequest(request, conversationId);
    if (refused) return refused;
    const file = isImageId(imageId) ? images.file(conversationId, imageId) : null;
    if (!file || !(await file.exists())) return new Response("not found", { status: 404 });
    return new Response(file, { headers: { "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  }

  const gifSearchLimiter = new SenderLimit(Date.now, 60);
  const gifUploadLimiter = new SenderLimit(Date.now, 20);
  const roomImageUploadLimiter = new SenderLimit(Date.now, 30);

  function roomCallerIn(request: Request, roomId: string) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    const room = store.findRoom(roomId);
    if (!room || (!caller.isOwner && !room.people.some(({ personId }) => personId === caller.personId))) {
      return problemResponse({ code: "room-gone" }, 404);
    }
    if (!caller.isOwner && isShareRoom(room)) return refusedPerson();
    return { caller, room };
  }

  async function addRoomGif(request: Bun.BunRequest<"/rooms/:roomId/gifs">, server: Bun.Server<SocketData>) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !gifUploadLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-gif-too-fast" }, 429);
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_ROOM_GIF_BYTES) {
      return problemResponse({ code: "room-gif-at-most", megabytes: MAX_ROOM_GIF_BYTES / 1024 / 1024 }, 413);
    }
    const title = decodedHeader(request.headers.get("x-gif-title")) ?? "";
    try {
      const gif = await roomGifs.gifs.save(request.params.roomId, new Uint8Array(await request.arrayBuffer()), title);
      return Response.json({ gif });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function addRoomGifFromSearch(request: Bun.BunRequest<"/rooms/:roomId/gifs/from-search">, server: Bun.Server<SocketData>) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !gifUploadLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-gif-too-fast" }, 429);
    letUploadTakeItsTime(request, server);
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
    if (typeof body?.token !== "string" || !body.token) return problemResponse({ code: "room-gif-token-expired" }, 400);
    try {
      const gif = await roomGifs.saveFromSearch(request.params.roomId, body.token);
      return Response.json({ gif });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function addRoomGifFromUrl(request: Bun.BunRequest<"/rooms/:roomId/gifs/from-url">, server: Bun.Server<SocketData>) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !gifUploadLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-gif-too-fast" }, 429);
    letUploadTakeItsTime(request, server);
    const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
    if (typeof body?.url !== "string" || !body.url.trim()) return problemResponse({ code: "room-gif-url-invalid" }, 400);
    try {
      const gif = await roomGifs.saveFromUrl(request.params.roomId, body.url);
      return Response.json({ gif });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function reuseRoomGif(request: Bun.BunRequest<"/rooms/:roomId/gifs/reuse">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !gifUploadLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-gif-too-fast" }, 429);
    const body = (await request.json().catch(() => null)) as { fromRoomId?: unknown; gifId?: unknown; title?: unknown; width?: unknown; height?: unknown } | null;
    if (typeof body?.fromRoomId !== "string" || typeof body?.gifId !== "string" || !isRoomGifId(body.gifId)) {
      return problemResponse({ code: "room-gif-missing" }, 400);
    }
    const sourceRoom = store.findRoom(body.fromRoomId);
    if (!sourceRoom || (!access.caller.isOwner && (isShareRoom(sourceRoom) || !sourceRoom.people.some(({ personId }) => personId === access.caller.personId)))) {
      return problemResponse({ code: "room-gif-missing" }, 404);
    }
    try {
      const gif = await roomGifs.gifs.copy(
        body.fromRoomId,
        body.gifId,
        request.params.roomId,
        typeof body.title === "string" ? body.title : "",
        typeof body.width === "number" ? body.width : undefined,
        typeof body.height === "number" ? body.height : undefined,
      );
      return Response.json({ gif });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function listRecentRoomGifs(request: Bun.BunRequest<"/rooms/:roomId/gifs/recent">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    const roomIds = access.caller.isOwner ? store.listRooms().map(({ id }) => id) : store.roomsOf(access.caller.personId).filter((room) => !isShareRoom(room)).map(({ id }) => id);
    const query = new URL(request.url).searchParams.get("q") ?? "";
    const gifs = store.listRecentRoomGifs(roomIds, query).filter(({ roomId, gif }) => roomGifs.gifs.existsSync(roomId, gif.id));
    return Response.json({ gifs }, { headers: { "Cache-Control": "no-store" } });
  }

  async function serveRoomGif(request: Bun.BunRequest<"/rooms/:roomId/gifs/:gifId">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    const { roomId, gifId } = request.params;
    const file = isRoomGifId(gifId) ? roomGifs.gifs.file(roomId, gifId) : null;
    if (!file || !(await file.exists())) return new Response("not found", { status: 404 });
    return new Response(file, { headers: { "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  }

  async function addRoomImage(request: Bun.BunRequest<"/rooms/:roomId/images">, server: Bun.Server<SocketData>) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !roomImageUploadLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-writing-too-fast" }, 429);
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
      return problemResponse({ code: "image-at-most", megabytes: MAX_IMAGE_BYTES / 1024 / 1024 }, 413);
    }
    try {
      const imageId = await roomImages.save(request.params.roomId, request.headers.get("content-type") ?? "", new Uint8Array(await request.arrayBuffer()));
      return Response.json({ imageId });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function serveRoomImage(request: Bun.BunRequest<"/rooms/:roomId/images/:imageId">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    const { roomId, imageId } = request.params;
    const file = isImageId(imageId) ? roomImages.file(roomId, imageId) : null;
    if (!file || !(await file.exists())) return new Response("not found", { status: 404 });
    return new Response(file, { headers: { "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  }

  async function searchRoomGifs(request: Bun.BunRequest<"/rooms/:roomId/gif-search">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner && !gifSearchLimiter.allows(access.caller.personId)) return problemResponse({ code: "room-gif-too-fast" }, 429);
    const params = new URL(request.url).searchParams;
    try {
      const result = await roomGifs.search(request.params.roomId, params.get("q") ?? "", params.get("cursor") ?? undefined);
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const status = error instanceof HostProblemError && error.problem.code === "room-gif-search-unconfigured" ? 409 : 502;
      return errorResponse(error, status);
    }
  }

  async function serveRoomGifPreview(request: Bun.BunRequest<"/rooms/:roomId/gif-preview/:token">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    try {
      const preview = await roomGifs.preview(request.params.roomId, request.params.token);
      if (!preview) return new Response("not found", { status: 404 });
      return new Response(Buffer.from(preview.bytes), { headers: { "Content-Type": preview.mimeType, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } });
    } catch {
      return new Response("bad gateway", { status: 502 });
    }
  }

  async function addRoomEmoji(request: Bun.BunRequest<"/rooms/:roomId/emojis">, server: Bun.Server<SocketData>) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner) return problemResponse({ code: "only-the-owner" }, 403);
    letUploadTakeItsTime(request, server);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_ROOM_EMOJI_BYTES) {
      return problemResponse({ code: "room-emoji-at-most", kilobytes: MAX_ROOM_EMOJI_BYTES / 1024 }, 413);
    }
    const { roomId } = request.params;
    const rawName = (decodedHeader(request.headers.get("x-emoji-name")) ?? "").trim().toLowerCase().replace(/^:+|:+$/g, "");
    if (!isRoomEmojiName(rawName)) return problemResponse({ code: "room-emoji-invalid-name" }, 400);
    if (store.listRoomCustomEmojis(roomId).length >= MAX_ROOM_CUSTOM_EMOJIS) {
      return problemResponse({ code: "room-emoji-limit", most: MAX_ROOM_CUSTOM_EMOJIS }, 400);
    }
    if (store.findRoomCustomEmojiByName(roomId, rawName)) {
      return problemResponse({ code: "room-emoji-name-taken" }, 409);
    }
    try {
      const id = await roomEmojis.save(roomId, new Uint8Array(await request.arrayBuffer()));
      const emoji: RoomCustomEmoji = { id, name: rawName, createdBy: access.caller.personId, createdAt: Date.now() };
      store.addRoomCustomEmoji(roomId, emoji);
      rooms.publishCustomEmojis(roomId);
      return Response.json({ emoji });
    } catch (error) {
      return errorResponse(error, 400);
    }
  }

  async function serveRoomEmoji(request: Bun.BunRequest<"/rooms/:roomId/emojis/:emojiId">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    const { roomId, emojiId } = request.params;
    const file = isRoomEmojiId(emojiId) ? roomEmojis.file(roomId, emojiId) : null;
    if (!file || !(await file.exists())) return new Response("not found", { status: 404 });
    return new Response(file, { headers: { "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  }

  async function deleteRoomEmoji(request: Bun.BunRequest<"/rooms/:roomId/emojis/:emojiId">) {
    const access = roomCallerIn(request, request.params.roomId);
    if (access instanceof Response) return access;
    if (!access.caller.isOwner) return problemResponse({ code: "only-the-owner" }, 403);
    const { roomId, emojiId } = request.params;
    const removed = store.deleteRoomCustomEmoji(roomId, emojiId);
    if (!removed) return problemResponse({ code: "room-emoji-missing" }, 404);
    roomEmojis.deleteFile(roomId, emojiId);
    rooms.publishCustomEmojis(roomId);
    return Response.json({ ok: true });
  }

  /** Why an app's view can't have what it asked for, with the status that says so: a plugin's or Mirador's reason is the view's to show. */
  const appRefusal = (error: unknown) =>
    new Response(errorMessage(error), { status: error instanceof AppFileRefused || error instanceof WorkspaceGitRefused ? error.status : error instanceof AppProblem ? 400 : 500 });

  /**
   * The document an app's view shows, named in its request: for the owner, the workspace and app of the address match the
   * document; for a person in a room, `:workspaceId` is the room id, the document must be open under that app in that
   * room, and what the view asks must be the person's to see.
   */
  const documentAskedFor = async (request: { url: string; params: { workspaceId: string; app: string } }, caller: SignedIn, asked: AppViewAsk) => {
    const documentId = new URL(request.url).searchParams.get("document");
    if (documentId === null) throw new AppFileRefused(400, "Say which document of the app the view shows.");
    if (caller.isOwner) {
      apps.shownOver(documentId, request.params.workspaceId, request.params.app);
      return documentId;
    }
    const room = store.findRoom(request.params.workspaceId);
    const person = room?.people.find(({ personId }) => personId === caller.personId);
    if (!room || isShareRoom(room) || !person || !apps.isOpenInRoom(documentId, room.id, request.params.app)) {
      throw new AppFileRefused(404, `No ${request.params.app} document of this room is open as ${documentId}.`);
    }
    await apps.refuseUnshown(documentId, person.role, asked, room.permissions);
    return documentId;
  };

  /**
   * The document an app view's message is about: the one it names, or, from a phone that names none, the one its view
   * subscribed to, so what the user does there lands on the document they see.
   */
  const documentOfView = (socket: BrowserSocket, message: { workspaceId: string; app: string; documentId?: string }) => {
    const documentId = message.documentId ?? socket.data.appViewsNamingNoDocument.get(appKey(message));
    if (documentId === undefined) throw new AppFileRefused(404, `No ${message.app} document is open for this view; open the app again.`);
    return documentId;
  };

  /** A file of the workspace an open document is in, for its view in the signed-in page. */
  async function serveAppFile(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/file">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      const path = new URL(request.url).searchParams.get("path");
      return appFileResponse(apps.fileForView(await documentAskedFor(request, caller, { read: path }), path));
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** An address the app's view streams a file of its workspace from, on the canvas assets, where its sandboxed page may load media. */
  async function grantAppMedia(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/media">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      const path = new URL(request.url).searchParams.get("path");
      const roomScope = caller.isOwner ? undefined : { roomId: request.params.workspaceId, personId: caller.personId };
      return Response.json(apps.mediaGrant(await documentAskedFor(request, caller, { stream: path }), path, roomScope));
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** The files of the workspace an open document is in, for its view to list. */
  async function listAppFiles(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/files">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      return Response.json(await apps.workspaceFiles(await documentAskedFor(request, caller, "files"), !caller.isOwner), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** The git refs of the workspace an open document is in, for its view; null outside a repository. */
  async function serveAppGitRefs(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/git/refs">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      return Response.json(await apps.gitRefs(await documentAskedFor(request, caller, "history")), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** A file of the workspace an open document is in, as it is at a git ref, for its view; 404 when it isn't there at that ref. */
  async function serveAppGitFile(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/git/file">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      const search = new URL(request.url).searchParams;
      const bytes = await apps.gitFileAt(await documentAskedFor(request, caller, "history"), search.get("ref"), search.get("path"), !caller.isOwner);
      if (bytes === null) return new Response(`${search.get("path")} isn't there at ${search.get("ref")}.`, { status: 404, headers: { "X-Mirador-Absent": "1" } });
      return new Response(bytes, { headers: { "Cache-Control": "no-store", "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff" } });
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** The files of the workspace an open document is in that differ from a git ref, for its view. */
  async function listAppGitChanged(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/git/changed">) {
    const caller = pageRequestCaller(request, { openToPeople: true });
    if (caller instanceof Response) return caller;
    try {
      return Response.json(await apps.gitChangedSince(await documentAskedFor(request, caller, "history"), new URL(request.url).searchParams.get("ref")), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return appRefusal(error);
    }
  }

  /**
   * Opens a conversation's app on another file of its workspace, as its view asks, moving that conversation's document
   * alone; the pages then get its new document as they get every change.
   */
  async function openAppFromView(request: Bun.BunRequest<"/workspaces/:workspaceId/apps/:app/open">) {
    const refused = refusedPageRequest(request);
    if (refused) return refused;
    const { app } = request.params;
    const search = new URL(request.url).searchParams;
    const conversationId = search.get("conversation");
    if (conversationId === null) return appRefusal(new AppFileRefused(400, "Say which conversation the view belongs to."));
    try {
      await apps.openFromView(conversationId, app, search.get("file"));
      return new Response(null, { status: 204 });
    } catch (error) {
      return appRefusal(error);
    }
  }

  /** An image an agent's tool returned, which the low-data form of its event links to. */
  function serveEventImage(request: Bun.BunRequest<"/conversations/:conversationId/events/:seq/images/:index">) {
    const { conversationId, seq, index } = request.params;
    const refused = refusedAttachmentRequest(request, conversationId);
    if (refused) return refused;
    const stored = store.findEvent(conversationId, Number(seq));
    const image = stored ? imagesOf(stored)[Number(index)] : undefined;
    if (!image || !extensionFor(image.mimeType)) return new Response("not found", { status: 404 });
    return new Response(Buffer.from(image.data, "base64"), {
      headers: { "Content-Type": image.mimeType, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
    });
  }

  /** An image file on this machine that an agent's reply names by its path, such as a screenshot it took. */
  async function serveLocalImage(request: Bun.BunRequest<"/conversations/:conversationId/local-image">) {
    const refused = refusedAttachmentRequest(request, request.params.conversationId);
    if (refused) return refused;
    const conversation = store.findConversation(request.params.conversationId);
    const sandboxed = conversation !== undefined && sandboxOfConversation(store, conversation) !== null;
    const workspacePath = conversation ? store.findWorkspace(conversation.workspaceId)?.path : undefined;
    const allowedRoots = sandboxed ? [...(workspacePath ? [workspacePath] : []), tmpdir()] : undefined;
    const image = await localImage(new URL(request.url).searchParams.get("path") ?? "", { allowedRoots });
    if (!image) return new Response("not found", { status: 404 });
    return new Response(image.bytes, { headers: { "Content-Type": image.mimeType, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
  }

  /** A file a link led to, for the page on another computer that shows it. */
  async function serveShownFile(request: Bun.BunRequest<"/conversations/:conversationId/files/:grant">) {
    const { conversationId, grant } = request.params;
    const refused = refusedAttachmentRequest(request, conversationId);
    return refused ?? grantedFileResponse(fileGrants, conversationId, grant);
  }

  /** A picture of an official plugin at work, from the catalog, through the host so the page's image policy lets it show. */
  async function servePluginScreenshot(request: Request) {
    const refused = refusedPageRequest(request);
    if (refused) return refused;
    const image = await catalog.screenshot(new URL(request.url).searchParams.get("url") ?? "");
    if (!image) return new Response("not found", { status: 404 });
    return new Response(image.bytes, { headers: { "Content-Type": image.mimeType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  }

  /** A picture an installed plugin's plugin.json lists, from its folder, which a linked plugin may change at any time. */
  async function serveInstalledPluginPicture(request: Request) {
    const refused = refusedPageRequest(request);
    if (refused) return refused;
    const asked = new URL(request.url).searchParams;
    const picture = await plugins.picture(asked.get("folder") ?? "", asked.get("path") ?? "");
    if (!picture) return new Response("not found", { status: 404 });
    return new Response(picture.bytes, { headers: { "Content-Type": picture.mimeType, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
  }

  async function followFileLink({ conversationId, path, ownerAgreed }: FileLink, showsItself: boolean, reply: (message: ServerMessage) => void) {
    if (!showsItself) return conversations.changes.openFile(conversationId, path, ownerAgreed === true);
    const file = await conversations.changes.fileToShow(conversationId, path, ownerAgreed === true);
    reply({ type: "files.shown", file: { ...file, grant: fileGrants.grant(conversationId, file.path) } });
  }

  async function sendRemoteOpenInEditor(conversationId: string, project: string, file: string, line: number, reply: (message: ServerMessage) => void) {
    let shownFile: ShownFile | undefined;
    let fileProblem: DescribedProblem | undefined;
    try {
      const shown = await conversations.changes.fileToShow(conversationId, file, true);
      shownFile = { ...shown, line, grant: fileGrants.grant(conversationId, shown.path) };
    } catch (error) {
      fileProblem = problemFieldsOf(error, errorMessage(error));
    }
    reply({
      type: "files.open-in-editor",
      conversationId,
      project,
      file,
      line,
      ...(shownFile && { shownFile }),
      ...(fileProblem && fileProblem),
    });
  }

  const listedCanvas = (conversationId: string) => canvas.list(conversationId).map((item) => (item.kind === "plugin" ? canvasPlugins.listed(item) : item));

  /** A phone that held events within the latest turns gets only what came after them; otherwise the latest turns, and earlier ones when it asks. */
  const lowDataHistory = (conversationId: string, subscription: LowDataSubscription): ServerMessage =>
    lowDataHistoryMessage(store, conversationId, listedCanvas(conversationId), subscription);

  /** A page gets the newest turns first, a part at a time, and earlier ones as it asks. */
  function pageHistory(conversationId: string): ServerMessage {
    const { events, hasEarlier } = pageHistoryBefore(store, conversationId, Number.MAX_SAFE_INTEGER);
    return { type: "conversation.history", conversationId, events, canvas: listedCanvas(conversationId), hasEarlier };
  }

  /** The desktop app listens on /notifications with the same token and origin as the pages, and hears only system notifications. */
  function upgradeBrowser(request: Request, server: Bun.Server<SocketData>, role: SocketData["role"]) {
    if (!hasAllowedHost(request)) return new Response("forbidden host", { status: 403 });
    const signedIn = signedInCaller(request, { openToPeople: SOCKETS_OPEN_TO_PEOPLE.has(role) });
    if (signedIn instanceof Response) return signedIn;
    if (!isPageOrigin(request)) return new Response("forbidden origin", { status: 403 });
    const readsDeflatedMessages = request.headers.has(DEFLATED_MESSAGES_HEADER);
    const { searchParams } = new URL(request.url);
    const readsProfileLaunch = signedIn.isOwner && searchParams.has(PROFILE_LAUNCH_PARAMETER);
    const desktopAppCode = role === "notifier" ? searchParams.get(DESKTOP_APP_CODE_PARAMETER) : null;
    if (!tunnelEnds.has(request)) rememberAddressUsed(request.headers.get("host"));
    const data = socketData(role, signedIn, canvasAssetsOriginFor(request), clientAddressOf(request, server), readsDeflatedMessages, readsProfileLaunch, desktopAppCode);
    const upgraded = server.upgrade(request, { data });
    return upgraded ? undefined : new Response("upgrade failed", { status: 400 });
  }

  /** Its invites are withdrawn, and the people it leaves in no room are signed out. */
  function deleteRoom(roomId: string) {
    endBrowserReadersOf(roomId);
    const waitedAtItsDoor = roomInvites.joiners().flatMap((joiner) => (joiner.roomId === roomId ? [joiner.personId] : []));
    roomInvites.withdrawAllInto(roomId).forEach((withdrawn) => p2p?.inviteWithdrawn(withdrawn));
    rooms.delete(roomId);
    apps.revokeRoomMedia(roomId);
    roomPresence.roomGone(roomId);
    sendRoomInvitesToEveryPage();
    roomJoinersChanged(...waitedAtItsDoor);
    signOutPeopleInNoRoom(store.peopleInNoRoom(waitedAtItsDoor));
    p2p?.sharesChanged();
  }

  const endExpiredShares = () => store.sharesExpiredBy(Date.now()).forEach(deleteRoom);

  /**
   * The share becomes a room: its invites, made for people who would only read, go, and its own agents are told of the
   * conversation as far and as its readers read it. Browsers let in to read the share read on in it as guests, and no
   * new one comes in. When it shows the conversation, the room shows it so to everyone in it.
   */
  function convertShareToRoom({ roomId, showsConversation, ...conversion }: Extract<ClientMessage, { type: "room.convert-share" }>) {
    const share = store.findRoom(roomId)?.shares;
    if (!share) throw new HostProblemError({ code: "room-not-a-share" });
    const conversation = store.findConversation(share.conversationId);
    if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
    const startedFrom = shareBecomingRoom(
      roomId,
      conversation,
      store.listEvents(conversation.id),
      canvas.list(conversation.id),
      share.visibility,
      scrubbingOf(store, conversation, config.browserToken),
      showsConversation === true,
    );
    const readingInBrowsers = store.browserReadersIn(roomId);
    const roles: Record<string, RoomRole> = { ...conversion.roles, ...Object.fromEntries(readingInBrowsers.map((personId) => [personId, "guest"])) };
    rooms.convertShare(roomId, { ...conversion, roles }, startedFrom);
    browserReaders.shareEnded(roomId);
    store.setShareLinkSecret(roomId, null);
    endLinkReadersOf(roomId);
    if (readingInBrowsers.length === 0) store.forgetShareKey(roomId);
    const waitedAtItsDoor = store.deleteRoomJoinersIn(roomId);
    roomInvites.withdrawAllInto(roomId).forEach((withdrawn) => p2p?.inviteWithdrawn(withdrawn));
    sendRoomInvitesToEveryPage();
    roomJoinersChanged(...waitedAtItsDoor);
    signOutPeopleInNoRoom(store.peopleInNoRoom(waitedAtItsDoor));
    store.pruneUnusedPeople();
    p2p?.sharesChanged();
  }

  /** Deleting a conversation closes the tasks its plugin tools started and its side chats with it, which share its worktree, and stops sharing it and its pages. */
  function deleteConversation(conversationId: string, worktree: DeleteOptions = {}) {
    const deleting = store.findConversation(conversationId);
    if (!deleting) return;
    store.sharesOf(conversationId).forEach(({ id }) => deleteRoom(id));
    const startedFromRooms = store.roomsStartedFrom(conversationId);
    canvas.withdrawWaitingAsks(conversationId);
    terminals.closeConversation(conversationId);
    apps.forgetConversation(conversationId);
    fileGrants.forgetConversation(conversationId);
    conversations.delete(conversationId, worktree);
    startedFromRooms.forEach((roomId) => {
      if (store.findRoom(roomId)) rooms.publishRoom(roomId);
    });
    mcp.forget(conversationId);
    [...store.conversationsStartedBy(conversationId), ...store.sideChatsOf(conversationId)].forEach((closing) => deleteConversation(closing, worktree));
    workspaceSandboxes.conversationGone(deleting);
  }

  /** Deleting a conversation deletes its worktree and its delegated tasks', so any that hold uncommitted files asks first. */
  async function deleteConversationOrAsk(socket: BrowserSocket, conversationId: string, discardsUncommitted: boolean) {
    const lost = discardsUncommitted ? [] : await conversations.worktreesLostWith(conversationId);
    const uncommittedFiles = lost.reduce((sum, { uncommittedFiles }) => sum + uncommittedFiles, 0);
    if (uncommittedFiles === 0) return deleteConversation(conversationId);
    hub.send(socket, { type: "conversation.delete-asks", conversationId, uncommittedFiles, branches: lost.map(({ worktree }) => worktree.branch) });
  }

  /** Deleting conversations together, as a workspace's Older fold does, asks once for all the uncommitted files their worktrees hold. */
  async function deleteConversationsOrAsk(socket: BrowserSocket, conversationIds: string[], discardsUncommitted: boolean) {
    const resting = conversations.stillResting(conversationIds);
    const lost = discardsUncommitted ? [] : await conversations.worktreesLostWith(...resting);
    const uncommittedFiles = lost.reduce((sum, { uncommittedFiles }) => sum + uncommittedFiles, 0);
    if (uncommittedFiles > 0) return hub.send(socket, { type: "conversations.delete-asks", conversationIds: resting, uncommittedFiles, branches: lost.map(({ worktree }) => worktree.branch) });
    resting.forEach((id) => deleteConversation(id, { keepsUncommittedWork: !discardsUncommitted }));
  }

  function deleteWorkspace(workspaceId: string, { keepsUncommittedWork = false } = {}) {
    conversations
      .list()
      .filter((conversation) => conversation.workspaceId === workspaceId)
      .forEach((conversation) => deleteConversation(conversation.id, { keepsUncommittedWork }));
    apps.forgetWorkspace(workspaceId);
    workspaceSandboxes.workspaceGone(workspaceId);
    sandboxImageFiles.workspaceGone(workspaceId);
    store.deleteWorkspace(workspaceId);
    hub.broadcast({ type: "workspace.deleted", workspaceId });
  }

  /**
   * Removing a workspace deletes its conversations' worktrees, so one holding uncommitted files asks first. One that rooms
   * work in stays: the owner gives each room another workspace, or deletes it, first.
   */
  async function deleteWorkspaceOrAsk(socket: BrowserSocket, workspaceId: string, discardsUncommitted: boolean) {
    rooms.assertNoneWorkIn(workspaceId);
    const uncommittedFiles = discardsUncommitted ? 0 : await conversations.uncommittedFilesLostInWorkspace(workspaceId);
    if (uncommittedFiles > 0) return hub.send(socket, { type: "workspace.delete-asks", workspaceId, uncommittedFiles });
    deleteWorkspace(workspaceId, { keepsUncommittedWork: !discardsUncommitted });
  }

  const sidebarNow = (): SidebarNow => ({ workspaces: store.listWorkspaces(), groups: store.listWorkspaceGroups() });

  /** Tells every window of the workspaces and groups whose place in the sidebar changed since `before`: their position, or their group. */
  function broadcastSidebarChanges(before: ReturnType<typeof sidebarNow>) {
    const placeOf = ({ position, groupId }: Workspace) => `${position} ${groupId}`;
    const groupPlaceOf = ({ position, parentId }: WorkspaceGroup) => `${position} ${parentId}`;
    const workspacePlaces = new Map(before.workspaces.map((workspace) => [workspace.id, placeOf(workspace)]));
    const groupPlaces = new Map(before.groups.map((group) => [group.id, groupPlaceOf(group)]));
    const now = sidebarNow();
    now.workspaces.filter((workspace) => workspacePlaces.get(workspace.id) !== placeOf(workspace)).forEach((workspace) => hub.broadcast({ type: "workspace.upserted", workspace }));
    now.groups.filter((group) => groupPlaces.get(group.id) !== groupPlaceOf(group)).forEach((group) => hub.broadcast({ type: "workspace-group.upserted", group }));
  }

  /** Without a group a workspace keeps its own, and lands near the workspace named if that is in another. */
  function moveWorkspace(workspaceId: string, groupId: string | null | undefined, beforeWorkspaceId: string | null, beforeGroupId: string | null) {
    const before = sidebarNow();
    const moving = before.workspaces.find(({ id }) => id === workspaceId);
    if (!moving) throw new HostProblemError({ code: "moving-workspace-gone" });
    const landsIn = groupId === undefined ? moving.groupId : groupId;
    if (groupId !== undefined) {
      checkLanding(before, groupId, beforeWorkspaceId, beforeGroupId);
      store.setWorkspaceGroup(workspaceId, groupId);
    }
    const workspaces = before.workspaces.map((workspace) => (workspace.id === workspaceId ? { ...workspace, groupId: landsIn } : workspace));
    store.setSidebarOrder(sidebarIdsAfterMove(workspaces, before.groups, workspaceId, beforeGroupId ?? beforeWorkspaceId));
    broadcastSidebarChanges(before);
  }

  function groupName(name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new HostProblemError({ code: "group-needs-name" });
    return trimmed;
  }

  function createWorkspaceGroup(name: string, parentId: string | null) {
    if (parentId !== null && !store.findWorkspaceGroup(parentId)) throw new HostProblemError({ code: "group-gone" });
    const group = store.insertWorkspaceGroup({ id: crypto.randomUUID(), name: groupName(name), parentId, createdAt: Date.now() });
    hub.broadcast({ type: "workspace-group.upserted", group });
  }

  function renameWorkspaceGroup(groupId: string, name: string) {
    store.renameWorkspaceGroup(groupId, groupName(name));
    const group = store.findWorkspaceGroup(groupId);
    if (group) hub.broadcast({ type: "workspace-group.upserted", group });
  }

  function moveWorkspaceGroup(groupId: string, parentId: string | null, beforeGroupId: string | null, beforeWorkspaceId: string | null) {
    const before = sidebarNow();
    checkGroupMove(before, groupId, parentId, beforeWorkspaceId, beforeGroupId);
    store.setWorkspaceGroupParent(groupId, parentId);
    const groups = before.groups.map((group) => (group.id === groupId ? { ...group, parentId } : group));
    store.setSidebarOrder(sidebarIdsAfterMove(before.workspaces, groups, groupId, beforeGroupId ?? beforeWorkspaceId));
    broadcastSidebarChanges(before);
  }

  function deleteWorkspaceGroup(groupId: string) {
    const before = sidebarNow();
    store.deleteWorkspaceGroup(groupId);
    broadcastSidebarChanges(before);
    hub.broadcast({ type: "workspace-group.deleted", groupId });
  }

  let claudeProgram = claudeProgramReport(store.claudeProgramSetting(), null, null);
  const lookUpClaudeProgram = claudeProgramLookUps((program) => {
    claudeProgram = program;
    hub.broadcast({ type: "settings.claude-program", claudeProgram });
  });
  void lookUpClaudeProgram(store.claudeProgramSetting());
  conversations.hearAgentUpdatesWith((harness) => {
    if (harness === "claude") void lookUpClaudeProgram(store.claudeProgramSetting());
  });

  /** Claude Code agents start again with the new program; turns they were running stop, as when a profile changes. */
  function setClaudeProgram(path: string) {
    store.setClaudeProgramSetting(path.trim());
    conversations.restartClaudeAgents();
    return lookUpClaudeProgram(store.claudeProgramSetting());
  }

  function setMachineName(name: string) {
    store.setMachineNameSetting(name);
    hub.broadcast({ type: "settings.machine-name", machineName: store.machineNameSetting() });
  }

  function setPushRelay(relay: PushRelayRequest) {
    pushes.chooseRelay(relay);
    hub.broadcast({ type: "settings.push-relay", pushRelay: pushes.relaySetting() });
  }

  function setGifSearch(settings: GifSearchSettingsRequest) {
    const updated = roomGifs.saveSetting(settings);
    hub.broadcast({ type: "settings.gif-search", gifSearch: updated });
  }

  function setEditor(setting: EditorSetting) {
    if (!isEditorSetting(setting)) throw new HostProblemError({ code: "unknown-editor" });
    const blankCommand = setting.editor === "custom" && !setting.command.trim();
    store.setEditorSetting(blankCommand ? { editor: "first-found" } : setting.editor === "custom" ? { editor: "custom", command: setting.command.trim() } : setting);
    hub.broadcast({ type: "settings.editor", editor: editorState(store.editorSetting()) });
  }

  const terminalShellsNow = () => terminalShellState(loginShell, agentEnvironment(hostEnvironment()), store.terminalShellSetting());

  function setTerminalShell(shell: TerminalShellSetting) {
    if (!isTerminalShellSetting(shell)) throw new Error("Unknown terminal shell.");
    store.setTerminalShellSetting(shell);
    hub.broadcast({ type: "settings.terminal-shells", terminalShells: terminalShellsNow() });
  }

  const sandboxEnginesNow = () => sandboxEngines.now();
  const tellSandboxEngines = () => hub.broadcast({ type: "settings.sandbox-engines", sandboxEngines: sandboxEnginesNow() });

  function setSandboxEngine(engine: SandboxKind | null) {
    if (engine !== null && !sandboxEnginesNow().found.some(({ kind }) => kind === engine)) throw new HostProblemError({ code: "unknown-sandbox-engine", value: String(engine) });
    store.setSandboxEngineSetting(engine);
    tellSandboxEngines();
  }

  function setSandboxBaseImage(baseImage: string | null) {
    if (baseImage !== null && !isImageName(baseImage)) throw new HostProblemError({ code: "not-an-image-name", value: String(baseImage).slice(0, 300) });
    if (baseImage === store.sandboxBaseImageSetting()) return;
    store.setSandboxBaseImageSetting(baseImage);
    hub.broadcast({ type: "settings.sandbox-base-image", baseImage });
    const runsOnTheDefault = (owner: SandboxOwner) => sandboxImageFiles.imageOf(owner)?.baseImage === null;
    store
      .listWorkspaces()
      .filter(({ id }) => workspaceSandboxActive(store, id) && runsOnTheDefault(workspaceSandbox(id)))
      .forEach(({ id }) => workspaceSandboxes.sandboxImageChanged(id));
    store
      .listRooms()
      .filter(({ id, sandbox }) => sandbox.on && runsOnTheDefault(roomSandbox(id)))
      .forEach(({ id }) => rooms.sandboxImageChanged(id));
  }

  /** What Mirador keeps for sandboxes, once what was asked removed went, where something was; what went wrong where it didn't, or where nothing could be listed. */
  async function keptForSandboxes(removed: SandboxKept | null): Promise<{ disk: SandboxDisk | null; problem: string | null }> {
    try {
      const problem = removed ? await sandboxes.removeKept(removed) : null;
      const disk = await sandboxes.keptOnDisk(sandboxesOnOf(store), await agentToolsByProfile(store.listProfiles(), store.claudeProgramSetting()));
      return { disk, problem };
    } catch (error) {
      return { disk: null, problem: messageOf(error) };
    }
  }

  async function askSandboxEnginesAgain() {
    if (await sandboxEngines.askAgain()) tellSandboxEngines();
  }

  function setScriptProgram(program: string) {
    store.setScriptProgramSetting(program.trim());
    hub.broadcast({ type: "settings.script-program", scriptProgram: store.scriptProgramSetting() });
  }

  /**
   * No one may take a name that reads as one the host and pages say in an author's place, or as another person's they
   * see: the owner sees everyone, a person the owner and the people of their rooms, whose agents' names they may not take
   * either. A person other than the owner may change it only so often, and may not take a name that shows its letters in
   * another order than they are written or mixes alphabets in a word. What they write is kept as everyone reads it.
   */
  function setOwnProfile(personId: string, name: string, color: Pastel | null) {
    if (color !== null && !isPastel(color)) throw new HostProblemError({ code: "unknown-colour", value: color });
    if (personId === store.ownerId()) {
      const named = personName(name);
      const renamed = named !== store.listPeople().find(({ id }) => id === personId)?.name;
      if (renamed && (readsAsMiradorsWords(named) || nameTaken(named, [...namesOfPeopleBut(personId), ...broughtAgentNamesIn(store, store.listRooms())]))) {
        throw new HostProblemError({ code: "person-name-taken" });
      }
      return keepOwnProfile(personId, named, color);
    }
    if (!changingOwnProfile.allows(personId)) throw new HostProblemError({ code: "profile-changing-too-fast" });
    const refused = nameRefused(name);
    if (refused) throw new HostProblemError({ code: refused });
    const named = personName(shownAsWritten(name));
    if (readsAsMiradorsWords(named) || nameTaken(named, namesOthersGoBy(store, personId)) || !rooms.broughtAgentsFreeUnder(personId, named)) throw new HostProblemError({ code: "person-name-taken" });
    keepOwnProfile(personId, named, color);
    if (store.forgetNameClashesOf(personId)) store.roomsOf(personId).forEach((room) => rooms.publishRoom(room.id));
  }

  function keepOwnProfile(personId: string, name: string, color: Pastel | null) {
    store.setPersonProfile(personId, { name, color });
    hub.broadcast({ type: "people.listed", people: store.listPeople() });
  }

  const namesOfPeopleBut = (personId: string) => store.listPeople().flatMap(({ id, name }) => (id === personId ? [] : [name]));

  /** The picture every page shows next to the user's messages; null leaves the person icon. */
  function setAvatar(image: string | null) {
    const problem = image === null ? null : avatarProblem(image);
    if (problem) throw new Error(problem);
    store.setAvatarSetting(image);
    hub.broadcast({ type: "settings.avatar", image });
    hub.broadcast({ type: "people.listed", people: store.listPeople() });
    watch.syncOwnAvatar();
  }

  /** A person's own profile picture, shown in the rooms they share; null takes it off. */
  function setOwnAvatar(personId: string, image: string | null) {
    if (personId === store.ownerId()) return setAvatar(image);
    if (store.roomsOf(personId).length === 0) return;
    if (!changingOwnAvatar.allows(personId)) throw new HostProblemError({ code: "profile-changing-too-fast" });
    const problem = image === null ? null : avatarProblem(image);
    if (problem) throw new Error(problem);
    store.setPersonAvatar(personId, image);
    hub.broadcast({ type: "people.listed", people: store.listPeople() });
  }

  /** Conversations pick it up when their session next starts or resumes. */
  function setCanvasUse(canvasUse: CanvasUse) {
    if (!isCanvasUse(canvasUse)) throw new HostProblemError({ code: "unknown-canvas-use", value: String(canvasUse) });
    store.setCanvasUse(canvasUse);
    hub.broadcast({ type: "settings.canvas-use", canvasUse });
  }

  function setRoomInvitesConnect(connect: RoomInviteConnect) {
    if (!isRoomInviteConnect(connect)) throw new Error(`There is no way for room invites to connect called "${connect}".`);
    store.setRoomInvitesConnect(connect);
    sendDevicesToEveryPage();
  }

  function setBrowserLinksConnect(connect: RoomInviteConnect) {
    if (!isRoomInviteConnect(connect)) throw new Error(`There is no way for browser links to connect called "${connect}".`);
    store.setBrowserLinksConnect(connect);
    sendDevicesToEveryPage();
  }

  /** The share's link for browsers, the way Settings name when it works now, else the other: none when neither does. */
  function browserLinkOf(roomId: string): { link: string | null; connect: RoomInviteConnect | null; openLink: boolean } {
    const isShare = isShareRoom(store.findRoom(roomId));
    const shareKey = isShare ? store.shareKeyOf(roomId) : undefined;
    const linkSecret = isShare ? store.shareLinkSecretOf(roomId) : null;
    const origins: Record<RoomInviteConnect, string | null> = { address: config.publicOrigin ?? null, "peer-to-peer": p2p?.browserPageOrigin() ?? null };
    const connect = shareKey ? inviteConnectFor(store.browserLinksConnect(), { address: origins.address !== null, "peer-to-peer": origins["peer-to-peer"] !== null }) : null;
    return connect ? { link: shareLink(origins[connect]!, shareKey!, linkSecret), connect, openLink: linkSecret !== null } : { link: null, connect: null, openLink: linkSecret !== null };
  }

  /** Turns open secret-link access on or off for a share, or rotates its secret; turning off or rotating disconnects link readers immediately. */
  function setShareBrowserAccess(roomId: string, openLink: boolean, rotate = false) {
    if (!isShareRoom(store.findRoom(roomId))) throw new HostProblemError({ code: "room-not-a-share" });
    const current = store.shareLinkSecretOf(roomId);
    if (!openLink) {
      store.setShareLinkSecret(roomId, null);
      if (current !== null) endLinkReadersOf(roomId);
    } else if (current === null || rotate) {
      store.setShareLinkSecret(roomId, newLinkSecret());
      if (current !== null) endLinkReadersOf(roomId);
    }
    return browserLinkOf(roomId);
  }

  /**
   * An invite into the room that carries one way to this machine, the one asked for: its peer-to-peer tunnel and no
   * address, or its address and no tunnel. One that can't be made that way is withdrawn at once, and says why.
   */
  async function inviteIntoRoom({ roomId, role, connect, seats, letsIn, lifetime }: Extract<ClientMessage, { type: "room.invite" }>) {
    if (!isRoomInviteConnect(connect)) throw new Error(`There is no way for room invites to connect called "${connect}".`);
    const publicOrigin = config.reachability.publicAddress?.origin ?? null;
    if (connect === "address" && !publicOrigin) throw new HostProblemError({ code: "room-invite-needs-address" });
    if (connect === "peer-to-peer" && !p2p) throw new HostProblemError({ code: "room-invite-needs-peer-to-peer" });
    const invited = invitedInto(store.findRoom(roomId), { role, letsIn });
    const { invite, code } = roomInvites.invite(roomId, invited.role, seats, invited.letsIn, lifetime);
    sendRoomInvitesToEveryPage();
    if (connect === "address") return { invite, text: roomInviteText(code, { origin: publicOrigin!, authorityFingerprint, machineName: store.machineName() }) };
    const tunnel = await roomInvites.tunnelFor(code, invite.expiresAt, p2p);
    if (tunnel) return { invite, text: roomInviteText(code, { tunnel }) };
    roomInvites.withdraw(invite.id);
    sendRoomInvitesToEveryPage();
    throw new HostProblemError({ code: "room-invite-needs-peer-to-peer" });
  }

  function setKeepDeletedCanvas(keep: KeepDeletedCanvas) {
    if (!isKeepDeletedCanvas(keep)) throw new HostProblemError({ code: "unknown-keep-deleted-canvas", value: String(keep) });
    store.setKeepDeletedCanvas(keep);
    store.forgetExpiredDeletedCanvases();
    hub.broadcast({ type: "settings.keep-deleted-canvas", keep });
  }

  function setReminderMorning(minutes: number) {
    if (!isMorningMinutes(minutes)) throw new HostProblemError({ code: "morning-not-valid" });
    store.setReminderMorning(minutes);
    hub.broadcast({ type: "settings.reminder-morning", minutes });
  }

  function setOlderAfter(olderAfter: OlderAfter) {
    if (!isOlderAfter(olderAfter)) throw new HostProblemError({ code: "unknown-older-after", value: String(olderAfter) });
    store.setOlderAfter(olderAfter);
    hub.broadcast({ type: "settings.older-after", olderAfter });
  }

  function setShareLasting(lasting: ShareLasting) {
    if (!isShareLasting(lasting)) throw new HostProblemError({ code: "unknown-share-lasting", value: String(lasting) });
    store.setShareLasting(lasting);
    hub.broadcast({ type: "settings.share-lasting", lasting });
  }

  function shareConversation({ conversationId, name, untitled, visibility, lasting }: { conversationId: string; name: string; untitled: string; visibility: ShareVisibility; lasting: ShareLasting | null }) {
    if (!isShareVisibility(visibility)) throw new HostProblemError({ code: "unknown-share-visibility", value: String(visibility) });
    if (lasting !== null && !isShareLasting(lasting)) throw new HostProblemError({ code: "unknown-share-lasting", value: String(lasting) });
    const conversation = store.findConversation(conversationId);
    if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
    const before = store.shareOf(conversationId)?.shares;
    const expiresAt = shareExpiresAfterSaving(lasting, before, store.shareLasting(), Date.now());
    const share = rooms.share(conversationId, shareName(name, untitled, scrubbingOf(store, conversation, config.browserToken)), { visibility, expiresAt });
    if (!store.shareKeyOf(share.id)) store.setShareKey(share.id, newShareKey());
    p2p?.sharesChanged();
    if (before && before.visibility !== visibility) showReadersAnew(conversation);
    return share;
  }

  /** Shares the page the agent showed, named by its title, scrubbed as the conversation's readers would see it, or changes until when. */
  function sharePage({ itemId, untitled, lasting }: { itemId: string; untitled: string; lasting: ShareLasting | null }) {
    if (lasting !== null && !isShareLasting(lasting)) throw new HostProblemError({ code: "unknown-share-lasting", value: String(lasting) });
    const item = store.findCanvasItem(itemId);
    const conversation = item && store.findConversation(item.conversationId);
    if (!conversation) throw new HostProblemError({ code: "conversation-gone" });
    if (item.kind !== "show") throw new HostProblemError({ code: "canvas-page-not-shareable" });
    const expiresAt = shareExpiresAfterSaving(lasting, store.pageShareOf(itemId)?.sharesPage, store.shareLasting(), Date.now());
    const share = rooms.sharePage(itemId, shareName(item.title, untitled, scrubbingOf(store, conversation, config.browserToken)), expiresAt);
    if (!store.shareKeyOf(share.id)) store.setShareKey(share.id, newShareKey());
    p2p?.sharesChanged();
    return share;
  }

  /** The readers following a shared conversation get it again from its start as the share shows it now, which takes back what it no longer shows. */
  function showReadersAnew(conversation: Conversation) {
    const follows = (socket: BrowserSocket) => !socket.data.isOwner && socket.data.subscriptions.has(conversation.id);
    hub.publishWhere(follows, { type: "conversation.upserted", conversation });
    hub.publishWhere(follows, pageHistory(conversation.id));
  }

  function setConversationsShown(shown: ConversationsShown) {
    if (!isConversationsShown(shown)) throw new HostProblemError({ code: "unknown-conversations-shown", value: String(shown) });
    store.setConversationsShown(shown);
    hub.broadcast({ type: "settings.conversations-shown", shown });
  }

  function setSideChatAccess(sideChatAccess: SideChatAccess) {
    if (!isSideChatAccess(sideChatAccess)) throw new HostProblemError({ code: "unknown-side-chat-access", value: String(sideChatAccess) });
    store.setSideChatAccess(sideChatAccess);
    hub.broadcast({ type: "settings.side-chat-access", sideChatAccess });
  }

  function setConversationOrder(order: ConversationOrder) {
    if (!isConversationOrder(order)) throw new HostProblemError({ code: "unknown-conversation-order", value: JSON.stringify(order) });
    store.setChosenConversationOrder(order);
    hub.broadcast({ type: "settings.conversation-order", order });
  }

  function setKeepAwake(setting: KeepAwake) {
    if (!isKeepAwake(setting)) throw new HostProblemError({ code: "unknown-keep-awake", value: String(setting) });
    store.setKeepAwake(setting);
    keepAwake.setKeepAwake(setting);
    hub.broadcast({ type: "settings.keep-awake", keepAwake: setting });
  }

  const markedPluginUpdates = () => readyPluginUpdates.marked(pluginUpdates.current ?? []);

  /** The updates found so far go in by themselves from now on, or, back to asking, none does. */
  function setPluginUpdateMode(mode: PluginUpdateMode) {
    if (!isPluginUpdateMode(mode)) throw new HostProblemError({ code: "unknown-plugin-update-mode", value: String(mode) });
    store.setPluginUpdateMode(mode);
    if (mode === "ask") readyPluginUpdates.discardAll();
    hub.broadcast({ type: "settings.plugin-update-mode", mode });
    hub.announcePluginUpdates(markedPluginUpdates());
    if (mode !== "ask") void readyPluginUpdates.prepare(pluginUpdates.current ?? []);
  }

  function setAgentsWithoutUpdateNotices(harnesses: UpdatableHarness[]) {
    if (!isAgentList(harnesses)) throw new HostProblemError({ code: "unknown-agent", agent: String(harnesses) });
    store.setAgentsWithoutUpdateNotices(harnesses);
    hub.broadcast({ type: "settings.agents-without-update-notices", harnesses: store.agentsWithoutUpdateNotices() });
  }

  function setAgentUpdateNotices(harness: UpdatableHarness, notices: boolean) {
    const others = store.agentsWithoutUpdateNotices().filter((each) => each !== harness);
    setAgentsWithoutUpdateNotices(notices ? others : [...others, harness]);
  }

  async function setUpdatesByItself(folder: string, updatesByItself: boolean) {
    await readyPluginUpdates.setUpdatesByItself(folder, updatesByItself);
    hub.broadcast(await pluginsListed());
    if (updatesByItself) void readyPluginUpdates.prepare(pluginUpdates.current ?? []);
  }

  const manifestWorkspaceDefaults = () => ({ ...apps.manifestWorkspaceDefaults(), ...canvasPlugins.manifestWorkspaceDefaults() });

  const effectiveChosenOnly = () => effectivePluginsChosenOnly(store.pluginWorkspaceDefaults(), manifestWorkspaceDefaults());

  const isWorkspaceScopedPlugin = (plugin: string) => canvasPlugins.isWorkspaceScopedName(plugin) && apps.isWorkspaceScopedName(plugin);

  function setPluginWorkspaceDefaults(defaults: Record<string, WorkspacePluginDefault>) {
    const previousChosen = effectiveChosenOnly();
    store.setPluginWorkspaceDefaults(pluginWorkspaceDefaultsIn(defaults));
    const nextChosen = effectiveChosenOnly();
    if (previousChosen.join("\n") === nextChosen.join("\n")) return;
    const changed = [...new Set([...previousChosen.filter((name) => !nextChosen.includes(name)), ...nextChosen.filter((name) => !previousChosen.includes(name))])];
    const turnedOffByDefault = nextChosen.filter((name) => !previousChosen.includes(name));
    hub.broadcast({ type: "plugins.workspace-defaults", pluginsChosenOnly: nextChosen });
    if (turnedOffByDefault.length > 0) {
      for (const workspace of store.listWorkspaces()) {
        if (workspace.forBroughtAgents) continue;
        const disabled = turnedOffByDefault.filter((name) => !pluginEnabledInWorkspace(name, workspace, nextChosen));
        if (disabled.length > 0) apps.forgetWorkspaceApps(workspace.id, disabled);
      }
    }
    canvasPlugins.allWorkspacePluginsChanged(changed);
    mcp.toolsChangedForAllWorkspaces();
  }

  function setPluginWorkspaceDefault(plugin: string, defaultMode: WorkspacePluginDefault) {
    if (typeof plugin !== "string" || plugin.trim() === "" || !isWorkspacePluginDefault(defaultMode)) return;
    if (!isWorkspaceScopedPlugin(plugin)) return;
    const next = withPluginWorkspaceDefault(store.pluginWorkspaceDefaults(), plugin, defaultMode, manifestWorkspaceDefaults()[plugin] ?? "every");
    setPluginWorkspaceDefaults(next);
  }

  function setWorkspacePlugin(workspaceId: string, plugin: string, on: boolean | null) {
    if (typeof plugin !== "string" || plugin.trim() === "") return;
    if (!isWorkspaceScopedPlugin(plugin)) return;
    const workspace = store.findWorkspace(workspaceId);
    if (!workspace || workspace.forBroughtAgents) return;
    const chosenOnly = effectiveChosenOnly();
    const wasOn = pluginEnabledInWorkspace(plugin, workspace, chosenOnly);
    const nextPlugins = withWorkspacePluginTurned(workspace.plugins, plugin, on, chosenOnly);
    store.setWorkspacePlugins(workspaceId, nextPlugins);
    const updated = { ...workspace, plugins: nextPlugins };
    const nowOn = pluginEnabledInWorkspace(plugin, updated, chosenOnly);
    hub.broadcast({ type: "workspace.upserted", workspace: updated });
    if (wasOn && !nowOn) apps.forgetWorkspaceApps(workspaceId, [plugin]);
    if (wasOn !== nowOn) {
      canvasPlugins.workspacePluginsChanged(workspaceId, [plugin]);
      mcp.toolsChangedForWorkspace(workspaceId);
    }
  }

  function resetWorkspacePlugins(workspaceId: string) {
    const workspace = store.findWorkspace(workspaceId);
    if (!workspace || workspace.forBroughtAgents) return;
    const overridden = Object.keys(workspace.plugins ?? {});
    if (overridden.length === 0) return;
    const chosenOnly = effectiveChosenOnly();
    const disabledAfter = overridden.filter((name) => pluginEnabledInWorkspace(name, workspace, chosenOnly) && chosenOnly.includes(name));
    store.setWorkspacePlugins(workspaceId, {});
    hub.broadcast({ type: "workspace.upserted", workspace: { ...workspace, plugins: {} } });
    if (disabledAfter.length > 0) apps.forgetWorkspaceApps(workspaceId, disabledAfter);
    canvasPlugins.workspacePluginsChanged(workspaceId, overridden);
    mcp.toolsChangedForWorkspace(workspaceId);
  }

  canvas.enablesPluginsWith({
    enable: (workspaceId, plugin, conversationId, accepted) => {
      const workspace = store.findWorkspace(workspaceId);
      const title =
        canvasPlugins.pluginTitles()[plugin] ??
        apps.installed().find(({ name }) => name === plugin)?.title ??
        plugin;
      if (!workspace) return `${title} wasn't enabled because the workspace no longer exists.`;
      if (!accepted) return `${title} stays off in ${workspace.name}.`;
      setWorkspacePlugin(workspaceId, plugin, true);
      const handoff = [canvasPlugins.enabledHandoffText(plugin, conversationId), apps.enabledHandoffText(plugin)].filter(Boolean).join("\n\n");
      return [`${title} is now enabled in ${workspace.name} (live, no restart needed).`, handoff].filter(Boolean).join("\n\n");
    },
  });

  settingsImport.savesSettingsWith({
    canvasUse: setCanvasUse,
    keepDeletedCanvas: setKeepDeletedCanvas,
    keepAwake: setKeepAwake,
    reminderMorning: setReminderMorning,
    olderAfter: setOlderAfter,
    shareLasting: setShareLasting,
    conversationsShown: setConversationsShown,
    sideChatAccess: setSideChatAccess,
    roomInvitesConnect: setRoomInvitesConnect,
    browserLinksConnect: setBrowserLinksConnect,
    conversationOrder: setConversationOrder,
    pluginUpdateMode: setPluginUpdateMode,
    agentsWithoutUpdateNotices: setAgentsWithoutUpdateNotices,
    pluginWorkspaceDefaults: setPluginWorkspaceDefaults,
    sandboxBaseImage: setSandboxBaseImage,
    voice: saveVoiceSettings,
    updatesByItself: setUpdatesByItself,
    enableWorkspacePlugin: (workspaceId, plugin) => setWorkspacePlugin(workspaceId, plugin, true),
  });

  /** Settings hold what profiles launch their agents with, so only the pages that may read that move them. */
  async function answerAboutSettings<Answer>(socket: BrowserSocket, work: () => Promise<Answer>): Promise<{ answer: Answer | null } & (DescribedProblem | { problem: null })> {
    if (!socket.data.readsProfileLaunch) return { answer: null, ...described({ code: "only-own-pages-move-settings" }) };
    try {
      return { answer: await work(), problem: null };
    } catch (error) {
      return { answer: null, ...problemFieldsOf(error, errorMessage(error)) };
    }
  }

  const settingsAsText = async (includeSecrets: boolean) => {
    const pluginWorkspaceData = await collectPluginWorkspaceData(store, canvasPlugins.workspaceExporters(), { includeSecrets });
    return settingsFileText(exportedSettings(store, await pluginsOnDisk(plugins.folder), { includeSecrets, pluginWorkspaceData }));
  };

  function deletePromptTemplate(templateId: string) {
    store.deletePromptTemplate(templateId);
    hub.broadcast({ type: "prompt-template.deleted", templateId });
  }

  function colorWorkspace(workspaceId: string, color: Pastel | null) {
    if (color !== null && !isPastel(color)) throw new HostProblemError({ code: "unknown-workspace-colour", value: color });
    store.setWorkspaceColor(workspaceId, color);
    const workspace = store.findWorkspace(workspaceId);
    if (workspace) hub.broadcast({ type: "workspace.upserted", workspace });
  }

  async function createWorkspace(path: string, profileId: string | null, { existingOnly = false } = {}): Promise<Workspace> {
    const directory = existingOnly ? await existingDirectory(path) : await directoryToAdd(path);
    const existing = store.findWorkspaceByPath(directory) ?? (await onSameFolder(store.listWorkspaces(), directory));
    if (existing) {
      if (existingOnly && existing.forBroughtAgents) throw new Error("That folder is reserved for Mirador rooms.");
      return existing;
    }
    return insertWorkspaceOf(directory, profileId, store, config.dataDir);
  }

  /** Each answered on its own, so a folder on a slow disk holds up no other's icon. */
  const findWorkspaceIcons = (reply: (response: ServerMessage) => void) =>
    store
      .listWorkspaces()
      .filter(({ forBroughtAgents }) => !forBroughtAgents)
      .forEach(({ id, path }) => void workspaceIcon(path).then((icon) => reply({ type: "workspace.icon", workspaceId: id, icon })));

  const newestSessionList = newestOnly<BrowserSocket>();
  const newestSessionSearch = newestOnly<BrowserSocket>();

  async function dispatch(socket: BrowserSocket, message: ClientMessage) {
    const reply = (response: ServerMessage) => hub.send(socket, response);
    switch (message.type) {
      case "workspace.create": {
        const options = { existingOnly: message.existingOnly === true };
        if (!message.requestId) {
          hub.broadcast({ type: "workspace.upserted", workspace: await createWorkspace(message.path, message.profileId, options) });
          return;
        }
        try {
          const workspace = await createWorkspace(message.path, message.profileId, options);
          hub.broadcast({ type: "workspace.upserted", workspace });
          reply({ type: "workspace.created", requestId: message.requestId, workspace, problem: null });
        } catch (error) {
          reply({ type: "workspace.created", requestId: message.requestId, workspace: null, problem: messageOf(error) });
        }
        return;
      }
      case "workspace.delete":
        return deleteWorkspaceOrAsk(socket, message.workspaceId, message.discardsUncommitted ?? false);
      case "workspace.set-default-launch":
        return profiles.setWorkspaceDefault(message.workspaceId, message.launch, deviceOf(socket));
      case "workspace.move":
        return moveWorkspace(message.workspaceId, message.groupId, message.beforeWorkspaceId, message.beforeGroupId ?? null);
      case "workspace.set-color":
        return colorWorkspace(message.workspaceId, message.color);
      case "workspaces.find-icons":
        return findWorkspaceIcons(reply);
      case "workspace.set-worktree-settings":
        return conversations.setWorktreeSettings(message.workspaceId, message.newConversationsIn, message.worktreeSetup);
      case "workspace.set-side-chat-access":
        return conversations.setSideChatAccess(message.workspaceId, message.sideChatAccess);
      case "workspace.set-sandbox":
        return workspaceSandboxes.setSandbox(message.workspaceId, message.sandbox, message.bringConversationsIn === true, message.takeConversationsOut === true);
      case "workspace.set-sandbox-plugins":
        return workspaceSandboxes.setPlugins(message.workspaceId, message.plugins);
      case "workspace.set-plugin":
        return setWorkspacePlugin(message.workspaceId, message.plugin, message.on);
      case "workspace.reset-plugins":
        return resetWorkspacePlugins(message.workspaceId);
      case "workspace.check-sandbox":
        sandboxImageFiles.lookAt(message.workspaceId);
        return reply({ type: "workspace.sandbox-checked", requestId: message.requestId, workspaceId: message.workspaceId, ...(await workspaceSandboxes.sandboxCheck(message.workspaceId)) });
      case "workspace-group.create":
        return createWorkspaceGroup(message.name, message.parentId);
      case "workspace-group.rename":
        return renameWorkspaceGroup(message.groupId, message.name);
      case "workspace-group.move":
        return moveWorkspaceGroup(message.groupId, message.parentId, message.beforeGroupId, message.beforeWorkspaceId ?? null);
      case "workspace-group.delete":
        return deleteWorkspaceGroup(message.groupId);
      case "profile.save":
        return reply({ type: "profile.saved", requestId: message.requestId, profileId: profiles.save(message.profile).id });
      case "profile.delete":
        return profiles.delete(message.profileId);
      case "profile.remove-sandbox-sign-in":
        return profiles.removeSandboxSignIn(message.profileId);
      case "profile.turn-plugin":
        return void profiles.turnPlugin(message.profileId, message.plugin, message.on);
      case "profile.choices.get":
        return void conversations
          .profileChoices(message.profileId)
          .then((configOptions) => reply({ type: "profile.choices.got", requestId: message.requestId, profileId: message.profileId, configOptions }));
      case "profile.test":
        return void conversations.testProfile(message.profile).then(
          (result) => reply({ type: "profile.tested", requestId: message.requestId, result }),
          (error) => reply({ type: "profile.tested", requestId: message.requestId, result: { ok: false, ...failure(error) } }),
        );
      case "plugin.check-profile":
        return void canvasPlugins.checkProfile(message.plugin, message.profile).then(
          (answer) => reply({ type: "plugin.profile-checked", requestId: message.requestId, answer, problem: null }),
          (error) => reply({ type: "plugin.profile-checked", requestId: message.requestId, answer: null, problem: messageOf(error) }),
        );
      case "plugin.describe-settings":
        return void canvasPlugins.describeSettings(message.plugin, message.of).then((text) => reply({ type: "plugin.settings-described", requestId: message.requestId, text }));
      case "prompt-template.save":
        return savePromptTemplate(store, hub, message.template);
      case "prompt-template.delete":
        return deletePromptTemplate(message.templateId);
      case "settings.set-canvas-use":
        return setCanvasUse(message.canvasUse);
      case "settings.set-keep-awake":
        return setKeepAwake(message.keepAwake);
      case "settings.set-reminder-morning":
        return setReminderMorning(message.minutes);
      case "settings.set-conversation-order":
        return setConversationOrder(message.order);
      case "settings.set-older-after":
        return setOlderAfter(message.olderAfter);
      case "settings.set-share-lasting":
        return setShareLasting(message.lasting);
      case "settings.set-conversations-shown":
        return setConversationsShown(message.shown);
      case "settings.set-side-chat-access":
        return setSideChatAccess(message.sideChatAccess);
      case "settings.export": {
        const { answer: text, ...problem } = await answerAboutSettings(socket, () => settingsAsText(message.includeSecrets));
        return reply({ type: "settings.exported", requestId: message.requestId, text, ...problem });
      }
      case "settings.save-export": {
        const { answer: path, ...problem } = await answerAboutSettings(socket, async () =>
          saveExportedSettings(message.path, await settingsAsText(message.includeSecrets), { replace: message.replace }),
        );
        return reply({
          type: "settings.export-saved",
          requestId: message.requestId,
          path,
          ...problem,
          ...("problemAbout" in problem && problem.problemAbout?.code === "save-already-there" && { alreadyThere: true }),
        });
      }
      case "settings.plan-import": {
        const { answer: plan, ...problem } = await answerAboutSettings(socket, () => settingsImport.plan(message.text));
        return reply({ type: "settings.import-planned", requestId: message.requestId, plan, ...problem });
      }
      case "settings.import": {
        const { answer: report, ...problem } = await answerAboutSettings(socket, () => settingsImport.bringInChosen(message.text, message.items));
        return reply({ type: "settings.imported", requestId: message.requestId, report, ...problem });
      }
      case "settings.set-keep-deleted-canvas":
        return setKeepDeletedCanvas(message.keep);
      case "settings.set-room-invites-connect":
        return setRoomInvitesConnect(message.connect);
      case "settings.set-browser-links-connect":
        return setBrowserLinksConnect(message.connect);
      case "settings.set-claude-program":
        return setClaudeProgram(message.path);
      case "newer-version.check":
        return void newerVersion
          .lookNow()
          .then((failed) => reply({ type: "newer-version.checked", requestId: message.requestId, failure: failed?.problem ?? null, ...(failed?.problemAbout && { failureAbout: failed.problemAbout }) }));
      case "newer-version.pull":
        return void pullNewerVersion().then((pullFailure) => {
          newerVersion.recount();
          reply({ type: "newer-version.pulled", requestId: message.requestId, failure: pullFailure });
          // The pull rewrites the files this host bundles the page from while it still runs the old code: Bun's bundler can
          // catch them half written and keep that broken page, and a new page can't talk to an old host. A new host can.
          if (!pullFailure)
            restart.restart().catch((error: unknown) => {
              console.error(`restarting after the pull failed:`, error);
              reply({ type: "error", ...failure(error) });
            });
        });
      case "settings.set-script-program":
        return setScriptProgram(message.program);
      case "settings.set-sandbox-engine":
        return setSandboxEngine(message.engine);
      case "settings.ask-sandbox-engines":
        return askSandboxEnginesAgain();
      case "settings.set-sandbox-base-image":
        return setSandboxBaseImage(message.baseImage);
      case "settings.set-editor":
        return setEditor(message.setting);
      case "settings.set-terminal-shell":
        return setTerminalShell(message.shell);
      case "settings.set-machine-name":
        return setMachineName(message.machineName);
      case "settings.set-push-relay":
        return reply({ type: "settings.saved", requestId: message.requestId, ...problemSaving(() => setPushRelay(message.relay)) });
      case "settings.set-gif-search":
        return reply({ type: "settings.saved", requestId: message.requestId, ...problemSaving(() => setGifSearch(message.settings)) });
      case "push.register":
        if (socket.data.deviceId) pushes.register(socket.data.deviceId, message);
        return;
      case "push.unregister":
        if (socket.data.deviceId) pushes.unregister(socket.data.deviceId);
        return;
      case "notification.shown":
        if (socket.data.deviceId) pushes.shown(socket.data.deviceId, message.notificationId);
        return;
      case "settings.set-avatar":
        return setAvatar(message.image);
      case "person.set-own-avatar":
        return setOwnAvatar(socket.data.personId, message.image);
      case "person.set-own-profile":
        return reply({ type: "settings.saved", requestId: message.requestId, ...problemChanging(() => setOwnProfile(socket.data.personId, message.name, message.color)) });
      case "conversation.create":
        await conversations.start(message.workspaceId, message.launch, message.prompt, message.startsIn, socket.data.personId);
        return;
      case "sessions.list": {
        const signal = newestSessionList(socket);
        conversations
          .listSessionsInWorkspace(message.workspaceId, message.launch, signal)
          .then(({ sessions, failedSources }) =>
            reply({ type: "sessions.listed", requestId: message.requestId, sessions, ...(failedSources.length > 0 && { failedSources }) }),
          )
          .catch((error) => {
            if (!signal.aborted) reply({ type: "sessions.failed", requestId: message.requestId, ...failure(error) });
          });
        return;
      }
      case "sessions.search": {
        const signal = newestSessionSearch(socket);
        conversations
          .searchSessionsInWorkspace(message.workspaceId, message.launch, message.query, signal)
          .then(({ sessions, failedSources }) =>
            reply({ type: "sessions.searched", requestId: message.requestId, sessions, ...(failedSources.length > 0 && { failedSources }) }),
          )
          .catch((error) => {
            if (!signal.aborted) reply({ type: "sessions.failed", requestId: message.requestId, ...failure(error) });
          });
        return;
      }
      case "mentions.suggest":
        return reply({ type: "mentions.suggested", requestId: message.requestId, suggestions: await conversations.mentionSuggestions(message.conversationId, message.query) });
      case "slash-commands.list":
        return reply({ type: "slash-commands.listed", requestId: message.requestId, commands: conversations.slashCommands(message.conversationId) });
      case "prompt-history.list":
        return reply({
          type: "prompt-history.listed",
          requestId: message.requestId,
          prompts: conversations.typedElsewhere(message.conversationId),
          ...(message.ownBeforeSeq !== undefined && { ownEarlier: conversations.typedEarlierIn(message.conversationId, message.ownBeforeSeq) }),
        });
      case "conversation.rename": {
        conversations.rename(message.conversationId, message.title);
        const share = store.shareOf(message.conversationId);
        const renamed = share && store.findConversation(message.conversationId);
        if (share && renamed) rooms.rename(share.id, shareName(renamed.title, share.name, scrubbingOf(store, renamed, config.browserToken)));
        return;
      }
      case "conversation.set-favourite":
        return conversations.setFavourite(message.conversationId, message.favourite);
      case "conversation.set-reminder":
        return conversations.setReminder(message.conversationId, message.reminder);
      case "conversation.set-unread":
        return message.unread ? conversations.markUnread(message.conversationId) : conversations.markSeen(message.conversationId);
      case "conversation.set-profile":
        return conversations.setProfile(message.conversationId, message.profileId);
      case "conversation.adopt":
        await conversations.adopt(message.workspaceId, message.launch, message.session, message.mode);
        return;
      case "conversation.fork":
        conversations.fork(message.conversationId, message.throughTurnSeq, { title: message.title, summary: message.summary });
        return;
      case "conversation.check-fork":
        return reply({ type: "conversation.fork-checked", requestId: message.requestId, forkable: conversations.canFork(message.conversationId) });
      case "conversation.side-chat.start":
        try {
          return reply({
            type: "conversation.side-chat.started",
            requestId: message.requestId,
            sideChatId: conversations.startSideChat(message.conversationId, message.text, socket.data.personId).id,
          });
        } catch (error) {
          return reply({ type: "conversation.side-chat.failed", requestId: message.requestId, ...failure(error) });
        }
      case "conversation.set-side-chat-access":
        return conversations.switchSideChatAccess(message.conversationId, message.sideChatAccess);
      case "conversation.side-chat.promote":
        return conversations.promoteSideChat(message.conversationId);
      case "conversation.delete":
        return deleteConversationOrAsk(socket, message.conversationId, message.discardsUncommitted ?? false);
      case "conversations.delete":
        return deleteConversationsOrAsk(socket, message.conversationIds, message.discardsUncommitted ?? false);
      case "conversation.move":
        return conversations.move(message.conversationId, message.beforeConversationId);
      case "conversation.subscribe":
        socket.data.subscriptions.add(message.conversationId);
        if (message.lowData) {
          socket.data.lowDataSubscriptions.add(message.conversationId);
          return reply(lowDataHistory(message.conversationId, message.lowData));
        }
        socket.data.lowDataSubscriptions.delete(message.conversationId);
        return reply(pageHistory(message.conversationId));
      case "conversation.unsubscribe":
        socket.data.subscriptions.delete(message.conversationId);
        socket.data.lowDataSubscriptions.delete(message.conversationId);
        socket.data.sharedStreams.delete(message.conversationId);
        return;
      case "conversation.load-earlier": {
        const { conversationId, beforeSeq, turns, reaching } = message;
        if (turns === undefined) {
          const page = socket.data.isOwner ? pageHistoryBefore(store, conversationId, beforeSeq, reaching) : readersPageBefore(store, conversationId, beforeSeq);
          return reply({ type: "conversation.earlier", requestId: message.requestId, beforeSeq, ...page });
        }
        const { fromSeq, hasEarlier } = store.turnsBefore(conversationId, beforeSeq, turns);
        const events = lowDataEvents(conversationId, withChunksCoalesced(store.listEventsBetween(conversationId, fromSeq, beforeSeq)));
        return reply({ type: "conversation.earlier", requestId: message.requestId, conversationId, beforeSeq, events, hasEarlier });
      }
      case "conversation.find": {
        const { requestId, conversationId, query, caseSensitive, beforeSeq } = message;
        return reply({ type: "conversation.found", requestId, conversationId, entries: search.matchesBefore(conversationId, query, { caseSensitive }, beforeSeq) });
      }
      case "tool-raw-output.get": {
        const rawOutput = store.latestRawOutput(message.conversationId, message.toolCallId);
        if (socket.data.isOwner) return reply({ type: "tool-raw-output.got", requestId: message.requestId, rawOutput });
        const conversation = store.findConversation(message.conversationId);
        const scrubbing = conversation ? scrubbingOf(store, conversation, config.browserToken) : { secrets: [], places: [] };
        return reply({ type: "tool-raw-output.got", requestId: message.requestId, rawOutput: scrubbedRawOutput(rawOutput, scrubbing) });
      }
      case "room.started-from.load":
        return reply(
          startedFromPart(store, (conversation) => scrubbingOf(store, conversation, config.browserToken), socket.data.personId, { owners: canvas.assetsOrigins, readers: socket.data.canvasAssetsOrigin }, message),
        );
      case "room.shared-page.load":
        return reply(
          sharedPagePart(store, (conversation) => scrubbingOf(store, conversation, config.browserToken), socket.data.personId, { owners: canvas.assetsOrigins, readers: socket.data.canvasAssetsOrigin }, message),
        );
      case "tool-output.get": {
        const stored = store.findEvent(message.conversationId, message.seq);
        return reply({ type: "tool-output.got", requestId: message.requestId, content: stored ? wholeToolOutput(message.conversationId, stored) : [] });
      }
      case "conversation.prompt":
        conversations
          .send(message.conversationId, message.text, message.imageIds, { authorId: socket.data.personId, afterTurn: message.afterTurn })
          .catch((error) => reply({ type: "error", ...failure(error) }));
        return;
      case "conversation.run-command":
        return conversations.runCommand(message.conversationId, message.command, socket.data.personId);
      case "conversation.stop-command":
        return conversations.stopCommand(message.conversationId, message.commandId);
      case "conversation.drop-command-outputs":
        return conversations.dropCommandOutputs(message.conversationId, message.commandIds);
      case "conversation.queue.move":
        return conversations.moveQueuedMessage(message.conversationId, message.messageId, message.beforeMessageId);
      case "conversation.queue.remove":
        return conversations.removeQueuedMessage(message.conversationId, message.messageId);
      case "images.discard":
        return conversations.discardImages(message.conversationId, message.imageIds);
      case "conversation.queue.set-after-turn":
        return conversations.setQueuedMessageAfterTurn(message.conversationId, message.messageId, message.afterTurn);
      case "conversation.usage-limit.continue":
        return conversations.continueAfterUsageLimit(message.conversationId, { authorId: socket.data.personId });
      case "conversation.try-again":
        return conversations.tryAgainAfterError(message.conversationId, message.errorSeq, socket.data.personId);
      case "conversation.usage-limit.stop-waiting":
        return conversations.stopWaitingForUsageLimit(message.conversationId);
      case "conversation.job-wait.stop":
        return conversations.stopWaitingForJob(message.conversationId, message.waitId);
      case "conversation.plan-usage-alert.stop":
        return conversations.stopPlanUsageAlert(message.conversationId, message.alertId);
      case "conversation.async-task.stop":
        return conversations.stopAsyncTask(message.conversationId, message.asyncTaskId).catch((error) =>
          reply({ type: "error", ...failure(error) }),
        );
      case "conversation.async-task.dismiss":
        return conversations.dismissAsyncTask(message.conversationId, message.asyncTaskId);
      case "conversation.async-task.clear-finished":
        return conversations.clearFinishedAsyncTasks(message.conversationId);
      case "conversation.delegation.dismiss":
        return conversations.dismissDelegation(message.conversationId);
      case "conversation.delegation.clear-finished":
        return conversations.clearFinishedDelegations(message.conversationId, message.plugin);
      case "async-task.output.get":
        return reply({
          type: "async-task.output.got",
          requestId: message.requestId,
          text: conversations.asyncTaskOutput(message.conversationId, message.asyncTaskId),
        });
      case "conversation.cancel":
        canvas.withdrawWaitingAsks(message.conversationId);
        return conversations.cancel(message.conversationId, { force: message.force });
      case "conversation.revert-preview":
        return conversations
          .previewRevert(message.conversationId, message.seq)
          .then(({ plan, files, cannotUndo }) =>
            reply({ type: "conversation.revert-previewed", requestId: message.requestId, plan, ...(files && { files }), ...(cannotUndo && { cannotUndo: englishProblem(cannotUndo), cannotUndoAbout: cannotUndo }) }),
          )
          .catch((error) => reply({ type: "conversation.revert-failed", requestId: message.requestId, ...failure(error) }));
      case "conversation.revert":
        return conversations
          .revert(message.conversationId, message.seq)
          .then((plan) => reply({ type: "conversation.reverted", requestId: message.requestId, plan }))
          .catch((error) => reply({ type: "conversation.revert-failed", requestId: message.requestId, ...failure(error) }));
      case "conversation.rewind-preview":
        return conversations
          .previewRewind(message.conversationId, message.seq)
          .then(({ turnsLeaving, keptFrom, plan, files, cannotRewind, filesNote }) =>
            reply({
              type: "conversation.rewind-previewed",
              requestId: message.requestId,
              turnsLeaving,
              keptFrom,
              plan,
              ...(files && { files }),
              ...(cannotRewind && { cannotRewind: englishProblem(cannotRewind), cannotRewindAbout: cannotRewind }),
              ...(filesNote && { filesNote: englishProblem(filesNote), filesNoteAbout: filesNote }),
            }),
          )
          .catch((error) => reply({ type: "conversation.rewind-failed", requestId: message.requestId, ...failure(error) }));
      case "conversation.rewind":
        return conversations
          .rewind(message.conversationId, message.seq, { keepFiles: message.keepFiles === true })
          .then(({ fromSeq, throughSeq }) => reply({ type: "conversation.rewind-done", requestId: message.requestId, conversationId: message.conversationId, fromSeq, throughSeq }))
          .catch((error) => reply({ type: "conversation.rewind-failed", requestId: message.requestId, ...failure(error) }));
      case "conversation.set-ask-mode":
        return conversations.setAskMode(message.conversationId, message.askMode);
      case "conversation.set-plugin-setting": {
        pluginSettings.assertChosenPerConversation(message.plugin, message.setting);
        const directToolsBefore = canvasPlugins.directToolsFor(message.conversationId).join("\n");
        conversations.setPluginSetting(message.conversationId, message.plugin, message.setting, message.value, canvasPlugins.legacyIdOf(message.plugin, message.setting));
        canvasPlugins.settingChanged(message.conversationId, message.plugin, message.setting);
        for (const dependent of canvasPlugins.dependentSettingsOf(message.plugin, message.setting)) {
          conversations.setPluginSetting(message.conversationId, message.plugin, dependent, null, canvasPlugins.legacyIdOf(message.plugin, dependent));
          canvasPlugins.settingChanged(message.conversationId, message.plugin, dependent);
        }
        if (canvasPlugins.directToolsFor(message.conversationId).join("\n") !== directToolsBefore) mcp.toolsChangedForConversation(message.conversationId);
        return;
      }
      case "conversation.set-bypass-permissions":
        return conversations.setBypassPermissions(message.conversationId, message.bypassPermissions);
      case "conversation.set-sandboxed":
        return workspaceSandboxes.setConversationSandboxed(message.conversationId, message.sandboxed === true, message.allowsSharedKernel === true ? true : undefined);
      case "conversation.set-config":
        return conversations.setConfigOption(message.conversationId, message.configId, message.value);
      case "permission.respond":
        rooms.assertMayApproveIn(message.conversationId, socket.data.personId);
        return conversations.respondToPermission(message.conversationId, message.permissionId, message.optionId);
      case "ask.answer":
        return canvas.answer(message.itemId, message, message.answers, socket.data.personId);
      case "app.subscribe": {
        const documentId = message.documentId ?? apps.lastShownIn(message.workspaceId, message.app);
        if (message.documentId === undefined && documentId !== null) socket.data.appViewsNamingNoDocument.set(appKey(message), documentId);
        if (documentId !== null) socket.data.appSubscriptions.add(documentId);
        socket.data.appStorageSubscriptions.add(appKey(message));
        hub.send(socket, { type: "app.storage", workspaceId: message.workspaceId, app: message.app, items: appStorage.items(message.workspaceId, message.app) });
        const state = documentId === null ? null : apps.state(documentId);
        if (state) hub.send(socket, { type: "app.state", state });
        return;
      }
      case "app.unsubscribe": {
        const key = appKey(message);
        const documentId = message.documentId ?? socket.data.appViewsNamingNoDocument.get(key);
        socket.data.appViewsNamingNoDocument.delete(key);
        if (documentId !== undefined) socket.data.appSubscriptions.delete(documentId);
        const anotherDocumentOfIt = [...socket.data.appSubscriptions].some((documentId) => {
          const shown = apps.state(documentId);
          return shown !== null && appKey(shown) === key;
        });
        if (!anotherDocumentOfIt) socket.data.appStorageSubscriptions.delete(key);
        return;
      }
      case "app.apply":
        return void Promise.resolve()
          .then(() => apps.applyFromView(documentOfView(socket, message), message.op))
          .catch((error) => {
            console.warn(`${message.app}'s view applied an operation that failed: ${messageOf(error)}`);
            hub.send(socket, { type: "error", ...appFailure(error) });
          });
      case "app.undo":
      case "app.redo":
        return void Promise.resolve()
          .then(() => (message.type === "app.undo" ? apps.undoFromView(documentOfView(socket, message)) : apps.redoFromView(documentOfView(socket, message))))
          .catch((error) => hub.send(socket, { type: "error", ...appFailure(error) }));
      case "app.use-in":
        return void apps.useIn(message.conversationId, message.documentId).catch((error) => {
          hub.send(socket, { type: "error", ...appFailure(error) });
        });
      case "app.run":
        try {
          return void apps.runFromView(documentOfView(socket, message), message.task);
        } catch (error) {
          return hub.send(socket, { type: "error", ...appFailure(error) });
        }
      case "app.open-file":
        return void Promise.resolve()
          .then(() => apps.openAsUserAsked(message.conversationId, message.app, message.file))
          .then(
            () => reply({ type: "app.file-opened", requestId: message.requestId, problem: null }),
            (error) => reply({ type: "app.file-opened", requestId: message.requestId, ...problemFieldsOf(error, messageOf(error)) }),
          );
      case "app.select":
        return apps.selectFromView(message.conversationId, message.app, message.documentId, message.selection);
      case "app.stop-task":
        try {
          return apps.stopTask(documentOfView(socket, message));
        } catch (error) {
          return hub.send(socket, { type: "error", ...appFailure(error) });
        }
      case "app.storage-set": {
        const { workspaceId, app } = message;
        try {
          const items = appStorage.set(workspaceId, app, message.key, message.value);
          return hub.publishAppStorage(workspaceId, app, items);
        } catch (error) {
          return hub.send(socket, { type: "error", ...appFailure(error) });
        }
      }
      case "canvas.report":
        return message.askPage
          ? canvas.reportAskPage(message.itemId, message.askPage, { errors: message.errors, spills: message.spills })
          : canvas.reportRender(message.itemId, { errors: message.errors, spills: message.spills });
      case "canvas.item-action": {
        const actor = pluginActionActor(store, message.itemId, socket.data);
        if (actor.isOwner && showsFilesItself(socket.data, message)) {
          actor.openInEditor = ({ conversationId, project, file, line }) => void sendRemoteOpenInEditor(conversationId, project, file, line, reply);
        }
        return void canvasPlugins.act(message.itemId, message.action, actor).then(
          (answer) => reply({ type: "canvas.item-acted", requestId: message.requestId, reply: answer, problem: null }),
          (error) => reply({ type: "canvas.item-acted", requestId: message.requestId, reply: null, ...problemFieldsOf(error, messageOf(error)) }),
        );
      }
      case "canvas.run-command":
        return void canvasPlugins.runCommand(message.conversationId, message.command, message.arguments).then(
          (answer) => reply({ type: "canvas.command-ran", requestId: message.requestId, reply: answer, problem: null }),
          (error) => reply({ type: "canvas.command-ran", requestId: message.requestId, reply: null, ...problemFieldsOf(error, messageOf(error)) }),
        );
      case "canvas.dismiss":
        return canvasPlugins.dismiss(message.itemId);
      case "plugin-window.subscribe":
        socket.data.pluginWindowSubscriptions.add(message.plugin);
        return reply(canvasPlugins.windowStateMessage(message.plugin));
      case "plugin-window.action":
        return void canvasPlugins.actInWindow(message.plugin, message.action).then(
          (answer) => reply({ type: "plugin-window.acted", requestId: message.requestId, reply: answer, problem: null }),
          (error) => reply({ type: "plugin-window.acted", requestId: message.requestId, reply: null, problem: messageOf(error) }),
        );
      case "plugin-tab.subscribe":
        socket.data.pluginTabSubscriptions.add(message.workspaceId);
        return canvasPlugins.workspaceTabStateMessages(message.workspaceId).forEach((state) => void state.then(reply));
      case "plugin-tab.action":
        return void canvasPlugins.actInWorkspaceTab(message.plugin, message.workspaceId, message.action).then(
          (answer) => reply({ type: "plugin-tab.acted", requestId: message.requestId, reply: answer, problem: null }),
          (error) => reply({ type: "plugin-tab.acted", requestId: message.requestId, reply: null, problem: messageOf(error) }),
        );
      case "room-tab.subscribe":
        socket.data.roomTabSubscriptions.add(message.roomId);
        return canvasPlugins.roomTabStateMessages(message.roomId).forEach((state) => void state.then(reply));
      case "room-tab.action":
        return void canvasPlugins.actInRoomTab(message.plugin, message.roomId, message.action).then(
          (answer) => reply({ type: "room-tab.acted", requestId: message.requestId, reply: answer, problem: null }),
          (error) => reply({ type: "room-tab.acted", requestId: message.requestId, reply: null, problem: messageOf(error) }),
        );
      case "canvas.export":
        canvas
          .exportPage(message.itemId, message.libraries)
          .then(({ html }) => reply({ type: "canvas.exported", requestId: message.requestId, html }))
          .catch((error) => reply({ type: "canvas.export-failed", requestId: message.requestId, ...failure(error), alreadyThere: false }));
        return;
      case "canvas.save-to-project":
      case "canvas.save-image-to-project":
        canvas
          .saveIntoProject(message.itemId, message.path, message.replace, message.type === "canvas.save-to-project" ? message.libraries : Buffer.from(message.image, "base64"))
          .then((path) => reply({ type: "canvas.saved-to-project", requestId: message.requestId, path }))
          .catch((error) =>
            reply({ type: "canvas.export-failed", requestId: message.requestId, ...failure(error), alreadyThere: error instanceof FileAlreadyThere }),
          );
        return;
      case "changes.list":
        conversations.changes
          .list(message.conversationId, message.scope)
          .then((list) => reply({ type: "changes.listed", requestId: message.requestId, list }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.diff":
        conversations.changes
          .diff(message.conversationId, message.scope, message.path)
          .then((changes) => reply({ type: "changes.diffed", requestId: message.requestId, changes }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.files":
        conversations.changes
          .files(message.conversationId)
          .then((files) => reply({ type: "changes.files-listed", requestId: message.requestId, files }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.read-file":
        conversations.changes
          .readFile(message.conversationId, message.path)
          .then((file) => reply({ type: "changes.file-read", requestId: message.requestId, file }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.resolve-symbol":
        conversations.changes
          .resolveSymbol(message.conversationId, { path: message.path, line: message.line, column: message.column, lineText: message.lineText })
          .then((result) => reply({ type: "changes.symbol-resolved", requestId: message.requestId, result }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.committable":
        conversations.changes
          .committable(message.conversationId)
          .then((committable) => reply({ type: "changes.committable-listed", requestId: message.requestId, committable }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.commit":
        conversations.changes
          .commit(message.conversationId, message.paths, message.message)
          .then((commit) => reply({ type: "changes.committed", requestId: message.requestId, commit }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.landable":
        conversations
          .landable(message.conversationId)
          .then((landable) => reply({ type: "changes.landable-listed", requestId: message.requestId, landable }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.land":
        conversations
          .land(message.conversationId, { byAgent: false, squashInto: message.squashInto })
          .then((landed) => reply({ type: "changes.landed", requestId: message.requestId, landed }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.remove-worktree":
        conversations
          .removeWorktreeOf(message.conversationId)
          .then(() => reply({ type: "changes.worktree-removed", requestId: message.requestId }))
          .catch((error) => reply({ type: "changes.failed", requestId: message.requestId, ...failure(error) }));
        return;
      case "changes.open-in-editor": {
        if (!showsFilesItself(socket.data, message)) return conversations.changes.openInEditor(message.conversationId, message.path, message.line);
        const target = conversations.changes.resolveEditorTarget(message.conversationId, message.path, message.line);
        return sendRemoteOpenInEditor(message.conversationId, target.project, target.file, target.line, reply);
      }
      case "files.open":
        return followFileLink(message, showsFilesItself(socket.data, message), reply).catch((error) =>
          reply(error instanceof OutsideWorkspace ? { type: "files.ask-to-open", conversationId: message.conversationId, file: error.file } : { type: "error", ...failure(error) }),
        );
      case "fs.complete":
        return reply({
          type: "fs.completions",
          requestId: message.requestId,
          directories: await completeDirectories(message.prefix),
          createsDirectory: await createsDirectory(message.prefix),
        });
      case "statusline.render":
        // A page asks a moment after each change of the conversation, so the conversation may have been deleted meanwhile.
        if (!store.findConversation(message.conversationId)) return;
        return statusline
          .render(message.conversationId, message.columns, message.runCommand)
          .then((render) => reply({ type: "statusline.rendered", requestId: message.requestId, statusline: render }))
          .catch((error) => reply({ type: "error", ...failure(error) }));
      case "subagent-usage.get":
        // A page asks every few seconds while subagents show, so the conversation may have been deleted meanwhile.
        if (!store.findConversation(message.conversationId)) return;
        return conversations
          .subagentUsage(message.conversationId, message.toolCallIds)
          .then((usage) => reply({ type: "subagent-usage.got", requestId: message.requestId, usage }))
          .catch((error) => reply({ type: "error", ...failure(error) }));
      case "terminals.attach":
        return terminals.attach(socket, message.conversationId);
      case "terminal.open": {
        const shell = isKnownTerminalShellId(message.shell) ? message.shell : null;
        return terminals
          .openOnceFolderReady(socket, message.conversationId, conversations.workingCopyReady(message.conversationId), message.columns, message.rows, message.split, shell)
          .then((opened) => opened && reply({ type: "terminal.opened", requestId: message.requestId, ...opened }))
          // A conversation deleted while its worktree was being made has no terminal to tell of.
          .catch((error) => store.findConversation(message.conversationId) && reply({ type: "error", ...failure(error) }));
      }
      case "terminal.open-login": {
        await conversations.workingCopyReady(message.conversationId);
        const program = await conversations.loginProgram(message.conversationId, pageOnHost(socket.data));
        const { exited, ...opened } = terminals.openProgram(message.conversationId, message.columns, message.rows, program);
        void exited?.then((exitCode) => conversations.loginEnded(message.conversationId, exitCode === 0));
        return reply({ type: "terminal.opened", requestId: message.requestId, ...opened });
      }
      case "terminal.open-sandbox-sign-in": {
        const { conversationId } = message;
        await conversations.workingCopyReady(conversationId);
        let signedIn = false;
        const program = await conversations.sandboxSignInProgram(conversationId, (profile, token) => {
          if (signedIn) return;
          signedIn = true;
          profiles.keepSandboxSignIn(profile.id, token);
          conversations.sandboxSignInEnded(conversationId, true);
        });
        const { exited, ...opened } = terminals.openProgram(conversationId, message.columns, message.rows, program);
        void exited?.then(() => signedIn || conversations.sandboxSignInEnded(conversationId, false));
        return reply({ type: "terminal.opened", requestId: message.requestId, ...opened });
      }
      case "terminal.open-profile-sandbox-sign-in": {
        let signedIn = false;
        let terminalId = "";
        try {
          const workspace = message.workspaceId ? store.findWorkspace(message.workspaceId) : undefined;
          const program = await conversations.sandboxSignInProgramForProfileId(message.profileId, (profile, token) => {
            if (signedIn) return;
            signedIn = true;
            profiles.keepSandboxSignIn(profile.id, token);
            if (terminalId && hub.isConnected(socket)) reply({ type: "sandbox-sign-in.ended", terminalId, signedIn: true });
          });
          if (!hub.isConnected(socket)) return;
          const opened = terminals.openStandaloneProgram(socket, workspace?.path, message.columns, message.rows, program);
          terminalId = opened.terminalId;
          reply({ type: "sandbox-sign-in.started", requestId: message.requestId, terminalId });
          if (signedIn && hub.isConnected(socket)) reply({ type: "sandbox-sign-in.ended", terminalId, signedIn: true });
          void opened.exited.then(() => {
            if (!signedIn && hub.isConnected(socket)) reply({ type: "sandbox-sign-in.ended", terminalId, signedIn: false });
          });
        } catch (error) {
          if (hub.isConnected(socket)) reply({ type: "sandbox-sign-in.failed", requestId: message.requestId, ...failure(error) });
        }
        return;
      }
      case "agents.look-up-programs": {
        // Capture running updates before agentProgramsOf so an updater that finishes mid-lookup (leaving programs stale)
        // is still returned; TerminalService keeps its final output and exit code in exitedStandalone for replay.
        const runningBefore = conversations.runningAgentUpdates();
        const programs = await agentProgramsOf(store.listProfiles(), store.claudeProgramSetting(), conversations.agentReleases);
        const runningAfter = conversations.runningAgentUpdates();
        const runningUpdates = [...runningBefore, ...runningAfter.filter((update) => !runningBefore.some((before) => before.terminalId === update.terminalId))];
        return reply({ type: "agents.programs", requestId: message.requestId, programs, runningUpdates });
      }
      case "terminal.open-agent-update": {
        try {
          const { harness, updated, terminalProgram } = await conversations.agentUpdateProgram(message.profileId);
          if (!hub.isConnected(socket)) return;
          const opened = conversations.whileUpdatingAgent(
            harness,
            updated,
            () => terminals.openStandaloneProgram(socket, undefined, message.columns, message.rows, terminalProgram, { outlivesItsSocket: true }),
            message.profileId,
          );
          return reply({ type: "agent-update.started", requestId: message.requestId, terminalId: opened.terminalId });
        } catch (error) {
          if (hub.isConnected(socket)) reply({ type: "agent-update.failed", requestId: message.requestId, ...failure(error) });
        }
        return;
      }
      case "terminal.follow-job": {
        await conversations.workingCopyReady(message.conversationId);
        const program = conversations.jobFollowProgram(message.conversationId, message.waitId);
        const { exited: _, ...opened } = terminals.openProgram(message.conversationId, message.columns, message.rows, program);
        return reply({ type: "terminal.opened", requestId: message.requestId, ...opened });
      }
      case "terminal.open-panel-command": {
        await conversations.workingCopyReady(message.conversationId);
        const program = await conversations.panelCommandProgram(message.conversationId, message.line);
        const { exited: _, ...opened } = terminals.openProgram(message.conversationId, message.columns, message.rows, program);
        return reply({ type: "terminal.opened", requestId: message.requestId, ...opened });
      }
      case "terminal.replay":
        return terminals.replay(socket, message.terminalId);
      case "terminal.input":
        return terminals.input(message.terminalId, message.data);
      case "terminal.resize":
        return terminals.resize(message.terminalId, message.columns, message.rows);
      case "terminal.close":
        return message.unlessBusy ? terminals.closeUnlessBusy(socket, message.terminalId) : terminals.close(message.terminalId);
      case "terminal.close-tab":
        return message.unlessBusy ? terminals.closeTabUnlessBusy(socket, message.tabId) : terminals.closeTab(message.tabId);
      case "ping":
        return reply({ type: "pong" });
      case "page.error":
        return console.log(`page error: ${message.message.slice(0, PAGE_ERROR_LOG_LIMIT)}\n${message.stack.slice(0, PAGE_ERROR_LOG_LIMIT)}`);
      case "presence": {
        roomPresence.reported(socket.data, message);
        roomReading.looked(socket.data);
        const { conversationId, attentive, sideChatId, roomId } = socket.data.presence;
        if (!socket.data.isOwner || !attentive) return;
        [conversationId, sideChatId].forEach((seen) => seen && conversations.markSeen(seen));
        if (roomId) notifications.roomRead(roomId);
        return;
      }
      case "terminal.clear":
        return terminals.clear(message.terminalId);
      case "host.restart":
        return restart.restart();
      case "devices.list":
        return hub.send(socket, devicesListed(socket));
      case "plugins.choose-setting":
        try {
          pluginSettings.choose(message.plugin, message.setting, message.value);
          return hub.broadcast({ type: "plugins.settings", pluginSettings: pluginSettings.all() });
        } catch (error) {
          return hub.send(socket, { type: "error", ...appFailure(error) });
        }
      case "plugins.set-workspace-default":
        return setPluginWorkspaceDefault(message.plugin, message.defaultMode);
      case "plugins.list":
        return void answerPluginsList((reply) => hub.send(socket, reply), pluginsListed, () => catalog.refresh()).catch((error) =>
          console.warn(`Listing the plugins again with the catalog fetched failed: ${messageOf(error)}`),
        );
      case "plugins.offer":
      case "plugins.offer-update":
        return void (message.type === "plugins.offer" ? plugins.offer(message.url, message.branch) : plugins.offerUpdate(message.folder)).then(
          (offer) => reply({ type: "plugins.offered", requestId: message.requestId, offer, problem: null }),
          (error) => reply({ type: "plugins.offered", requestId: message.requestId, offer: null, ...shownProblemOf(error) }),
        );
      case "plugins.install":
        return void changePlugins(socket, message.requestId, () => plugins.install(message.offerId));
      case "plugins.discard":
        return plugins.discard(message.offerId);
      case "plugins.remove":
        return void changePlugins(socket, message.requestId, async () => {
          const name = await plugins.remove(message.folder);
          if (name) store.forgetOpenApps(name);
          readyPluginUpdates.forget(message.folder);
        });
      case "settings.set-plugin-update-mode":
        return setPluginUpdateMode(message.mode);
      case "settings.set-agent-update-notices":
        return setAgentUpdateNotices(message.harness, message.notices);
      case "conversation.update-agent":
        return conversations.updateAgent(message.conversationId, message.harness, socket.data.personId);
      case "plugins.set-updates-by-itself":
        return void setUpdatesByItself(message.folder, message.updatesByItself).catch((error) => hub.send(socket, { type: "error", ...appFailure(error) }));
      case "plugins.undo-update":
        return void changePlugins(socket, message.requestId, async () => {
          await readyPluginUpdates.undo(message.folder);
          hub.broadcast({ type: "plugins.updated-at-start", updates: readyPluginUpdates.appliedAtStart });
        });
      case "plugins.find-commits":
        return void plugins.news(message.folder).then(
          (news) => {
            reply({ type: "plugins.commits-found", requestId: message.requestId, ...news, problem: null });
            pluginUpdates.recount();
          },
          (error) => reply({ type: "plugins.commits-found", requestId: message.requestId, release: null, commits: [], rollsBack: false, ...shownProblemOf(error) }),
        );
      case "devices.invite": {
        const invite = devices.invite();
        return void (p2p?.invite(invite.code, invite.expiresAt) ?? Promise.resolve(null)).then((tunnel) =>
          hub.send(socket, { type: "devices.invited", requestId: message.requestId, ...invite, tunnel }),
        );
      }
      case "address.find":
      case "address.serve":
        return void foundAddresses(message.type === "address.serve").then((found) =>
          reply({ type: "address.found", requestId: message.requestId, ...found }),
        );
      case "device.revoke":
        return revokeDevices([message.deviceId]);
      case "settings.set-public-address":
        return reply({ type: "settings.saved", requestId: message.requestId, ...problemSaving(() => savePublicAddressFromSettings(message.address)) });
      case "settings.set-network":
        return reply({ type: "settings.saved", requestId: message.requestId, ...problemSaving(() => saveNetworkFromSettings(message.on)) });
      case "voice.set-settings":
        return reply({ type: "settings.saved", requestId: message.requestId, ...saveVoiceSettingsFrom(socket, message.settings) });
      case "voice.engine.set-up":
        if (!socket.data.readsProfileLaunch) return reply(ONLY_OWN_PAGES_SET_UP_VOICE);
        return voiceEngine.setUp(message.models);
      case "voice.engine.cancel":
        if (!socket.data.readsProfileLaunch) return reply(ONLY_OWN_PAGES_SET_UP_VOICE);
        return voiceEngine.cancel();
      case "voice.engine.remove":
        if (!socket.data.readsProfileLaunch) return reply(ONLY_OWN_PAGES_SET_UP_VOICE);
        return await voiceEngine.remove();
      case "voice.engine.remove-model":
        if (!socket.data.readsProfileLaunch) return reply(ONLY_OWN_PAGES_SET_UP_VOICE);
        if (thisMacModelsInUse(store.voiceSettings()).includes(message.model)) return reply(MODEL_IN_USE);
        return await voiceEngine.removeModel(message.model);
      case "machine.add": {
        const added = await addMachine(message.name, message.address).catch((error) => ({ machineId: null, roomId: null, waiting: false, ...problemFieldsOf(error, errorMessage(error)) }));
        return reply({ type: "machine.added", requestId: message.requestId, ...added });
      }
      case "machine.rename":
        return renameMachine(message.machineId, message.name);
      case "machine.remove":
        return removeMachine(message.machineId);
      case "machine.set-color":
        return colorMachine(message.machineId, message.color);
      case "machine.set-editor":
        return setMachineEditor(message.machineId, message.editor);
      case "machine.open-in-editor":
        return reply({
          type: "machine.opened-in-editor",
          requestId: message.requestId,
          ...(pageOnHost(socket.data)
            ? openInRemoteMachineEditor(message.machineId, message.project, message.file, message.line)
            : { opened: false, ...described({ code: "machine-cannot-open-in-editor" }) }),
        });
      case "machine.hide":
        return hideMachine(message.machine);
      case "machine.show-again":
        return showMachineAgain(message.machine);
      case "machine.room-opened":
        if (isRoomId(message.roomId)) {
          watch.roomOpened(message.machineId, message.roomId);
          notifications.joinedRoomRead(message.machineId, message.roomId);
        }
        return;
      case "machine.mute-room":
        if (isRoomId(message.roomId) && typeof message.muted === "boolean") watch.muteRoomHere(message.machineId, message.roomId, message.muted);
        return;
      case "machine.leave-room":
        if (!isRoomId(message.roomId)) return;
        broughtAgents.takeOutOf(message.machineId, message.roomId);
        return watch.leaveRoom(message.machineId, message.roomId);
      case "machine.dismiss-knock":
        return watch.dismissKnock(message.machineId, message.roomId);
      case "join-request.approve": {
        const problem = await joinRequests.approve(message.joinRequestId, message.number).then(
          (approved) => (approved ? null : described({ code: "join-number-wrong" })),
          (error) => problemFieldsOf(error, errorMessage(error)),
        );
        sendJoinRequestsToEveryPage();
        return reply({ type: "join-request.answered", requestId: message.requestId, ...(problem ?? { problem: null }) });
      }
      case "join-request.deny":
        joinRequests.deny(message.joinRequestId);
        return sendJoinRequestsToEveryPage();
      case "browser-reader.let-in": {
        const answered = (() => {
          try {
            return browserReaders.letIn(message.waitingId, message.number) ? { problem: null } : described({ code: "join-number-wrong" });
          } catch (error) {
            return problemFieldsOf(error, errorMessage(error));
          }
        })();
        return reply({ type: "browser-reader.answered", requestId: message.requestId, ...answered });
      }
      case "browser-reader.deny":
        return browserReaders.deny(message.waitingId);
      case "share.browser-link":
        return reply({ type: "share.browser-link", requestId: message.requestId, ...browserLinkOf(message.roomId) });
      case "share.set-browser-access":
        return reply({ type: "share.browser-link", requestId: message.requestId, ...setShareBrowserAccess(message.roomId, message.openLink, message.rotate === true) });
      case "machine.ask-to-join":
        return void relays
          .askToJoin(message.machineId, (number) => reply({ type: "machine.join-asked", requestId: message.requestId, number }))
          .then(
            () => null,
            (error) => problemFieldsOf(error, errorMessage(error)),
          )
          .then((problem) => reply({ type: "machine.join-answered", requestId: message.requestId, roomId: null, waiting: false, ...(problem ?? { problem: null }) }));
      case "machine.join": {
        const { code, authorityFingerprint, tunnel } = inviteIn(message.invite);
        const joined = await relays.join(message.machineId, code, authorityFingerprint, tunnel, { trustsOnFirstUse: tunnel === null }).then(
          ({ roomId, waiting }) => ({ roomId, waiting, problem: null }),
          (error) => ({ roomId: null, waiting: false, ...problemFieldsOf(error, errorMessage(error)) }),
        );
        return reply({ type: "machine.join-answered", requestId: message.requestId, ...joined });
      }
      case "search":
        return reply({ type: "search.results", requestId: message.requestId, conversations: search.find(message.query) });
      case "conversation.share":
        return reply({ type: "conversation.shared", requestId: message.requestId, roomId: shareConversation(message).id });
      case "canvas.share-page":
        return reply({ type: "conversation.shared", requestId: message.requestId, roomId: sharePage(message).id });
      case "room.create":
        return reply({ type: "room.created", requestId: message.requestId, roomId: rooms.create(message.name, message.workspaceId, message.profileIds, message.permissions, message.models).id });
      case "room.rename":
        return rooms.rename(message.roomId, message.name);
      case "room.set-agents":
        rooms.setAgents(message.roomId, message.profileIds);
        return roomReading.peopleChanged(message.roomId);
      case "room.set-agent-model":
        return rooms.setAgentModel(message.roomId, message.profileId, { model: message.model, effort: message.effort });
      case "room.clear-agent-session":
        return rooms.clearAgentSession(message.roomId, message.profileId);
      case "room.stop-agent":
        return rooms.stopAgent(message.roomId, message.profileId, socket.data.personId, { force: message.force });
      case "room.set-workspace":
        return rooms.setWorkspace(message.roomId, message.workspaceId);
      case "room.set-permissions":
        apps.revokeRoomMedia(message.roomId);
        return rooms.setPermissions(message.roomId, message.permissions);
      case "room.set-person-role":
        rooms.setPersonRole(message.roomId, message.personId, message.role);
        apps.revokeRoomMedia(message.roomId, message.personId);
        roomPeopleChanged(message.roomId);
        return roomJoinersChanged(message.personId);
      case "room.remove-person":
        rooms.removePerson(message.roomId, message.personId);
        apps.revokeRoomMedia(message.roomId, message.personId);
        endBrowserReadersOf(message.roomId, message.personId);
        return roomPeopleChanged(message.roomId);
      case "room.invite":
        return void inviteIntoRoom(message).then(
          ({ invite, text }) => reply({ type: "room.invited", requestId: message.requestId, invite, text, problem: null }),
          (error) => reply({ type: "room.invited", requestId: message.requestId, invite: null, text: null, ...problemFieldsOf(error, errorMessage(error)) }),
        );
      case "room.withdraw-invite": {
        const withdrawn = roomInvites.withdraw(message.inviteId);
        if (withdrawn) p2p?.inviteWithdrawn(withdrawn);
        return sendRoomInvitesToEveryPage();
      }
      case "room.let-in":
        return letIntoRoom(message.roomId, message.personId);
      case "room.turn-away":
        return turnAwayFromRoom(message.roomId, message.personId);
      case "room.turn-away-all":
        return turnAwayAllFromRoom(message.roomId);
      case "room.approve":
        return rooms.approve(message.roomId, message.profileId, message.permissionId, message.answer, socket.data.personId);
      case "room.answer-task":
        rooms.answerTask(message.roomId, message.messageId, message.answer, socket.data.personId);
        return notifications.roomRead(message.roomId);
      case "room.set-peoples-tasks-wait":
        return rooms.setPeoplesTasksWait(message.roomId, message.wait);
      case "room.set-claude-setup":
        return rooms.setClaudeSetup(message.roomId, message.setup);
      case "room.set-plugins":
        return rooms.setPlugins(message.roomId, message.plugins);
      case "room.set-sandbox":
        return rooms.setSandbox(message.roomId, message.sandbox);
      case "room.check-sandbox":
        sandboxImageFiles.lookAtFileOf(roomSandbox(message.roomId));
        return reply({ type: "room.sandbox-checked", requestId: message.requestId, roomId: message.roomId, ...(await rooms.sandboxCheck(message.roomId)) });
      case "sandbox.answer-image-file":
        if (!isSandboxFileAnswer(message.answer)) throw new Error("A sandbox file's image is built or the current one kept.");
        return sandboxImageFiles.answer(message.workspaceId, imageIn(message.image), message.answer);
      case "sandbox.answer-held-change":
        if (!isSandboxOwner(message.owner)) throw new Error("A held change belongs to a room's or a workspace's sandbox.");
        return message.owner.kind === "room"
          ? rooms.answerHeldChange(message.owner.id, message.changeId, message.answer)
          : workspaceSandboxes.answerHeldChange(message.owner.id, message.changeId, message.answer);
      case "sandbox.held-change-text":
        if (!isSandboxOwner(message.owner)) throw new Error("A held change belongs to a room's or a workspace's sandbox.");
        return reply({ type: "sandbox.held-change-text", requestId: message.requestId, text: sandboxes.heldChangeText(message.owner, message.changeId) });
      case "sandbox.list-kept":
        return void keptForSandboxes(null).then((kept) => reply({ type: "sandbox.kept", requestId: message.requestId, ...kept }));
      case "sandbox.remove-kept":
        if (!isSandboxKept(message.kept)) throw new Error("Something kept for sandboxes is an image, by its name, or a tool, by its folder.");
        return void keptForSandboxes(message.kept).then((kept) => reply({ type: "sandbox.kept", requestId: message.requestId, ...kept }));
      case "sandbox.list-network":
        if (!isSandboxOwner(message.owner) || (message.conversationId !== null && typeof message.conversationId !== "string")) throw new Error("A sandbox's network activity is listed by its room or workspace, all of it or one conversation's, by its id.");
        return reply({ type: "sandbox.network-listed", requestId: message.requestId, connections: sandboxNetworkLog.connectionsOf(message.owner, message.conversationId) });
      case "sandbox.list-turn-network":
        if (!isSandboxOwner(message.owner) || typeof message.conversationId !== "string" || !Array.isArray(message.turnStarts) || !message.turnStarts.every(Number.isFinite))
          throw new Error("A sandboxed conversation's turns are listed by its room's or workspace's sandbox, its id, and when each turn started.");
        return reply({ type: "sandbox.turn-network", requestId: message.requestId, turns: sandboxNetworkLog.turnsOf(message.owner, message.conversationId, message.turnStarts) });
      case "sandbox.answer-network-question":
        if (typeof message.questionId !== "string" || typeof message.allow !== "boolean") throw new Error("A place a sandbox's connections wait to reach is allowed or refused by its question's id.");
        return networkQuestions.answer(message.questionId, message.allow);
      case "sandbox.add-folder":
        if (!isSandboxOwner(message.owner) || typeof message.path !== "string" || typeof message.writable !== "boolean") throw new Error("A folder is added to a room's or a workspace's sandbox, by its path, read-only or read and write.");
        return reply({ type: "sandbox.folder-added", requestId: message.requestId, refused: await sandboxFolders.add(message.owner, message.path, message.writable) });
      case "sandbox.set-folder-access":
        if (!isSandboxOwner(message.owner) || typeof message.path !== "string" || typeof message.writable !== "boolean") throw new Error("A folder of a room's or a workspace's sandbox is made read-only or read and write, by its path.");
        return reply({ type: "sandbox.folder-access-set", requestId: message.requestId, refused: await sandboxFolders.setAccess(message.owner, message.path, message.writable) });
      case "sandbox.remove-folder":
        if (!isSandboxOwner(message.owner) || typeof message.path !== "string") throw new Error("A folder is taken out of a room's or a workspace's sandbox, by its path.");
        return sandboxFolders.remove(message.owner, message.path);
      case "sandbox.apply-folders-now":
        if (!isSandboxOwner(message.owner)) throw new Error("A room's or a workspace's sandbox takes up its folders.");
        return sandboxFolders.applyNow(message.owner);
      case "sandbox.set-network":
        if (!isSandboxOwner(message.owner) || !isSandboxNetwork(message.network)) throw new Error("A room's or a workspace's sandbox reaches only the model and Mirador, the internet too, or everything.");
        return message.owner.kind === "room" ? rooms.setSandboxNetwork(message.owner.id, message.network) : workspaceSandboxes.setNetwork(message.owner.id, message.network);
      case "sandbox.set-keeps-caches":
        if (!isSandboxOwner(message.owner) || typeof message.keepsCaches !== "boolean") throw new Error("A room's or a workspace's sandbox keeps its download caches or doesn't.");
        if (message.owner.kind === "room") rooms.setSandboxKeepsCaches(message.owner.id, message.keepsCaches);
        else await workspaceSandboxes.setKeepsCaches(message.owner.id, message.keepsCaches);
        if (!message.keepsCaches) await sandboxes.clearKeptCaches(message.owner);
        return;
      case "sandbox.measure-caches":
        if (!isSandboxOwner(message.owner)) throw new Error("Download caches are kept for a room's or a workspace's sandbox.");
        return reply({ type: "sandbox.caches", requestId: message.requestId, bytes: await sandboxes.keptCachesSize(message.owner) });
      case "sandbox.clear-caches":
        if (!isSandboxOwner(message.owner)) throw new Error("Download caches are kept for a room's or a workspace's sandbox.");
        return reply({ type: "sandbox.caches", requestId: message.requestId, bytes: await sandboxes.clearKeptCaches(message.owner) });
      case "sandbox.set-also-reaches":
        if (!isSandboxOwner(message.owner) || !Array.isArray(message.alsoReaches)) throw new Error("A room's or a workspace's sandbox also reaches a list of places.");
        return message.owner.kind === "room" ? rooms.setSandboxAlsoReaches(message.owner.id, message.alsoReaches) : workspaceSandboxes.setAlsoReaches(message.owner.id, message.alsoReaches);
      case "room.set-agent-variable":
        return rooms.chooseAgentVariable(message.roomId, message.profileId, message.name, message.given);
      case "room.set-agent-host-environment":
        return rooms.setAgentWholeHostEnvironment(message.roomId, message.profileId, message.given);
      case "room.set-agents-read-guests":
        return rooms.setAgentsReadGuests(message.roomId, message.read);
      case "room.delete":
        return deleteRoom(message.roomId);
      case "room.convert-share":
        return convertShareToRoom(message);
      case "room.subscribe": {
        const timeline = rooms.timeline(message.roomId);
        socket.data.roomSubscriptions.add(message.roomId);
        reply({
          type: "room.timeline",
          roomId: message.roomId,
          ...timeline,
          canvas: rooms.canvas(message.roomId),
          votes: roomQuestions.votesIn(message.roomId),
          workspaceCalls: rooms.workspaceCallsIn(message.roomId),
          broughtSteps: rooms.broughtStepsIn(message.roomId),
          broughtActivities: rooms.broughtActivitiesIn(message.roomId),
        });
        return reply({ type: "room.presence", roomId: message.roomId, ...roomPresence.presenceIn(message.roomId) });
      }
      case "room.unsubscribe":
        socket.data.roomSubscriptions.delete(message.roomId);
        return;
      case "room.write":
        roomPresence.wrote(socket.data.personId, message.roomId);
        return rooms.write(message.roomId, socket.data.personId, message.text, message.tags, message.threadId, message.gif, message.replyToMessageId, message.imageIds);
      case "room.images.discard":
        return rooms.discardImages(message.roomId, socket.data.personId, message.imageIds);
      case "room.react":
        return rooms.react(message.roomId, socket.data.personId, message.messageId, message.emoji);
      case "room.share-message":
        return rooms.shareMessage(message.roomId, socket.data.personId, message.messageId, message.shared);
      case "room.edit-message":
        return rooms.editMessage(message.roomId, socket.data.personId, message.messageId, message.text);
      case "room.writing":
        return roomPresence.signalled(socket.data, message.roomId, message.threadId, message.writing);
      case "room.usage.get":
        return rooms.usage(message.roomId, message.since).then((usage) => reply({ type: "room.usage.got", requestId: message.requestId, usage }));
      case "room.vote":
        return roomQuestions.vote(message.roomId, message.itemId, message.question, message.option, socket.data.personId);
      case "room.confirm":
        return roomQuestions.confirm(message.roomId, message.itemId, message.answers, socket.data.personId);
      case "room.withdraw-question":
        return roomQuestions.withdraw(message.roomId, message.itemId, socket.data.personId);
      case "room.mute":
        return roomReading.mute(message.roomId, socket.data.personId, message.muted);
      case "room.leave":
        if (linkReaderRoomIdOf(socket.data.personId) !== null) return void socket.close(OUT_OF_ROOMS_CLOSE_CODE, "left share");
        rooms.removePerson(message.roomId, socket.data.personId);
        apps.revokeRoomMedia(message.roomId, socket.data.personId);
        endBrowserReadersOf(message.roomId, socket.data.personId);
        return roomPeopleChanged(message.roomId);
      case "room.set-members-bring-agents":
        return rooms.setMembersBringAgents(message.roomId, message.allowed);
      case "room.set-brought-agents-follow-permissions":
        return rooms.setBroughtAgentsFollowPermissions(message.roomId, message.follow);
      case "room.bring-agent": {
        const brought = letAgentIn(message.roomId, socket.data.personId, message.name, message.harness, message.worksInRoom, message.sharesSteps === true);
        return reply({ type: "room.agent-brought", requestId: message.requestId, personId: socket.data.personId, roomId: message.roomId, ...brought });
      }
      case "room.take-agent-out":
        return rooms.takeAgentOut(message.roomId, message.agentId, socket.data.personId);
      case "room.set-brought-agent-sharing":
        return rooms.setBroughtAgentSharesSteps(socket.data.personId, message.roomId, message.agentId, message.sharesSteps);
      case "room.brought-agents-here":
        return rooms.broughtAgentsHere(socket.data);
      case "room.brought-task-started":
        return rooms.broughtTaskStarted(socket.data.personId, message.roomId, message.agentId, message.taskId);
      case "room.brought-task-answered":
        return rooms.broughtTaskAnswered(socket.data.personId, message.roomId, message.agentId, message.taskId, message.text, message.ended);
      case "room.brought-activity":
        if (socket.data.carriesAgents) return rooms.broughtActivity(socket.data.personId, message.roomId, message.agentId, message.taskId, message.phase, message.toolCalls);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-background":
        if (socket.data.carriesAgents) return rooms.broughtBackground(socket.data.personId, message.roomId, message.agentId, message.count, message.since, message.afterTaskId);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-followup-started":
        if (socket.data.carriesAgents) return rooms.broughtFollowupStarted(socket.data.personId, message.roomId, message.agentId, message.afterTaskId, message.turnId);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-followup-answered":
        if (socket.data.carriesAgents) return rooms.broughtFollowupAnswered(socket.data.personId, message.roomId, message.agentId, message.afterTaskId, message.turnId, message.text, message.ended);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-step":
        if (socket.data.carriesAgents) return rooms.broughtStep(socket.data.personId, message.roomId, message.agentId, message.taskId, message.stepId, message.kind, message.delta, message.status);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-canvas-show":
        if (socket.data.carriesAgents) return rooms.broughtCanvasShow(socket.data.personId, message.roomId, message.agentId, message.taskId, message.itemId, message.title, message.html);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-canvas-ask":
        if (socket.data.carriesAgents) return rooms.broughtCanvasAsk(socket.data.personId, message.roomId, message.agentId, message.taskId, message.itemId, message.ask);
        throw new HostProblemError({ code: "room-agent-not-yours" });
      case "room.brought-canvas-cancel":
        return rooms.broughtCanvasCancel(socket.data.personId, message.roomId, message.agentId, message.itemId);
      case "room.workspace-call": {
        const { roomId, agentId, taskId, callId, call } = message;
        if (socket.data.carriesAgents) return void rooms.workspaceCalled({ personId: socket.data.personId, roomId, agentId, taskId, callId, call });
        throw new HostProblemError({ code: "room-agent-not-yours" });
      }
      case "room.workspace-call-stopped":
        return rooms.workspaceCallStopped({ personId: socket.data.personId, roomId: message.roomId, agentId: message.agentId, callId: message.callId });
      case "room.plugin-call": {
        const { roomId, agentId, taskId, callId, tool, args } = message;
        if (socket.data.carriesAgents) return void rooms.pluginCalled({ personId: socket.data.personId, roomId, agentId, taskId, callId, tool, args });
        throw new HostProblemError({ code: "room-agent-not-yours" });
      }
      case "room.plugin-call-stopped":
        return rooms.pluginCallStopped({ personId: socket.data.personId, roomId: message.roomId, agentId: message.agentId, callId: message.callId });
      case "room.answer-workspace":
        rooms.answerWorkspace(message.roomId, message.agentId, message.answer, socket.data.personId);
        return notifications.roomRead(message.roomId);
      case "room.answer-workspace-call":
        rooms.answerWorkspaceCall(message.roomId, message.callId, message.answer, socket.data.personId);
        return notifications.roomRead(message.roomId);
      case "machine.bring-agent":
        return void Promise.resolve()
          .then(() => broughtAgents.bring(message.machineId, message.roomId, message.profileId, message.workspaceId, message.othersTasks, message.shareSteps === true))
          .then(
            () => reply({ type: "machine.agent-brought", requestId: message.requestId, problem: null }),
            (error) => reply({ type: "machine.agent-brought", requestId: message.requestId, ...problemFieldsOf(error, errorMessage(error)) }),
          );
      case "machine.take-agent-out":
        return broughtAgents.takeOut(message.broughtId);
      case "machine.set-brought-agent-sharing":
        return broughtAgents.setShareSteps(message.broughtId, message.shareSteps);
      case "machine.clear-brought-agent-session":
        return broughtAgents.clearSession(message.broughtId);
      case "brought-task.answer":
        return broughtAgents.answer(message.taskId, message.answer);
      default:
        return message satisfies never;
    }
  }

  /** For `mirador import-settings`, which leaves the saving to the running host, as Settings does. */
  async function answerCommandLine(request: Request, work: () => Promise<unknown>) {
    const refused = refusedAgentRequest(request, config.browserToken);
    if (refused) return refused;
    try {
      return Response.json((await work()) ?? null);
    } catch (error) {
      return new Response(shownProblemOf(error).problem, { status: 400 });
    }
  }

  const planImportForCommandLine = (request: Request) => answerCommandLine(request, async () => settingsImport.plan(await request.text()));

  const importForCommandLine = (request: Request) =>
    answerCommandLine(request, async () => {
      const { text, items } = (await request.json()) as { text: string; items: string[] };
      return settingsImport.bringInChosen(text, items);
    });

  const offerPluginForCommandLine = (request: Request) =>
    answerCommandLine(request, async () => {
      const { repository, branch } = (await request.json()) as { repository: string; branch: string | null };
      return plugins.offer(repository, branch);
    });

  const installPluginForCommandLine = (request: Bun.BunRequest<"/settings-import/plugins/:offerId">) =>
    answerCommandLine(request, async () => {
      await plugins.install(request.params.offerId);
      await showChangedPlugins();
    });

  const discardPluginForCommandLine = (request: Bun.BunRequest<"/settings-import/plugins/:offerId">) => answerCommandLine(request, async () => plugins.discard(request.params.offerId));

  /** The id the room gives the agent a person brings, or why it keeps it out, which goes back to their Mirador. */
  function letAgentIn(roomId: string, personId: string, name: string, harness: HarnessId, worksInRoom: boolean, sharesSteps: boolean): { agentId: string | null; problem: HostProblem | null } {
    try {
      return { agentId: rooms.bringAgent(roomId, personId, name, harness, worksInRoom, sharesSteps), problem: null };
    } catch (error) {
      return { agentId: null, problem: error instanceof HostProblemError ? error.problem : { code: "room-agent-not-let-in" } };
    }
  }

  function refusingPeople<R extends Record<string, unknown>>(routes: R): R {
    return withEachHandler(routes, (path, handler) =>
      OPEN_TO_PEOPLE.has(path) ? handler : (request, server) => (signedInAs(request)?.isOwner === false ? refusedPerson() : handler(request, server)),
    );
  }

  const webBundle = config.developmentMode ? null : new WebBundle(joinPath(import.meta.dir, "../web/index.html"));

  const routesForDevices = refusingPeople({
    "/": webBundle ? (request: Request) => webBundle.servePage(request) : index,
    "/share/": webBundle ? (request: Request) => webBundle.servePage(request) : index,
    "/join": { POST: join },
    "/join-challenges": { POST: challengeRoomJoin },
    "/join-requests": { POST: openJoinRequest },
    "/join-requests/:id/reveal": { POST: revealJoinRequestNonce },
    "/join-requests/:id/poll": { POST: pollJoinRequest },
    "/conversations/:conversationId/images": { POST: addImage },
    "/conversations/:conversationId/files": { POST: addDroppedFile },
    "/conversations/:conversationId/speech": { POST: dictate },
    "/conversations/:conversationId/reply-summary": { POST: sumUpReply },
    "/conversations/:conversationId/spoken-sentence": { POST: speakSentence },
    "/conversations/:conversationId/images/:imageId": { GET: serveImage },
    "/conversations/:conversationId/events/:seq/images/:index": { GET: serveEventImage },
    "/conversations/:conversationId/local-image": { GET: serveLocalImage },
    "/conversations/:conversationId/files/:grant": { GET: serveShownFile },
    "/plugin-screenshot": { GET: servePluginScreenshot },
    "/plugin-picture": { GET: serveInstalledPluginPicture },
    "/workspaces/:workspaceId/apps/:app/file": { GET: serveAppFile },
    "/workspaces/:workspaceId/apps/:app/media": { POST: grantAppMedia },
    "/workspaces/:workspaceId/apps/:app/files": { GET: listAppFiles },
    "/workspaces/:workspaceId/apps/:app/open": { POST: openAppFromView },
    "/workspaces/:workspaceId/apps/:app/git/refs": { GET: serveAppGitRefs },
    "/workspaces/:workspaceId/apps/:app/git/file": { GET: serveAppGitFile },
    "/workspaces/:workspaceId/apps/:app/git/changed": { GET: listAppGitChanged },
    "/rooms/:roomId/gifs": { POST: addRoomGif },
    "/rooms/:roomId/gifs/from-search": { POST: addRoomGifFromSearch },
    "/rooms/:roomId/gifs/from-url": { POST: addRoomGifFromUrl },
    "/rooms/:roomId/gifs/reuse": { POST: reuseRoomGif },
    "/rooms/:roomId/gifs/recent": { GET: listRecentRoomGifs },
    "/rooms/:roomId/gifs/:gifId": { GET: serveRoomGif },
    "/rooms/:roomId/gif-search": { GET: searchRoomGifs },
    "/rooms/:roomId/gif-preview/:token": { GET: serveRoomGifPreview },
    "/rooms/:roomId/images": { POST: addRoomImage },
    "/rooms/:roomId/images/:imageId": { GET: serveRoomImage },
    "/rooms/:roomId/emojis": { POST: addRoomEmoji },
    "/rooms/:roomId/emojis/:emojiId": { GET: serveRoomEmoji, DELETE: deleteRoomEmoji },
    "/mirador-ca.pem": serveAuthority,
    "/mirador-here": here,
    "/tunnel": { POST: registerTunnel },
  } satisfies RouteHandlers<typeof DEVICE_ROUTES>);
  const routesForThisMachine = refusingPeople({
    "/auth": authenticate,
    "/sign-in-codes": { POST: mintSignInCode },
    "/mcp/:conversationId": (request: Bun.BunRequest<"/mcp/:conversationId">) => serveMcp(request, request.params.conversationId),
    "/mcp/opencode/:profileId": (request: Bun.BunRequest<"/mcp/opencode/:profileId">) => serveOpencodeProfileMcp(request, request.params.profileId, false),
    "/mcp/opencode/:profileId/worktree": (request: Bun.BunRequest<"/mcp/opencode/:profileId/worktree">) => serveOpencodeProfileMcp(request, request.params.profileId, true),
    "/sessions/:sessionId/messages": { POST: receiveScriptMessage },
    "/sessions/:sessionId/job-waits": { POST: receiveJobWait },
    "/sessions/:sessionId/plan-usage-alerts": { POST: receivePlanUsageAlert },
    "/devices": { GET: listDevicesForCommandLine },
    "/settings-import/plan": { POST: planImportForCommandLine },
    "/settings-import": { POST: importForCommandLine },
    "/settings-import/plugins": { POST: offerPluginForCommandLine },
    "/settings-import/plugins/:offerId": { POST: installPluginForCommandLine, DELETE: discardPluginForCommandLine },
  } satisfies RouteHandlers<typeof THIS_MACHINE_ROUTES>);

  function sendSnapshot(socket: BrowserSocket) {
    if (!claudeProgram.found || claudeProgram.tooOld) void lookUpClaudeProgram(store.claudeProgramSetting());
    hub.send(socket, {
      type: "snapshot",
      workspaces: store.listWorkspaces().filter(({ forBroughtAgents }) => !forBroughtAgents),
      workspaceGroups: store.listWorkspaceGroups(),
      conversations: pageOnHost(socket.data) ? conversations.list() : conversations.list().filter((conversation) => !isBroughtConversation(conversation)),
      rooms: rooms.list(),
      roomApprovals: rooms.allApprovals(),
      roomTasksWaiting: rooms.allTasksWaiting(),
      roomWorkspaceWaiting: rooms.allWorkspaceWaiting(),
      sandboxSetups: sandboxes.setupStates(),
      heldChanges: sandboxes.heldChanges(),
      networkQuestions: networkQuestions.all(),
      sandboxesHoldingTooMany: sandboxes.holdingTooMany(),
      sandboxFolders: sandboxFolders.all(),
      sandboxImageFiles: sandboxImageFiles.all(),
      roomInvites: roomInvites.waiting(),
      roomJoiners: roomInvites.joiners(),
      broughtAgents: broughtAgents.list().agents,
      broughtTasks: broughtAgents.list().tasks,
      profiles: store.listProfiles().map((profile) => profileFor(socket, profile, pluginSettings.shownProfileSettings())),
      promptTemplates: store.listPromptTemplates(),
      canvasUse: store.canvasUse(),
      keepAwake: store.keepAwake(),
      keepDeletedCanvas: store.keepDeletedCanvas(),
      reminderMorning: store.reminderMorning(),
      conversationOrder: store.chosenConversationOrder(),
      ...(socket.data.readsProfileLaunch && { configFile }),
      olderAfter: store.olderAfter(),
      shareLasting: store.shareLasting(),
      conversationsShown: store.conversationsShown(),
      sideChatAccess: store.sideChatAccess(),
      pushKinds: [...NOTIFICATION_KINDS],
      claudeProgram,
      scriptProgram: store.scriptProgramSetting(),
      sandboxEngines: sandboxEnginesNow(),
      sandboxBaseImage: store.sandboxBaseImageSetting(),
      editor: editorState(store.editorSetting()),
      terminalShells: terminalShellsNow(),
      machineName: store.machineNameSetting(),
      computerName: computerName(),
      pushRelay: pushes.relaySetting(),
      gifSearch: roomGifs.setting(),
      avatar: store.avatarSetting(),
      people: store.listPeople(),
      ownerId: store.ownerId(),
      you: socket.data.personId,
      installedAgents: installedHarnesses(store.claudeProgramSetting()),
      canvasAssetsOrigin: socket.data.canvasAssetsOrigin,
      agentsCanvasAssetsOrigin: config.canvasAssetsOrigin,
      machines: store.listMachines(),
      machineStatuses: watch.statuses(),
      hiddenMachines: store.hiddenMachines(),
      hostId: store.hostId(),
      homeDir: homedir(),
      hostRunId,
      hostCodeChanged: restart.codeChanged,
      desktopAppOutdated: desktopApp.outdated,
      version: MIRADOR_VERSION,
      answersPings: true,
      newerVersion: newerVersion.current,
      pluginUpdates: markedPluginUpdates(),
      pluginUpdateMode: store.pluginUpdateMode(),
      agentsWithoutUpdateNotices: store.agentsWithoutUpdateNotices(),
      pluginsChosenOnly: effectiveChosenOnly(),
      pluginsUpdatedAtStart: readyPluginUpdates.appliedAtStart,
      revokedPlugins: revokedPluginsRunning(),
      installedApps: apps.installed(),
      openApps: apps.openApps(),
      canvasViews: canvasPlugins.viewPaths(),
      pluginToolTitles: canvasPlugins.toolTitles(),
      pluginTitles: canvasPlugins.pluginTitles(),
      pluginLooks,
      pluginCommands: canvasPlugins.commands(),
      conversationPlugins: canvasPlugins.conversationPlugins(),
      pluginWindows: canvasPlugins.windowTitles(),
      workspaceTabs: canvasPlugins.workspaceTabTitles(),
      roomTabs: canvasPlugins.roomTabTitles(),
      pluginSettings: pluginSettings.all(),
    });
    hub.send(socket, { type: "join-requests.listed", joinRequests: joinRequests.waiting() });
    hub.send(socket, { type: "browser-readers.waiting", waiting: browserReaders.waiting() });
    hub.send(socket, { type: "rooms.people-here", roomIds: roomPresence.roomsWithPeopleHere() });
    hub.send(socket, { type: "rooms.reading", personId: socket.data.personId, readings: roomReading.readingsOf(socket.data.personId) });
    if (!socket.data.isOwner) hub.send(socket, waitingToJoin(socket.data.personId));
    hub.send(socket, voiceSettingsFor(socket));
    hub.send(socket, { type: "voice.engine", engine: voiceEngine.status() });
  }

  /** Who is in the room, in which role, changed: who is there, who confirms its questions and what waits for whom follow. */
  function roomPeopleChanged(roomId: string) {
    roomPresence.peopleChanged(roomId);
    roomQuestions.peopleChanged(roomId);
    roomReading.peopleChanged(roomId);
  }

  /** Every page's list of devices shows who is connected now, and when the others were last seen. */
  function deviceCameOrLeft(deviceId: string) {
    devices.seen(deviceId);
    sendDevicesToEveryPage();
  }

  /** For `mirador devices`, which signs in with the host's own token, as this machine's browser does. */
  function listDevicesForCommandLine(request: Request) {
    const listed: DevicesAndPeople = { devices: listedDevices(), people: store.listPeople(), ownerId: store.ownerId() };
    return refusedAgentRequest(request, config.browserToken) ?? Response.json(listed);
  }

  function upgradeSockets(request: Request, server: Bun.Server<SocketData>) {
    const { pathname } = new URL(request.url);
    if (pathname === "/ws") return upgradeBrowser(request, server, "page");
    if (pathname === SHARE_SOCKET_PATH) return upgradeShareReader(request, server);
    if (pathname === "/notifications") return upgradeBrowser(request, server, "notifier");
    const onJoinedMachine = joinedMachineRequest(pathname);
    if (onJoinedMachine) return relayToJoinedMachine(request, server, onJoinedMachine);
    if (webBundle) return webBundle.serveAsset(request).then((asset) => asset ?? new Response("not found", { status: 404 }));
    return new Response("not found", { status: 404 });
  }

  /**
   * One of the owner's own devices, signed in by its token header alone: a browser sends that header from no page or
   * link, so no page it shows reaches a machine through here with this host's cookie.
   */
  function ownersDeviceByHeader(request: Request) {
    if (!request.headers.has(TOKEN_HEADER)) return null;
    const signedIn = signedInAs(request);
    return signedIn?.isOwner && signedIn.deviceId !== null ? signedIn : null;
  }

  function relayToJoinedMachine(request: Request, server: Bun.Server<SocketData>, { machineId, path }: { machineId: string; path: string }) {
    if (!hasAllowedHost(request)) return new Response("forbidden host", { status: 403 });
    const device = ownersDeviceByHeader(request);
    if (!device?.deviceId) return new Response("unauthorized", { status: 401 });
    if (!isPageOrigin(request)) return new Response("forbidden origin", { status: 403 });
    // Every listener of the host takes the relayed sockets beside its own; the websocket handler tells them apart by their data.
    const carriesRelayedSockets = server as unknown as Bun.Server<RelayedSocket>;
    return relays.relayForOwnersDevice(device.deviceId, machineId, path, request, carriesRelayedSockets, canvasAssetsOriginFor(request));
  }

  const relayedSocketOf = (socket: BrowserSocket) => (isRelayedSocket(socket.data) ? (socket as unknown as Bun.ServerWebSocket<RelayedSocket>) : null);

  const websocket: Bun.WebSocketHandler<SocketData> = {
    /** Bun drops what is sent while more than the limit waits to go out (16 MB by default, less than one long history), so the limit is far above that, and a client that falls further behind is disconnected to reconnect and fetch again instead of silently missing messages. */
    backpressureLimit: 1024 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    perMessageDeflate: webSocketCompression,
    open(socket) {
      const relayed = relayedSocketOf(socket);
      if (relayed) return relayedSocketHandler.open(relayed);
      const pendingReader = pendingReaders.get(socket.data);
      if (pendingReader) return readerSocketOpened(socket, pendingReader);
      socketOpened(socket);
    },
    close(socket, code, reason) {
      const relayed = relayedSocketOf(socket);
      if (relayed) return relayedSocketHandler.close(relayed, code, reason);
      const pendingReader = pendingReaders.get(socket.data)?.connection;
      if (pendingReader) {
        readerSockets.delete(pendingReader);
        return browserReaders.closed(pendingReader);
      }
      socketClosed(socket, code, reason);
    },
    async message(socket, raw) {
      const relayed = relayedSocketOf(socket);
      if (relayed) return relayedSocketHandler.message(relayed, raw);
      const pendingReader = pendingReaders.get(socket.data)?.connection;
      if (pendingReader) return browserReaders.said(pendingReader, String(raw));
      await socketSaid(socket, raw);
    },
  };

  function socketOpened(socket: BrowserSocket) {
    hub.add(socket);
    if (socket.data.role === "page") sendSnapshot(socket);
    else {
      desktopApp.connected(socket, socket.data.desktopAppCode);
      hub.send(socket, { type: "waiting.counted", ...conversations.waiting() });
      hub.send(socket, { type: "running-turns.counted", count: conversations.runningTurnsCount() });
      if (newerVersion.current && socket.data.deviceId === null) hub.send(socket, { type: "newer-version.found", newerVersion: newerVersion.current });
    }
    if (socket.data.deviceId) deviceCameOrLeft(socket.data.deviceId);
    else if (socket.data.role === "page") hub.send(socket, devicesListed(socket));
  }

  function socketClosed(socket: BrowserSocket, code: number, reason: string) {
    hub.remove(socket);
    terminals.socketClosed(socket);
    if (socket.data.carriesAgents) rooms.bringerLeft(socket.data.personId);
    roomPresence.closed(socket.data);
    desktopApp.disconnected(socket);
    if (socket.data.deviceId) deviceCameOrLeft(socket.data.deviceId);
    if (code !== 1000 && code !== 1001) console.log(`browser socket closed: ${code} ${reason}`);
  }

  async function socketSaid(socket: BrowserSocket, raw: string | Buffer) {
    if (socket.data.role === "notifier") return;
    try {
      const sent: unknown = JSON.parse(String(raw));
      if (browserReaderSockets.has(socket.data) && !SENT_BY_BROWSER_READERS.has((sent as { type?: unknown })?.type as string)) return;
      const admitted = socket.data.isOwner ? (sent as ClientMessage) : admittedFromPerson(sent, personInRooms(socket.data.personId));
      if (admitted) await dispatch(socket, admitted);
    } catch (error) {
      hub.send(socket, { type: "error", ...failure(error) });
    }
  }

  const options = serveOptions({
    hostname: "127.0.0.1",
    port: config.port,
    // An agent's ask waits here for the user's answer, longer than Bun's default timeout lets a request take. The network
    // listener keeps that default, so a device on the network cannot hold its sockets open by going quiet.
    idleTimeout: 0,
    development: config.developmentMode,
    routes: onLoopbackListener({ ...routesForDevices, ...routesForThisMachine }),
    fetch: (request, server) => {
      noteWhetherMadeOnThisComputer(request, server);
      return upgradeSockets(request, server);
    },
    websocket,
  });
  const networkOptions =
    network && certificate
      ? serveOptions({
          hostname: "0.0.0.0",
          port: network.port,
          tls: { cert: certificate.chain, key: certificate.key },
          development: config.developmentMode,
          routes: routesForDevices,
          fetch: upgradeSockets,
          websocket,
        })
      : null;
  const server = Bun.serve(options);
  const networkServer = networkOptions && Bun.serve(networkOptions);
  const tunnelServers = new Set<() => void>();

  /** Marks each request a route takes as come through the tunnel from `end`, before the route's own checks run. */
  function throughTunnel<R extends Record<string, unknown>>(routes: R, end: TunnelEnd): R {
    return withEachHandler(routes, (_, handler) => (request, server) => {
      tunnelEnds.set(request, end);
      return handler(request, server);
    });
  }

  /** A device's own listener serves the device routes alone; an invite's joining listener, reached with its one-time key, serves joining alone. */
  function serveTunnel(socket: string, end: TunnelEnd): TunnelListener {
    const notFound = () => new Response("not found", { status: 404 });
    const tunnelOptions =
      "deviceId" in end
        ? serveOptions({
            unix: socket,
            development: config.developmentMode,
            routes: throughTunnel(routesForDevices, end),
            fetch: (request, server) => {
              tunnelEnds.set(request, end);
              return upgradeSockets(request, server);
            },
            websocket,
          })
        : serveOptions({
            unix: socket,
            development: config.developmentMode,
            routes: throughTunnel({ "/join": { POST: join }, "/join-challenges": { POST: challengeRoomJoin } }, end),
            fetch: notFound,
            websocket,
          });
    const tunnelServer = Bun.serve(tunnelOptions);
    const reload = () => tunnelServer.reload(tunnelOptions);
    tunnelServers.add(reload);
    return {
      stop: () => {
        tunnelServers.delete(reload);
        tunnelServer.stop(true);
      },
    };
  }

  p2p?.start(serveTunnel, sendDevicesToEveryPage);
  store.sharesWithoutKeys().forEach((roomId) => store.setShareKey(roomId, newShareKey()));
  endExpiredShares();
  p2p?.startBrowsers(serveBridgedReaders, () => store.liveShareKeys(Date.now()));
  const endingExpiredShares = setInterval(() => {
    endExpiredShares();
    browserReaders.expire();
  }, SHARES_LOOKED_AT_EVERY_MS);
  /** The page bundle is built once per set of routes, so setting the same routes again rebuilds it from the current source. */
  const rebuildUi = () => {
    if (webBundle) return webBundle.rebuild();
    server.reload(options);
    if (networkServer && networkOptions) networkServer.reload(networkOptions);
    tunnelServers.forEach((reload) => reload());
  };
  const stop = () => {
    clearInterval(endingExpiredShares);
    p2p?.stop();
    server.stop(true);
    networkServer?.stop(true);
  };
  return { stop, rebuildUi };
}

type RouteHandler = (request: Request, server: unknown) => unknown;

/** The routes with each handler, of every method, put through `wrap`; the page bundles and static responses stay as they are. */
function withEachHandler<R extends Record<string, unknown>>(routes: R, wrap: (path: string, handler: RouteHandler) => RouteHandler): R {
  const isMethods = (route: object) => Object.keys(route).length > 0 && Object.keys(route).every((key) => /^[A-Z]+$/.test(key));
  const wrapped = (path: string, route: unknown): unknown => {
    if (typeof route === "function") return wrap(path, route as RouteHandler);
    if (route && typeof route === "object" && isMethods(route)) return Object.fromEntries(Object.entries(route).map(([method, handler]) => [method, wrapped(path, handler)]));
    return route;
  };
  return Object.fromEntries(Object.entries(routes).map(([path, route]) => [path, wrapped(path, route)])) as R;
}

/** Types the options where they are written, so they can be passed to both Bun.serve and server.reload. */
function serveOptions<R extends string>(options: Bun.Serve.Options<SocketData, R>) {
  return options;
}
