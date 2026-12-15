import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HostProblemError, type AgentGone } from "../../shared/host-problems.ts";
import {
  fullImageName,
  HELD_CHANGES_MOST,
  ownerKey,
  roomSandbox,
  sameOwner,
  SANDBOXED_HARNESSES,
  SETUP_NOT_STARTED,
  sharesKernel,
  toolNameOf,
  workspaceSandbox,
  type HeldChange,
  type HeldChangeAnswer,
  type HeldChangeText,
  type OwnedSetup,
  type SandboxAvailability,
  type SandboxBlocker,
  type SandboxedHarness,
  type SandboxFolder,
  type SandboxFolderRefusal,
  type SandboxFolderState,
  type SandboxNetwork,
  type SandboxOwner,
  type SandboxSetting,
  type SandboxKind,
  type SandboxSetup,
  type SandboxSetupStage,
  type SandboxTool,
  type SetupPiece,
  type SetupStep,
  type UnusableBase,
  type ImageSetup,
  type SetupImageProblem,
  type SandboxReach,
} from "../../shared/sandbox.ts";
import type { BusyWith, Conversation } from "../../shared/model.ts";
import type { AgentLaunch } from "../acp/harness.ts";
import type { Store } from "../store.ts";
import { addedFolderRefusal, foldersMounted, repositoryRefusal, type FolderSurroundings, type FoldersMounted, type LeftOutFolder, type MountedFolder, type OtherSandboxes } from "./added-folders.ts";
import { AGENT_USER, environmentInVm, HOME_IN_VM, NETWORK_RELAY_PORT, OPENCODE_CANVAS_PLUGIN_IN_VM, SCRIPTS_IN_VM, sessionProxyEnvironment, SHELL_IN_VM, vmEnvironment, withAnyFolderSafe, type SandboxedKind } from "./agent-environment.ts";
import { startCanvasSocket, type SandboxCanvas } from "./canvas-socket.ts";
import { guardMounts, MANIFEST_FOLDER_IN_VM, RAW_FOLDERS_IN_VM, SOCKETS_IN_VM, unprotected, type GuardedFolder } from "./guard.ts";
import { guardPlanOf, partsNamedFrom, sandboxRefusalOf, withMoreParts, type GuardPlan, type MiradorPlaces, type NamedByGit } from "./guarded-workspace.ts";
import { HeldFiles, HeldFilesRefused, type HeldSandbox } from "./held-files.ts";
import { AGENT_RUN_VARIABLE } from "./in-vm/end-run.ts";
import type { PlacesPutBack, PlacesRequest } from "./in-vm/held-places.ts";
import { emptyKeptCaches, keptCachesSize, madeKeptCaches, removeKeptCaches } from "./kept-caches.ts";
import { agentCheck, agentVerdictIn, baseCheck, CHECK_TIMEOUT_MS, verdictIn } from "./base-check.ts";
import { lastLineOf } from "./container-cli.ts";
import { BaseNotPulled, defaultBaseTag, isMiradorsBase, SetupBuildFailed, SetupFailed } from "./image.ts";
import { ownerOfSetupImage, SETUP_IMAGE_NAME, setupBuildOf, type SetupBuild } from "./image-setup.ts";
import { routeByKey, secretsOf, startModelProxy, type ModelRoute } from "./model-proxy.ts";
import { startNetworkProxy, type NetworkProxy, type NetworkWatch } from "./network-proxy.ts";
import { entryOf, isInside, realOrAsIs, wayTo, type WayTo } from "./paths-on-disk.ts";
import { PlanWatch } from "./plan-watch.ts";
import { removeLeftSocketFolders, SOCKETS_FOLDER_PREFIX } from "./socket-folders.ts";
import { BUN_IN_VM, INSTALLER_IMAGES, nativeProgramInVm, TOOLS_IN_VM, TOOLS_OF_EVERY_VM, toolFolderOf, toolOfAgent, ToolInstallFailed, ToolsFolder, type AgentTools } from "./tools-folder.ts";
import type { RunningSocket } from "./vm-connections.ts";
import type { ProfileTools } from "./agent-version.ts";
import { PulledImages } from "./pulled-images.ts";
import { sameKept, type KeptBusy, type KeptOnDisk, type KeptUse, type SandboxDisk, type SandboxKept } from "../../shared/sandbox-disk.ts";
import { HOST_LABEL, OWNER_LABEL, SandboxNotReady, type AgentInVm, type BaseImage, type Mount, type OwnBase, type ThrowawayRun, type Relay, type VmLauncher } from "./vm-launcher.ts";

/** The ports a sandbox's VM gives its agents on its own 127.0.0.1, relayed to Mirador's sockets on this computer. */
export const CANVAS_RELAY_PORT = 7701;
export const MODEL_RELAY_PORT = 7702;

const IN_VM_SCRIPTS = join(import.meta.dir, "in-vm");
const OPENCODE_CANVAS_PLUGIN_SOURCE = join(import.meta.dir, "..", "acp", "opencode-canvas-plugin");
const PUT_BACK_WITHIN_MS = 30_000;
/** How long a look at what runs in a shell's terminal in its VM may take. */
const FOREGROUND_LOOK_WITHIN_MS = 5_000;
/** What a shell someone types in is told of the terminal it runs on. */
const ON_A_TERMINAL = { TERM: "xterm-256color", COLORTERM: "truecolor" } as const;
/** How long ending an agent's run in its VM may take: what the harness waits for it, at most, before it kills the agent's process regardless. */
const END_RUN_WITHIN_MS = 5_000;

/** How long linking the kept download caches into a VM's home may take. */
const LINK_CACHES_WITHIN_MS = 10_000;

/** Claude Code took about 600 MiB after a short turn; two agents at once fit in this. */
const VM_MEMORY = "3G";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A sandbox's own folder in Mirador's data: a room's by its id, as it always was, and a workspace's apart from them. */
export const sandboxFolder = (dataDir: string, { kind, id }: SandboxOwner) => (kind === "room" ? join(dataDir, "sandbox", id) : join(dataDir, "sandbox", "workspaces", id));

/** Where a sandbox's agents of a kind keep their config and sessions: in Mirador's data, and at the same path in the VM. */
export const sandboxConfigFolder = (dataDir: string, owner: SandboxOwner, harness: SandboxedHarness, profileId?: string) =>
  profileId ? join(sandboxFolder(dataDir, owner), harness, shortHash(profileId, 16)) : join(sandboxFolder(dataDir, owner), harness);

/** Where a VM's guard is told what it guards: a folder of its own, which nothing else is mounted from. */
const manifestFolder = (dataDir: string, { owner, name }: Pick<SandboxVm, "owner" | "name">) => join(sandboxFolder(dataDir, owner), "guard", name);

const sandboxConfigFolders = (dataDir: string, owner: SandboxOwner) => SANDBOXED_HARNESSES.map((harness) => sandboxConfigFolder(dataDir, owner, harness));

/** Where what a sandbox's package managers downloaded is kept between its VM's starts: in Mirador's data, and at the same path in the VM. */
export const keptCachesFolder = (dataDir: string, owner: SandboxOwner) => join(sandboxFolder(dataDir, owner), "caches");

/** The canvas of a conversation, as its agent reaches it in its sandbox's VM. */
export const sandboxCanvasAddress = (conversationId: string) => `http://127.0.0.1:${CANVAS_RELAY_PORT}/mcp/${conversationId}`;

/**
 * Whether the conversation's agent works in this sandbox: a room's work in their room's, a workspace's own, outside its
 * rooms, in its workspace's whenever it is marked in the sandbox.
 */
export const belongsToSandbox = ({ roomId, workspaceId, inSandbox }: Pick<Conversation, "roomId" | "workspaceId" | "inSandbox">, owner: SandboxOwner) =>
  owner.kind === "room" ? roomId === owner.id : workspaceId === owner.id && roomId === undefined && inSandbox === true;

/** Whether a workspace's sandbox is in use: turned on for new conversations, or still holding at least one conversation. */
export function workspaceSandboxActive(store: Pick<Store, "findWorkspace" | "hasSandboxedConversationInWorkspace">, workspaceId: string) {
  const workspace = store.findWorkspace(workspaceId);
  if (!workspace) return false;
  return workspace.sandbox.on || store.hasSandboxedConversationInWorkspace(workspaceId);
}

/** Whether a room's or workspace's sandbox is in use now. */
export function sandboxActive(store: Pick<Store, "findRoom" | "findWorkspace" | "hasSandboxedConversationInWorkspace">, owner: SandboxOwner) {
  return owner.kind === "room" ? store.findRoom(owner.id)?.sandbox.on === true : workspaceSandboxActive(store, owner.id);
}

/** The sandbox a conversation's agent runs in: its room's or workspace's, and how that has it set. */
export interface ConversationSandbox {
  owner: SandboxOwner;
  setting: SandboxSetting;
}

/**
 * The sandbox a conversation's agent runs in: its room's while that room has one on, or its workspace's while the
 * conversation is in the sandbox (whether or not new conversations in the workspace start there). Null where it runs on
 * this computer.
 */
export function sandboxOfConversation(
  store: Pick<Store, "findRoom" | "findWorkspace">,
  { roomId, workspaceId, inSandbox }: { roomId?: string; workspaceId?: string; inSandbox?: true },
): ConversationSandbox | null {
  if (roomId) {
    const room = store.findRoom(roomId);
    return room?.sandbox.on ? { owner: roomSandbox(roomId), setting: room.sandbox } : null;
  }
  if (!inSandbox) return null;
  const workspace = workspaceId === undefined ? undefined : store.findWorkspace(workspaceId);
  return workspace ? { owner: workspaceSandbox(workspace.id), setting: workspace.sandbox } : null;
}

const modelAddress = (profileId: string) => `http://127.0.0.1:${MODEL_RELAY_PORT}/p/${profileId}`;

/** What the sandboxes need of the rest of the host, for each room or workspace with one. */
export interface SandboxHost {
  dataDir: string;
  places: MiradorPlaces;
  workspaceOf(owner: SandboxOwner): string | null;
  canvasOf(owner: SandboxOwner): SandboxCanvas;
  /** The room's or workspace's own agents at work in the sandbox, by profile id, and their conversations. */
  atWork(owner: SandboxOwner): { agents: string[]; conversationIds: string[] };
  /** Where setting up the sandbox stands, each time it moves on. */
  setupChanged(owner: SandboxOwner, setup: SandboxSetup): void;
  /** The owner's own image for the sandbox's VM to run on, as they named it; null for Mirador's base. */
  baseImageOf(owner: SandboxOwner): string | null;
  /** What makes the image the sandbox's VM runs on out of its base image; null where it runs on the base image as it is. */
  imageSetupOf(owner: SandboxOwner): ImageSetup | null;
  /** Looks again at the file the sandbox's workspace may describe its image in, as each turn starts and ends and as a held change is answered. */
  lookAtImageFile(owner: SandboxOwner): void;
  /** The sandbox's held changes, each time one comes or is answered, and whether it holds as many as it may. */
  heldChanged(owner: SandboxOwner, changes: HeldChange[], full: boolean): void;
  /** The folders of this computer the owner added to the sandbox, oldest first. */
  foldersOf(owner: SandboxOwner): SandboxFolder[];
  /** What the sandbox reaches now besides the model and Mirador; nothing while it is off or gone. */
  reachOf(owner: SandboxOwner): SandboxReach;
  /** Whether what the sandbox's package managers download is kept between its VM's starts. */
  keepsCachesOf(owner: SandboxOwner): boolean;
  /** What is told of each connection the web proxy of a VM of the sandbox refuses or lets through: one for its own agents, or for an agent brought into its room. */
  networkWatchOf(owner: SandboxOwner, broughtAgent: string | null): NetworkWatch;
  /** What the other rooms' and workspaces' sandboxes work in. */
  otherSandboxes(owner: SandboxOwner): OtherSandboxes;
  /** The sandbox's agents' VM started, with what of its added folders it mounted and what it left out, or it stopped. */
  agentsVmChanged(owner: SandboxOwner): void;
  /** The runtime runs VMs here otherwise than it said before, as one whose daemon started after Mirador. */
  runtimeChanged(): void;
}

/**
 * What an agent's launch in the VM needs: the room or workspace it works for and whether that allows a sandbox that
 * shares this computer's kernel, its profile's agent kind at its version, the folder it works in, what it is given, the
 * model API its requests go on to with the key, and its command in the VM.
 */
export interface AgentInSandbox {
  owner: SandboxOwner;
  allowsSharedKernel: boolean;
  profileId: string;
  kind: SandboxedKind;
  /** The version of its kind's program on this computer, which its VM runs from the tools folder. */
  version: string;
  workingDirectory: string;
  given: Record<string, string>;
  routes: ModelRoute[];
  agent: string[];
}

/**
 * An agent someone brought into a room, which runs on their own computer and has its calls in the room's workspace done
 * in a VM, which runs none of the agent kinds: the command of one call.
 */
export interface BroughtAgentInSandbox {
  owner: SandboxOwner;
  agentId: string;
  allowsSharedKernel: boolean;
  workingDirectory: string;
  command: string[];
}

/**
 * A shell someone types in, in a conversation's terminal: the room or workspace whose sandbox the conversation works in
 * and whether that allows one that shares this computer's kernel, the conversation, as whose its requests go out, and
 * the folder it starts in.
 */
export interface ShellInSandbox {
  owner: SandboxOwner;
  allowsSharedKernel: boolean;
  conversationId: string;
  workingDirectory: string;
}

/**
 * The process on this computer that carries a shell in a sandbox's VM on its own terminal. The VM runs while the shell
 * does, until it is told gone.
 */
export interface SandboxShell {
  command: string[];
  environment: Record<string, string>;
  /** What runs in the foreground of the shell's terminal in the VM; null while the shell waits at its prompt, or can't be asked. */
  foregroundCommand(): Promise<string | null>;
  /** Ends the shell in the VM with all it started there. */
  endInside(): Promise<void>;
  gone(): void;
}

interface SandboxVm {
  key: string;
  owner: SandboxOwner;
  /** The agent someone brought that the VM is for alone; null for the VM of the room's or workspace's own agents. */
  broughtAgent: string | null;
  name: string;
  base: BaseImage;
  /** The workspace as its room or workspace named it when the VM started. */
  workspace: string | null;
  /** What the VM's agents can write, without links, as the VM starts on it: the workspace, then each folder added read and write it mounts. */
  writableRoots: string[];
  /** The held files of each of `writableRoots`. */
  helds: HeldFiles[];
  /** The folders the owner had added as the VM started. */
  folders: SandboxFolder[];
  /** Whether the VM started with the sandbox's kept download caches. */
  keepsCaches: boolean;
  started: Promise<void>;
  /** Over once its start is, however that came out. */
  startOver: Promise<unknown>;
  /** The VM's start on this computer, once asked for: a stop waits for it, as one that came first would leave it running. */
  launching?: Promise<void>;
  running: boolean;
  /** The VM's stop, once asked for. */
  halted?: Promise<void>;
  /** Why it was stopped, where its agents' processes went away with it for a reason to be told. */
  stoppedAs?: AgentGone;
  /** The VM stopped, and its held files are no longer its business. */
  left: boolean;
  /** The agents at work in it, or a brought agent's calls under way there. */
  agents: number;
  stopTimer?: ReturnType<typeof setTimeout>;
  sockets: RunningSocket[];
  /** The VM's way out, once it is there. */
  network?: NetworkProxy;
  /** The folder of the VM's own sockets, once made. */
  socketsFolder?: string;
  /** The model API routes of each agent's profile, by profile id, as the agents last started. */
  routes: Map<string, ModelRoute[]>;
  stopping?: Promise<void>;
}

/** How the guard of each VM that works in a workspace guards it while any of them does, and the folder of the disk it was when that was planned. */
interface WorkspacePlan {
  guarded: PlannedFolder;
  entry: string | null;
}

/** A folder the VM's agents write, as its guard keeps it, with what git there names by whole path, wherever it is. */
interface PlannedFolder extends GuardedFolder {
  named: NamedByGit;
}

/**
 * What a VM sees of its agents' besides the workspace and Mirador's scripts, mounted as it is or through the guard, and
 * what leads to their canvases and models.
 */
interface SeenInVm {
  mounts: Mount[];
  guarded: GuardedFolder[];
  relays: Relay[];
}

/** The VM of an agent someone brought sees none of it. */
const NOTHING_OF_THE_AGENTS: SeenInVm = { mounts: [], guarded: [], relays: [] };

/** What a sandbox's VM mounted of its added folders and left out as it last started, and the folders it started with. */
interface FolderStart extends FoldersMounted {
  startedWith: MountedFolder[];
}

const sameFolder = (a: MountedFolder) => (b: MountedFolder) => a.path === b.path && a.writable === b.writable;

/** What git names by whole path in one of a sandbox's folders, its workspace or one added read and write. */
interface NamedIn {
  folder: string;
  named: NamedByGit;
}

/**
 * The folders a VM's agents write, each guarded also for what git in the sandbox's other folders reads or runs in it,
 * as a config of one includes a file of another or names a hooks folder there, whether that other folder is in this VM
 * or not, as for a brought agent's; the VM does not start where its guard couldn't keep that.
 */
async function guardedTogether(folders: GuardedFolder[], namedInSandbox: NamedIn[]): Promise<GuardedFolder[]> {
  return Promise.all(
    folders.map(async ({ folder, parts }) => {
      const others = namedInSandbox.filter((other) => other.folder !== folder).map(({ named }) => named);
      const named = await partsNamedFrom(folder, others, parts.gitFolders);
      if ("refused" in named) throw new SandboxNotReady({ kind: "blocked", blocker: named.refused });
      return { folder, parts: withMoreParts(parts, named) };
    }),
  );
}

const leftOutAs = (refusal: SandboxFolderRefusal) => ({ leftOut: { kind: "refused", refusal } as LeftOutFolder });

const leftOutFor = (error: unknown) => leftOutAs(error instanceof HeldFilesRefused ? { kind: "held-files-refused" } : { kind: "could-not-mount", cause: messageOf(error) });

const shortHash = (text: string, length = 10) => createHash("sha256").update(text).digest("hex").slice(0, length);

const atItsOwnPath = (path: string, readOnly: boolean): Mount => ({ source: path, target: path, readOnly });

const overlap = (a: string, b: string) => isInside(a, b) || isInside(b, a);

const isWithin = (path: string, folder: string) => path !== folder && isInside(path, folder);

const endOf = ({ places }: WayTo) => places.at(-1)!;

const isOnTheWay = (folder: string, way: WayTo) => way.places.some((place) => isInside(place, folder)) || isInside(folder, endOf(way));

const nests = (a: WayTo, b: WayTo) => [[a, b] as const, [b, a] as const].some(([inner, outer]) => inner.places.some((place) => isWithin(place, endOf(outer))));

const sameFolders = (a: SandboxFolder[], b: SandboxFolder[]) => JSON.stringify(a.map(({ path, writable }) => [path, writable])) === JSON.stringify(b.map(({ path, writable }) => [path, writable]));

/** What a put-back in the VM printed, as far as it has the shape of one: anything else is taken as no answer. */
function putBackIn(printed: string): PlacesPutBack {
  const parsed = JSON.parse(printed) as Partial<PlacesPutBack>;
  if (!Array.isArray(parsed.found) || !parsed.found.every((entry) => typeof entry?.path === "string" && typeof entry.found?.kind === "string")) throw new Error("not a put-back");
  return { found: parsed.found, failed: [] };
}

const writesOnTheWay = (way: WayTo) => (vm: SandboxVm) => vm.writableRoots.some((root) => isOnTheWay(root, way));

const worksInWorkspace = (workspace: string) => (vm: SandboxVm) => vm.writableRoots[0] === workspace;

const isBrought = ({ broughtAgent }: SandboxVm) => broughtAgent !== null;

/** Where the VM writes on the way to another's workspace, as what keeps that one's from starting. */
function overlappedBy({ writableRoots }: SandboxVm, way: WayTo): SandboxBlocker {
  const folder = writableRoots.find((root) => isOnTheWay(root, way))!;
  return { kind: folder === writableRoots[0] ? "workspace-overlaps-sandbox-workspace" : "workspace-overlaps-sandbox-folder", folder };
}

const agentsVmKey = ownerKey;

const broughtVmKey = (owner: SandboxOwner, agentId: string) => `${ownerKey(owner)}/${agentId}`;

/** The folder of this computer's packages, with Mirador's own claude-agent-acp, which its agents run in the VM. */
const agentPackages = () => dirname(dirname(dirname(Bun.resolveSync("@agentclientprotocol/claude-agent-acp/package.json", import.meta.dir))));

/** This host's VMs, told from another Mirador's on this computer by the data folder they were started for. */
const hostLabelOf = (dataDir: string) => shortHash(dataDir);

/**
 * One light VM per sandboxed room and per sandboxed workspace, run by the launcher this computer has: set up on first use
 * (the runtime, the base image, built here, then the tools folder, with each agent kind at its version as one first
 * starts), started on its first turn, and stopped once its last agent has gone. Agents of every kind run in it at once. Its
 * agents start in it as the agent user; it has no network, only Mirador's canvas, model and web proxy sockets relayed in,
 * the proxy letting through what the owner has the sandbox reach, and the workspace, through a guard in the VM that keeps
 * its repository's config and hooks, and its held files, as they are. No VM sees another's sockets, config folder or canvases.
 * Whatever is not ready fails the turn. An agent someone brought into a sandboxed room has its calls done in a VM of its
 * own, which sees the workspace as the room's own VM does and none of what that one's agents have: their models, canvases,
 * settings, sessions or added folders.
 *
 * A mount follows whatever link stands where its source was, and a running VM's agents can put one wherever they write. So
 * whatever a starting VM mounts lies outside every running VM's writable roots, or is one of them, which nothing in that VM
 * can move: none starts where its workspace lies in or around where one that works elsewhere writes, and they start one at
 * a time. The VMs of one workspace, whoever's they are, share one plan of what their guards keep of it; once git reads or
 * runs more of it than that, they stop.
 */
export class Sandboxes {
  /** Where setting up each sandbox stands, of those set up since the host started. */
  private readonly setups = new Map<string, OwnedSetup>();
  /** The sandboxes being set up now. */
  private readonly preparing = new Map<string, Preparing>();
  /** The pulls of owners' base images under way, by piece: each beside the other pieces, as one may take long. */
  private readonly pulls = new Map<string, BasePull>();
  /** What the piece of setup under way told every sandbox being set up, which one whose pull ended meanwhile is told too. */
  private toldEveryOne: SandboxSetup | null = null;
  /** What of the setup is ready on this computer, by piece: the runtime, the base images, each owner's checked, and each tool. */
  private readonly ready = new Map<string, unknown>();
  /** The image each owner's setup made that its VMs run on, by the owner's key, as this host last removed the others. */
  private readonly setupImageKept = new Map<string, string | null>();
  /** The last piece of setup asked for: each is set up once the one before is over, one at a time. */
  private settingUp: Promise<unknown> = Promise.resolve();
  /** The piece of setup being made now, whichever sandbox asked for it first, and since when. */
  private making: (TakenStep & { startedAt: number }) | null = null;
  private readonly tools: ToolsFolder;
  /** The images Mirador pulled that weren't here, which it may offer to remove. */
  private readonly pulledImages: PulledImages;
  /** The VMs by their keys. */
  private readonly vms = new Map<string, SandboxVm>();
  /** Each sandbox's launch under way: one at a time, so no two VMs of one room or workspace ever start. */
  private readonly launching = new Map<string, Promise<unknown>>();
  /** The last VM's start asked for, over however it came out: the next VM is planned and mounted only then. */
  private lastStart: Promise<unknown> = Promise.resolve();
  private readonly hostLabel: string;
  private readonly heldStorageDir: string;

  constructor(
    private readonly launcher: VmLauncher,
    private readonly host: SandboxHost,
    private readonly idleStopMs = 5_000,
    /** Where each VM's sockets get a folder of their own. */
    private readonly socketsParent = tmpdir(),
    private readonly broughtIdleStopMs = 60_000,
    private readonly planLookedAtMs = 2_000,
  ) {
    this.hostLabel = hostLabelOf(host.dataDir);
    this.heldStorageDir = join(host.dataDir, "sandbox", "held-files");
    this.pulledImages = new PulledImages(host.dataDir);
    this.tools = new ToolsFolder(host.dataDir, { installerImage: (image, progress) => this.installerHere(image, progress), runOnce: (run, timeoutMs) => launcher.runOnce(run, timeoutMs) });
    for (const persisted of HeldFiles.loadPersisted(this.heldStorageDir, (held) => this.heldSandbox(() => held().owners(), new Set()))) {
      this.stoppedHeld.add(persisted);
    }
  }

  availability() {
    return this.launcher.availability();
  }

  private askingAgain: Promise<void> | null = null;

  /**
   * Whether VMs run here now: where the runtime couldn't run them, it is asked again first, as where its daemon had not
   * started with Mirador, and the host is told where it says otherwise now.
   */
  async availabilityNow(): Promise<SandboxAvailability> {
    if (!this.availability().available) await (this.askingAgain ??= this.askedAgain().finally(() => (this.askingAgain = null)));
    return this.availability();
  }

  private async askedAgain() {
    if (await this.launcher.askAgain()) this.host.runtimeChanged();
  }

  private leftoversGone: Promise<void> | null = null;

  /**
   * The VMs a previous run of this host left behind go once, before its first VM starts, as each VM is named after its
   * owner; never again, where that failed too, as this host's own VMs would go with them.
   */
  private removedLeftovers() {
    return (this.leftoversGone ??= this.launcher
      .removeLeftovers(this.hostLabel)
      .catch((error: unknown) => console.error("removing the VMs a previous run of this host left failed:", error)));
  }

  /** Where setting up each sandbox stands, of those set up since the host started. */
  setupStates(): OwnedSetup[] {
    return [...this.setups.values()];
  }

  private setupOf(owner: SandboxOwner): SandboxSetup {
    return this.setups.get(ownerKey(owner))?.setup ?? SETUP_NOT_STARTED;
  }

  private agentsVm(owner: SandboxOwner) {
    return this.vms.get(agentsVmKey(owner));
  }

  private vmsOf(owner: SandboxOwner) {
    return [...this.vms.values()].filter((vm) => ownerKey(vm.owner) === ownerKey(owner));
  }

  confirmedRunning(owner: SandboxOwner): boolean {
    return this.agentsVm(owner)?.running === true;
  }

  heldChanges(): HeldChange[] {
    return this.ownersOfHeld().flatMap((owner) => this.changesFor(owner));
  }

  private ownersOfHeld(): SandboxOwner[] {
    return [...new Map(this.allHelds().flatMap((held) => held.owners().map((owner) => [ownerKey(owner), owner]))).values()];
  }

  private changesFor(owner: SandboxOwner): HeldChange[] {
    return this.heldsOf(owner).flatMap((held) => held.changesFor(owner));
  }

  /** The rooms and workspaces whose VM stopped as they hold as many changes as one may, in the workspace or in a folder. */
  holdingTooMany(): SandboxOwner[] {
    return this.ownersOfHeld().filter((owner) => this.holdsTooMany(owner));
  }

  heldChangeText(owner: SandboxOwner, changeId: string): HeldChangeText | null {
    return (
      this.heldsOf(owner)
        .map((held) => held.textOf(changeId))
        .find((text) => text !== null) ?? null
    );
  }

  /**
   * Why a sandbox can't work in the workspace: what keeps it from any sandbox; and, for the room's or workspace's sandbox
   * `turningOn`, another sandbox that is on writing in it or around it, as in its own workspace or a folder read and
   * write, whose agents could swap it for a link. Null where it can.
   */
  async workspaceRefusal(workspace: string, turningOn?: SandboxOwner): Promise<SandboxBlocker | null> {
    const refused = await sandboxRefusalOf(workspace, this.host.places);
    if (refused || !turningOn) return refused;
    return (await this.besideOthersRefusal(workspace, turningOn)) ?? this.besideWritableFoldersRefusal(workspace, turningOn);
  }

  /**
   * Another sandbox's agents could have put a link on the way to the workspace, or could yet: those of one that is on and
   * works inside it or around it, in the very same workspace aside, where they can't move it; or of one with a folder
   * read and write, where the way follows a link in that folder; or of any that worked in a folder once, this one too,
   * where the way follows a link inside it. Null where none could.
   */
  private async besideOthersRefusal(workspace: string, owner: SandboxOwner): Promise<SandboxBlocker | null> {
    const others = this.host.otherSandboxes(owner);
    const way = await wayTo(workspace);
    const nested = (await Promise.all(others.workspaces.map(wayTo))).find((other) => nests(way, other));
    if (nested) return { kind: "workspace-overlaps-sandbox-workspace", folder: endOf(nested) };
    const writable = await Promise.all(others.writableFolders.map(realOrAsIs));
    const linking = writable.find((folder) => way.links.some((link) => isInside(link, folder)));
    if (linking) return { kind: "workspace-overlaps-sandbox-folder", folder: linking };
    const left = await Promise.all(others.foldersLeft.map(realOrAsIs));
    const leftBehind = way.links.find((link) => left.some((folder) => link !== folder && isInside(link, folder)));
    return leftBehind ? { kind: "way-through-link-sandbox-left", link: leftBehind } : null;
  }

  private async besideWritableFoldersRefusal(workspace: string, owner: SandboxOwner): Promise<SandboxBlocker | null> {
    const way = await wayTo(workspace);
    const writableFoldersOn = await Promise.all(this.host.otherSandboxes(owner).writableFoldersOn.map(realOrAsIs));
    const written = writableFoldersOn.find((folder) => isOnTheWay(folder, way));
    return written ? { kind: "workspace-overlaps-sandbox-folder", folder: written } : null;
  }

  /** Why the folder, given without links, can't be in the sandbox with this access beside `others`, its other added folders; null where it can. */
  async folderRefusal(owner: SandboxOwner, folder: MountedFolder, others: string[]): Promise<SandboxFolderRefusal | null> {
    return addedFolderRefusal(folder, await this.folderSurroundings(owner), others);
  }

  private async folderSurroundings(owner: SandboxOwner): Promise<FolderSurroundings> {
    const workspace = this.host.workspaceOf(owner);
    const { workspaces, writableFolders, writableFoldersOn, foldersLeft } = this.host.otherSandboxes(owner);
    const real = (paths: string[]) => Promise.all(paths.map(realOrAsIs));
    return {
      places: this.host.places,
      workspace: workspace && (await realpath(workspace).catch(() => null)),
      sandboxOwn: [
        ...sandboxConfigFolders(this.host.dataDir, owner),
        keptCachesFolder(this.host.dataDir, owner),
        agentPackages(),
        IN_VM_SCRIPTS,
        SCRIPTS_IN_VM,
        OPENCODE_CANVAS_PLUGIN_SOURCE,
        OPENCODE_CANVAS_PLUGIN_IN_VM,
        SOCKETS_IN_VM,
        RAW_FOLDERS_IN_VM,
        MANIFEST_FOLDER_IN_VM,
      ],
      socketsParent: this.socketsParent,
      otherSandboxes: { workspaces: await real(workspaces), writableFolders: await real(writableFolders), writableFoldersOn: await real(writableFoldersOn), foldersLeft: await real(foldersLeft) },
    };
  }

  /** Whether the sandbox's VM runs, or is starting, with other folders than the owner has added to it now. */
  runsWithOtherFolders(owner: SandboxOwner) {
    const vm = this.agentsVm(owner);
    return vm !== undefined && !vm.stopping && !sameFolders(vm.folders, this.host.foldersOf(owner));
  }

  /** What each VM of a sandbox mounted of its added folders and left out as it last started, by `ownerKey`, kept once it stops. */
  private readonly folderStarts = new Map<string, FolderStart>();

  /** The added folders the sandbox's running VM mounted; none where it doesn't run. */
  mountedFolders(owner: SandboxOwner): MountedFolder[] {
    return this.agentsVm(owner)?.running ? (this.folderStarts.get(ownerKey(owner))?.mounted ?? []) : [];
  }

  /**
   * Where an added folder stands with its access: left out as the VM last started with it so, waiting where the VM runs
   * without it so, or in the sandbox.
   */
  folderStateOf(owner: SandboxOwner, folder: MountedFolder): SandboxFolderState {
    const started = this.folderStarts.get(ownerKey(owner));
    const leftOut = started?.startedWith.some(sameFolder(folder)) ? started.leftOut.get(folder.path) : undefined;
    if (leftOut) return leftOut;
    return this.agentsVm(owner)?.running && !started?.mounted.some(sameFolder(folder)) ? { kind: "waiting" } : { kind: "in-sandbox" };
  }

  /**
   * Before an agent session starts on this computer in a folder a sandbox works in, its workspace or one added read and
   * write, its held files are looked at once more, so none the agents planted is loaded meanwhile; where one stays, the
   * session does not start.
   */
  async settleHeldFilesFor(directory: string) {
    const real = await realpath(directory).catch(() => directory);
    const settled = await Promise.all(this.allHelds().filter((held) => overlap(real, held.workspace)).map((held) => held.check()));
    if (settled.includes(false)) throw new HostProblemError({ code: "sandbox-held-files-unsettled" });
  }

  /** The VMs working in or around this folder, as their workspace or a folder added read and write, stop before Mirador writes there itself, so none races it. */
  async stopSandboxesWorkingIn(directory: string) {
    const real = await realpath(directory).catch(() => directory);
    const working = [...this.vms.values()].filter((vm) => vm.writableRoots.some((root) => overlap(real, root)));
    await Promise.all(working.map((vm) => this.stopVm(vm)));
  }

  /** Sets up what the owner's sandbox needs, and this agent kind at its version, as the owner turns it on, so the first turn need not wait for it. */
  prepareInBackground(owner: SandboxOwner, agent: AgentTools | null) {
    const preparing = this.availability().available
      ? this.preparedFor(owner, agent)
      : this.availabilityNow().then(({ available }) => (available ? this.preparedFor(owner, agent) : null));
    void preparing.catch(() => {});
  }

  /**
   * Removes the tools of agents' versions no profile runs any more, and what an install cut short left: only while no VM
   * runs, as a running one may run any of them.
   */
  async removeToolsNoneUses(used: AgentTools[]) {
    if (!this.availability().available) return;
    const kept: SandboxTool[] = [...TOOLS_OF_EVERY_VM, ...used.map(toolOfAgent)];
    await this.setupStep(async () => {
      if (this.vms.size > 0) return;
      await this.tools.keepOnly(kept);
      [...this.ready.keys()].filter(isToolKey).forEach((key) => this.ready.delete(key));
    });
  }

  /**
   * What Mirador keeps on this computer for sandboxes, each with the room it takes and what uses it, of these sandboxes on
   * and these profiles' tools, and why none of it may be removed now, where none may; null where sandboxes don't run here.
   */
  async keptOnDisk(sandboxesOn: SandboxOwner[], profilesTools: ProfileTools[]): Promise<SandboxDisk | null> {
    if (!this.availability().available) return null;
    const [images, tools] = await Promise.all([this.keptImages(), this.tools.onDisk()]);
    const everyVm = new Set(TOOLS_OF_EVERY_VM.map(toolFolderOf));
    const profilesOn = (folder: string) => profilesTools.filter(({ tools }) => toolFolderOf(toolOfAgent(tools)) === folder).map(({ profileId }) => profileId);
    const imagesKept = images.map(({ kept, bytes, downloadSize }): KeptOnDisk => ({ kept, bytes, downloadSize, usedBy: this.usesOf(kept, sandboxesOn) }));
    const toolsKept = tools.map(
      ({ folder, tool, bytes }): KeptOnDisk => ({
        kept: { kind: "tool", folder, tool },
        bytes,
        downloadSize: false,
        usedBy: { ...NOTHING_USES, profileIds: profilesOn(folder), everySandbox: everyVm.has(folder) },
      }),
    );
    return { onDisk: [...imagesKept, ...toolsKept], busy: this.busyForRemoval() };
  }

  /**
   * Removes something kept for sandboxes, as listed now, where nothing is busy: one at a time with the pieces of setup,
   * what was made of it forgotten first, so a sandbox that starts meanwhile makes it again. What the runtime said where it
   * couldn't; null where it went, wasn't listed, or something is busy, which the listing after tells.
   */
  async removeKept(kept: SandboxKept): Promise<string | null> {
    if (!this.availability().available || this.busyForRemoval()) return null;
    return this.setupStep(async () => {
      const listed: SandboxKept[] =
        kept.kind === "tool" ? (await this.tools.onDisk()).map(({ folder, tool }) => ({ kind: "tool", folder, tool })) : (await this.keptImages()).map((image) => image.kept);
      const here = listed.find((each) => sameKept(each, kept));
      if (!here || this.busyForRemoval()) return null;
      this.forgetMade(here);
      try {
        if (here.kind === "tool") await this.tools.remove(here.folder);
        else await this.launcher.removeImage(here.name);
      } catch (error) {
        return messageOf(error);
      }
      if (here.kind === "pulled-image") this.pulledImages.forget(this.runtimeKind(), here.name);
      return null;
    });
  }

  /** The images Mirador keeps here: its base images, those owners' setups built, and those it pulled that weren't here, which it forgets once they are gone. */
  private async keptImages(): Promise<{ kept: SandboxKept; bytes: number; downloadSize: boolean }[]> {
    const [images, currentBase] = await Promise.all([this.launcher.imagesOnDisk(), defaultBaseTag()]);
    const kind = this.runtimeKind();
    this.pulledImages.keepOnly(kind, new Set(images.map(({ name }) => fullImageName(name))));
    const pulled = new Set(this.pulledImages.of(kind));
    return images.flatMap(({ name, bytes, downloadSize }) => {
      const kept = keptImageOf(name, currentBase, pulled);
      return kept ? [{ kept, bytes, downloadSize }] : [];
    });
  }

  /** The sandboxes of these on that run on an image kept, as the host knows them now, and whether tools' installs run on it. */
  private usesOf(kept: SandboxKept, sandboxesOn: SandboxOwner[]): KeptUse {
    if (kept.kind === "base-image") return { ...NOTHING_USES, sandboxes: kept.current ? sandboxesOn.filter((owner) => this.host.baseImageOf(owner) === null) : [] };
    if (kept.kind === "setup-image") {
      const { owner } = kept;
      return { ...NOTHING_USES, sandboxes: owner === null ? [] : sandboxesOn.filter((each) => sameOwner(each, owner) && this.runsOnSetupImage(each, kept.name)) };
    }
    if (kept.kind === "pulled-image") {
      const full = fullImageName(kept.name);
      const namesIt = (owner: SandboxOwner) => {
        const base = this.host.baseImageOf(owner);
        return base !== null && fullImageName(base) === full;
      };
      return { ...NOTHING_USES, sandboxes: sandboxesOn.filter(namesIt), toolInstalls: INSTALLER_IMAGES.includes(full) };
    }
    return NOTHING_USES;
  }

  /** Whether the owner's sandbox runs on this image its setup built: the one this host kept for it, or, before it kept one, any. */
  private runsOnSetupImage(owner: SandboxOwner, name: string) {
    if (this.host.imageSetupOf(owner) === null) return false;
    const kept = this.setupImageKept.get(ownerKey(owner));
    return kept === undefined || kept === lastPartOf(name);
  }

  /** Why nothing kept may be removed now: a VM runs, starts or stops, or a sandbox is being set up or its image pulled. */
  private busyForRemoval(): KeptBusy | null {
    if (this.vms.size > 0 || this.launching.size > 0 || this.lingering.size > 0) return "running";
    return this.preparing.size > 0 || this.pulls.size > 0 || this.making !== null ? "setting-up" : null;
  }

  /** Forgets that what something kept is was made, so the next sandbox that needs it makes it again. */
  private forgetMade(kept: SandboxKept) {
    const made = (key: string) => {
      if (kept.kind === "tool") return isToolKey(key);
      if (kept.kind === "base-image") return kept.current && key === DEFAULT_BASE;
      if (kept.kind === "setup-image") return key === setupKey(lastPartOf(kept.name));
      return key === ownBaseKey(kept.name);
    };
    [...this.ready.keys()].filter(made).forEach((key) => this.ready.delete(key));
  }

  /** The VMs a previous run of this host left behind, from a crash, and the socket folders of any host gone since. */
  async reapLeftovers() {
    await removeLeftSocketFolders(this.socketsParent);
    if (this.availability().available) await this.removedLeftovers();
  }

  /**
   * The command and environment that start the agent in its sandbox's VM, the VM started first where it isn't running,
   * telling as it goes what it waits for. Throws SandboxNotReady when anything of it is not ready; nothing here ever runs
   * the agent on this computer.
   */
  async launch(agent: AgentInSandbox, told: (step: SandboxStartStep) => void = () => {}): Promise<AgentLaunch> {
    if (!this.availability().available) await this.availabilityNow();
    this.assertMayLaunch(agent, false);
    const { harness } = agent.kind;
    const tools = { harness, version: agent.version };
    let toldLast: SandboxStartStep | null = null;
    const tell = (step: SandboxStartStep) => step !== toldLast && told((toldLast = step));
    const first = this.firstStepOf(agent.owner, tools);
    if (first) tell(first);
    if (first === "preparing-sandbox") await this.preparedTellingWhatsNext(agent.owner, tools, tell);
    const vm = await this.oneLaunchAtATime(agent.owner, () => this.startedAgentsVm(agent.owner, tools, tell));
    const places = {
      configFolder: sandboxConfigFolder(this.host.dataDir, agent.owner, harness, harness === "claude" ? undefined : agent.profileId),
      modelBaseUrl: modelAddress(agent.profileId),
    };
    const environment = environmentInVm(agent.given, { kind: agent.kind, version: agent.version, base: vm.base }, places, agent.routes.flatMap(secretsOf));
    const launched = this.launchedIn(vm, { workingDirectory: agent.workingDirectory, environment, command: agent.agent });
    vm.routes.set(agent.profileId, agent.routes);
    return launched;
  }

  /**
   * The command and environment that do a brought agent's call in its own VM, started first where it isn't running; it
   * throws SandboxNotReady as `launch` does.
   */
  async launchForBrought(agent: BroughtAgentInSandbox): Promise<AgentLaunch> {
    if (!this.availability().available) await this.availabilityNow();
    this.assertMayLaunch(agent, true);
    const vm = await this.oneLaunchAtATime(agent.owner, () => this.startedBroughtVm(agent));
    return this.launchedIn(vm, { workingDirectory: agent.workingDirectory, environment: withAnyFolderSafe(vmEnvironment(vm.base, null)), command: agent.command });
  }

  /**
   * The command and environment that carry a shell in the sandbox's VM, as its agents' user, with their folders and their
   * way out, the VM started first where it isn't running, as `launch` does it. Throws SandboxNotReady as `launch` does;
   * nothing here ever runs the shell on this computer.
   */
  async shell({ owner, allowsSharedKernel, conversationId, workingDirectory }: ShellInSandbox): Promise<SandboxShell> {
    if (!this.availability().available) await this.availabilityNow();
    this.assertMayLaunch({ owner, allowsSharedKernel }, false);
    const vm = await this.oneLaunchAtATime(owner, () => this.startedAgentsVm(owner, null, () => {}));
    const environment = withAnyFolderSafe({ ...vmEnvironment(vm.base, null), ...sessionProxyEnvironment(conversationId), ...ON_A_TERMINAL });
    const run = randomUUID();
    const { command, environment: ofProcess, gone } = this.launchedIn(vm, { workingDirectory, environment, command: [SHELL_IN_VM], onTerminal: true }, run);
    return { command, environment: ofProcess, gone, endInside: () => this.endRunInVm(vm, run), foregroundCommand: () => this.foregroundCommandIn(vm, run) };
  }

  private async foregroundCommandIn(vm: SandboxVm, run: string) {
    const looked = await this.launcher.runAsAgent(vm.name, AGENT_USER, [BUN_IN_VM, `${SCRIPTS_IN_VM}/foreground-command.ts`, run], "", FOREGROUND_LOOK_WITHIN_MS).catch(() => null);
    return looked?.exitCode === 0 ? looked.stdout.trim() || null : null;
  }

  private assertMayLaunch({ owner, allowsSharedKernel }: Pick<AgentInSandbox, "owner" | "allowsSharedKernel">, brought: boolean) {
    const available = this.availability();
    if (!available.available) throw new SandboxNotReady({ kind: "unavailable", why: available.why });
    if (sharesKernel(available.kind) && !allowsSharedKernel) throw new SandboxNotReady({ kind: "shared-kernel-not-allowed" });
    if (this.tooManyHeldFor(owner, brought)) throw new SandboxNotReady({ kind: "too-many-held-changes", most: HELD_CHANGES_MOST });
  }

  /** Its run marked in its environment, so that it is ended in the VM with all it started there, alone of the VM's agents. */
  private launchedIn(vm: SandboxVm, { environment, ...process }: Pick<AgentInVm, "workingDirectory" | "environment" | "command" | "onTerminal">, run: string = randomUUID()) {
    const started = this.launcher.agentProcess({ vm: vm.name, user: AGENT_USER, ...process, environment: { ...environment, [AGENT_RUN_VARIABLE]: run } });
    vm.agents += 1;
    clearTimeout(vm.stopTimer);
    let gone = false;
    return {
      ...started,
      endInside: () => this.endRunInVm(vm, run),
      gone: () => {
        if (gone) return;
        gone = true;
        this.agentGone(vm);
      },
      goneAs: () => vm.stoppedAs,
    } satisfies AgentLaunch;
  }

  /** Ends the agent's run in its VM as the agents' user, the one user there allowed to signal them. */
  private async endRunInVm(vm: SandboxVm, run: string) {
    const ended = await this.launcher.runAsAgent(vm.name, AGENT_USER, [BUN_IN_VM, `${SCRIPTS_IN_VM}/end-run.ts`, run], "", END_RUN_WITHIN_MS);
    if (ended.exitCode !== 0) console.error(`could not end an agent's run in the sandbox ${vm.name}: exit ${ended.exitCode}`);
  }

  private oneLaunchAtATime<T>(owner: SandboxOwner, launch: () => Promise<T>): Promise<T> {
    const key = ownerKey(owner);
    const launched = (this.launching.get(key) ?? Promise.resolve()).catch(() => {}).then(launch);
    this.launching.set(key, launched);
    const forget = () => {
      if (this.launching.get(key) === launched) this.launching.delete(key);
    };
    launched.then(forget, forget);
    return launched;
  }

  /** One of the VM's agents went away; with the last of them, the VM stops a moment later, a brought agent's after it made no call for a while. */
  private agentGone(vm: SandboxVm) {
    if (this.vms.get(vm.key) !== vm) return;
    vm.agents = Math.max(0, vm.agents - 1);
    if (vm.agents > 0) return;
    clearTimeout(vm.stopTimer);
    vm.stopTimer = setTimeout(() => void this.stopVm(vm), vm.broughtAgent === null ? this.idleStopMs : this.broughtIdleStopMs);
    vm.stopTimer.unref();
  }

  /** At each turn's start the folders its VM works in are looked through, and the file its image may be described in looked at. */
  async turnStarted(owner: SandboxOwner) {
    this.host.lookAtImageFile(owner);
    await this.lookThroughFolders(owner);
  }

  /** At each turn's end the held files are looked at again, in case a watch event was missed, the folders looked through and the image's file looked at. */
  async turnEnded(owner: SandboxOwner) {
    await Promise.all(this.heldsOfVms(owner).map((held) => held.check()));
    this.host.lookAtImageFile(owner);
    await this.lookThroughFolders(owner);
  }

  /** The folders the sandbox's VMs work in are looked through for what repositories made there since they started have git read or run. */
  private async lookThroughFolders(owner: SandboxOwner) {
    await Promise.all(this.heldsOfVms(owner).map((held) => this.planWatches.get(held)?.lookThrough()));
  }

  private heldsOfVms(owner: SandboxOwner) {
    return [...new Set(this.vmsOf(owner).flatMap((vm) => vm.helds))];
  }

  async answerHeldChange(owner: SandboxOwner, changeId: string, answer: HeldChangeAnswer) {
    await Promise.all(this.heldsOf(owner).map((held) => held.answer(changeId, answer)));
    this.host.lookAtImageFile(owner);
  }

  /** The held files of the folders the sandbox works in, running VMs' and those a stopped one left waiting for the owner, each once. */
  private heldsOf(owner: SandboxOwner): HeldFiles[] {
    return this.allHelds().filter((held) => held.owners().some((of) => sameOwner(of, owner)));
  }

  private allHelds(): HeldFiles[] {
    return [...new Set([...[...this.vms.values()].flatMap(({ helds }) => helds), ...this.stoppedHeld])];
  }

  /** Whether the held files of the workspace or of a folder hold as many changes as each may: past that, the VM does not start until the owner answers some. */
  private holdsTooMany(owner: SandboxOwner) {
    return this.heldsOf(owner).some((held) => held.full());
  }

  /** Whether brought agents hold as many changes in the folder as they may: past that, only their VMs stay stopped. */
  private holdsTooManyForBrought(owner: SandboxOwner) {
    return this.heldsOf(owner).some((held) => held.fullForBrought());
  }

  private tooManyHeldFor(owner: SandboxOwner, brought: boolean) {
    return this.holdsTooMany(owner) || (brought && this.holdsTooManyForBrought(owner));
  }

  private heldChanged(owner: SandboxOwner) {
    this.host.heldChanged(owner, this.changesFor(owner), this.holdsTooMany(owner));
  }

  /** What the sandbox reaches changed: what its VMs may reach no longer is cut off, as the rest of their way out follows by itself. */
  networkChanged(owner: SandboxOwner) {
    this.vmsOf(owner).forEach(({ network }) => network?.networkChanged());
  }

  /** Stops the VM of the sandbox's own agents. */
  async stop(owner: SandboxOwner) {
    const vm = this.agentsVm(owner);
    if (vm) await this.stopVm(vm);
  }

  /** Stops the VM of an agent someone brought, as it works in the workspace no longer. */
  async stopBrought(owner: SandboxOwner, agentId: string) {
    const vm = this.vms.get(broughtVmKey(owner, agentId));
    if (vm) await this.stopVm(vm);
  }

  /** Stops the VM, its sockets and its watch, after a last look at the held files. */
  private async stopVm(vm: SandboxVm) {
    vm.stopping ??= this.tearDown(vm);
    await vm.stopping;
  }

  /**
   * The sandbox was turned off, or its room moved to another workspace: once its VMs stopped, whose last look at the
   * held files is still its own, it hears of no new held changes where it worked, and still answers those it was told
   * of; unless it started working again meanwhile.
   */
  async ownerLeft(owner: SandboxOwner) {
    await Promise.all(this.vmsOf(owner).map((vm) => this.stopVm(vm)));
    if (this.vmsOf(owner).length > 0) return;
    this.allHelds().forEach((held) => held.left(owner));
    [...this.stoppedHeld].filter((held) => held.owners().length === 0).forEach((held) => this.stoppedHeld.delete(held));
    this.heldChanged(owner);
  }

  /** A deleted room's or workspace's VMs stop, its sandbox folder goes (unless a VM lingered), and what its VMs held goes unanswered where no other sandbox works among it: the files are as they were. */
  async ownerGone(owner: SandboxOwner) {
    await Promise.all(this.vmsOf(owner).map((vm) => this.stopVm(vm)));
    this.allHelds().forEach((held) => held.worksThereNoLonger(owner));
    [...this.stoppedHeld].filter((held) => held.owners().length === 0).forEach((held) => this.stoppedHeld.delete(held));
    this.folderStarts.delete(ownerKey(owner));
    this.setups.delete(ownerKey(owner));
    this.setupImageKept.delete(ownerKey(owner));
    if ([...this.lingering].some((vm) => sameOwner(vm.owner, owner))) await removeKeptCaches(keptCachesFolder(this.host.dataDir, owner));
    else await rm(sandboxFolder(this.host.dataDir, owner), { recursive: true, force: true }).catch(() => {});
    this.launcher.removeSetupImages(owner, null).catch(() => {});
    this.host.heldChanged(owner, [], false);
  }

  /** The room the sandbox's kept download caches take on this computer, in bytes. */
  keptCachesSize(owner: SandboxOwner) {
    return keptCachesSize(keptCachesFolder(this.host.dataDir, owner));
  }

  /** Deletes the sandbox's kept download caches, and tells the room they take after: a VM that runs goes on with them empty. */
  async clearKeptCaches(owner: SandboxOwner) {
    await emptyKeptCaches(keptCachesFolder(this.host.dataDir, owner));
    return this.keptCachesSize(owner);
  }

  async stopAll() {
    await Promise.all([...this.vms.values()].map((vm) => this.stopVm(vm)));
  }

  /**
   * Held files whose last VM stopped wait for the owner's answer still: each folder's until a VM holds that folder's
   * files again, or for good where none does.
   */
  private readonly stoppedHeld = new Set<HeldFiles>();

  private keepWaiting(helds: HeldFiles[]) {
    helds.forEach((held) => this.stoppedHeld.add(held));
    [...this.stoppedHeld].filter((held) => !held.holdsAny()).forEach((held) => this.stoppedHeld.delete(held));
  }

  /** The changes stopped VMs held in the folder these held files are of, whoever's they were, go on waiting in them. */
  private takeOverStoppedHeld(held: HeldFiles) {
    const ofSameFolder = [...this.stoppedHeld].filter((previous) => previous.workspace === held.workspace);
    ofSameFolder.forEach((previous) => {
      held.takeOver(previous);
      this.stoppedHeld.delete(previous);
    });
  }

  /** The VM writes among these held files from now on, and what they hold is its room's or workspace's to answer too. */
  private worksAmong(held: HeldFiles, vm: SandboxVm, asAddedFolder = false) {
    vm.helds.push(held);
    this.vmsAmong.get(held)?.add(vm);
    held.worksThere(vm.owner, asAddedFolder);
    if (held.holdsAny()) this.heldChanged(vm.owner);
  }

  private async tearDown(vm: SandboxVm) {
    clearTimeout(vm.stopTimer);
    const halted = await this.haltOrSay(vm);
    await vm.startOver;
    await Promise.all(vm.sockets.map((socket) => socket.stop().catch(() => {})));
    const own = [manifestFolder(this.host.dataDir, vm), ...(vm.socketsFolder ? [vm.socketsFolder] : [])];
    await Promise.all(own.map((folder) => rm(folder, { recursive: true, force: true }).catch(() => {})));
    await this.leaveHeldFiles(vm);
    if (halted) this.knownToHaveStopped(vm);
    else this.lingering.add(vm);
    if (this.vms.get(vm.key) === vm) this.vms.delete(vm.key);
    if (!isBrought(vm)) this.host.agentsVmChanged(vm.owner);
  }

  /** VMs that did not stop when they were to, and may run still. */
  private readonly lingering = new Set<SandboxVm>();

  private knownToHaveStopped(vm: SandboxVm) {
    this.lingering.delete(vm);
    vm.helds.forEach((held) => this.vmsAmong.get(held)?.delete(vm));
  }

  /**
   * Where the VMs of other Miradors on this computer write now, without links; throws where one writes on the way to the
   * workspace, in it, or around or in what this VM is to mount, as that host plans nothing with this one and its agents
   * could swap a folder for a link.
   */
  private async keepClearOfOtherMiradors(way: WayTo, mounted: string[]): Promise<string[]> {
    const written = await Promise.all((await this.launcher.writtenByOtherMiradors(this.hostLabel)).map(realOrAsIs));
    const folder = written.find((each) => isOnTheWay(each, way) || mounted.some((mount) => overlap(each, mount)));
    if (folder) throw new SandboxNotReady({ kind: "blocked", blocker: { kind: "workspace-overlaps-other-mirador", folder } });
    return written;
  }

  /** Nothing is planned while a VM that writes on the way to the workspace stops, until it has. */
  private async untilNoneStopsOnTheWay(way: WayTo, vm: SandboxVm) {
    const stopping = () => this.othersOnTheWay(way, vm).flatMap((other) => other.stopping ?? []);
    while (stopping().length > 0) await Promise.all(stopping());
  }

  private othersOnTheWay(way: WayTo, vm: SandboxVm) {
    return [...this.vms.values()].filter((other) => other !== vm && writesOnTheWay(way)(other));
  }

  /** Nothing starts where a VM that wrote on the way to its workspace may run on: each is stopped again first. */
  private async untilNoneLingersOnTheWay(way: WayTo) {
    const lingering = () => [...this.lingering].filter(writesOnTheWay(way));
    await Promise.all(lingering().map((vm) => this.launcher.stop(vm.name).then(() => this.knownToHaveStopped(vm), () => {})));
    if (lingering().length > 0) throw new SandboxNotReady({ kind: "could-not-start", cause: "another VM that worked there did not stop" });
  }

  /** The held files no other VM works among stop, and what they hold goes on waiting; the rest are looked at once more. */
  private async leaveHeldFiles(vm: SandboxVm) {
    vm.left = true;
    const stopped = vm.helds.filter((held) => this.workingAmong(held).length === 0);
    const goingOn = vm.helds.filter((held) => !stopped.includes(held));
    stopped.forEach((held) => this.planWatches.get(held)?.stop());
    stopped.forEach((held) => this.planWatches.delete(held));
    await Promise.all([...stopped.map((held) => held.stop().catch(() => {})), ...goingOn.map((held) => held.check().catch(() => false))]);
    this.keepWaiting(stopped);
  }

  /** The VMs that write among each folder's held files, or did and are not known to have stopped. */
  private readonly vmsAmong = new WeakMap<HeldFiles, Set<SandboxVm>>();

  private workingAmong(held: HeldFiles) {
    return [...(this.vmsAmong.get(held) ?? [])].filter(({ left }) => !left);
  }

  /** The VM stops, and nothing is put back inside it from then on; the rest of its teardown may follow. */
  private halt(vm: SandboxVm) {
    vm.running = false;
    vm.halted ??= vm.launching ? vm.launching.catch(() => {}).then(() => this.launcher.stop(vm.name)) : Promise.resolve();
    return vm.halted;
  }

  private assertNotStopped(vm: SandboxVm) {
    if (vm.halted) throw new SandboxNotReady({ kind: "could-not-start", cause: "it was stopped while it started" });
  }

  private haltOrSay(vm: SandboxVm) {
    return this.halt(vm).then(
      () => true,
      (error: unknown) => {
        console.error(`stopping the VM of ${vm.key} failed:`, error);
        return false;
      },
    );
  }

  /** What a folder's held files ask of the VMs that work in it, given as they come and go: a put-back is done in one of them, and all of them stop where it does not hold. */
  private heldSandbox(owners: () => SandboxOwner[], vms: Set<SandboxVm>): HeldSandbox {
    return {
      atWork: () => {
        const working = [...new Map([...vms].map(({ owner }) => [ownerKey(owner), owner])).values()].map((owner) => this.host.atWork(owner));
        const agents = [...working.flatMap((atWork) => atWork.agents), ...[...vms].flatMap(({ broughtAgent }) => broughtAgent ?? [])];
        return { agents: [...new Set(agents)], conversationIds: working.flatMap(({ conversationIds }) => conversationIds) };
      },
      broughtAtWork: () => [...vms].some((vm) => isBrought(vm) && vm.running && !vm.left && !vm.halted),
      changed: () => owners().forEach((owner) => this.heldChanged(owner)),
      inVm: () => {
        const vm = [...vms].find((candidate) => candidate.running && !isBrought(candidate)) ?? [...vms].find(({ running }) => running);
        return vm ? (request) => this.putBackInVm(vm, request) : null;
      },
      halt: async () => {
        const working = [...vms].filter(({ left }) => !left);
        await Promise.all(working.map((vm) => this.haltOrSay(vm)));
        working.forEach((vm) => void this.stopVm(vm));
      },
      haltBrought: async () => {
        const working = [...vms].filter((vm) => !vm.left && isBrought(vm));
        await Promise.all(working.map((vm) => this.haltOrSay(vm)));
        working.forEach((vm) => void this.stopVm(vm));
      },
      untilStopped: () => {
        const current = [...vms];
        if (current.some(({ halted }) => halted === undefined)) return Promise.resolve(false);
        return Promise.all(current.map(({ halted }) => halted)).then(
          () => true,
          () => false,
        );
      },
    };
  }

  /** Puts held places back inside the VM as the agent user, so a link on the way leads only to what the VM sees. */
  private async putBackInVm(vm: SandboxVm, request: PlacesRequest): Promise<PlacesPutBack> {
    const ran = await this.launcher.runAsAgent(vm.name, AGENT_USER, [BUN_IN_VM, `${SCRIPTS_IN_VM}/held-places.ts`], JSON.stringify(request), PUT_BACK_WITHIN_MS);
    if (ran.exitCode !== 0) throw new Error(`putting held files back in the VM failed: exit ${ran.exitCode}`);
    return putBackIn(ran.stdout);
  }

  /** What a launch of this agent waits for before it can start in the owner's VM, as things stand: nothing where the VM runs and its tools are there. */
  private firstStepOf(owner: SandboxOwner, agent: AgentTools): SandboxStartStep | null {
    if (!this.readyFor(owner, agent)) return "preparing-sandbox";
    return this.agentsVm(owner)?.running ? null : "starting-sandbox";
  }

  /**
   * Sets up what the agent needs, then tells the launch what it waits for next: the VM starting, as another launch of
   * the owner's may start it while this one waits its turn to.
   */
  private async preparedTellingWhatsNext(owner: SandboxOwner, agent: AgentTools, tell: (step: SandboxStartStep) => void) {
    await this.preparedFor(owner, agent);
    const next = this.firstStepOf(owner, agent);
    if (next) tell(next);
  }

  /**
   * The VM of the sandbox's own agents, running, whatever kinds of agent are at work in it: the one there is, or a new
   * one where there is none, where the workspace it works in changed, or where it runs on another base image, started
   * with other added folders, or with or without its kept download caches otherwise than chosen now, and no agent of it is at work.
   */
  private async startedAgentsVm(owner: SandboxOwner, agent: AgentTools | null, told: (step: SandboxStartStep) => void): Promise<SandboxVm> {
    const base = await this.preparedFor(owner, agent);
    const folders = this.host.foldersOf(owner);
    const keepsCaches = this.host.keepsCachesOf(owner);
    const existing = this.agentsVm(owner);
    const outdatedWhileIdle = (vm: SandboxVm) => vm.agents === 0 && (vm.base.image !== base.image || !sameFolders(vm.folders, folders) || vm.keepsCaches !== keepsCaches);
    const outdated = existing && !existing.stopping && (existing.workspace !== this.host.workspaceOf(owner) || outdatedWhileIdle(existing));
    const reused = existing && !existing.stopping && !outdated;
    if (!reused || !existing.running) told("starting-sandbox");
    if (outdated) await this.stop(owner);
    if (existing && !existing.stopping) {
      await existing.started;
      return existing;
    }
    return this.startedNew({ key: agentsVmKey(owner), owner, broughtAgent: null, base, folders, keepsCaches });
  }

  /** The VM of an agent someone brought, running: the one there is, where it works in the workspace as it now is, or a new one. */
  private async startedBroughtVm({ owner, agentId }: BroughtAgentInSandbox): Promise<SandboxVm> {
    const key = broughtVmKey(owner, agentId);
    const existing = this.vms.get(key);
    if (existing && !existing.stopping && existing.workspace === this.host.workspaceOf(owner)) {
      await existing.started;
      return existing;
    }
    if (existing) await this.stopVm(existing);
    return this.startedNew({ key, owner, broughtAgent: agentId, base: await this.preparedFor(owner, null), folders: [], keepsCaches: false });
  }

  private async startedNew(given: Pick<SandboxVm, "key" | "owner" | "broughtAgent" | "base" | "folders" | "keepsCaches">): Promise<SandboxVm> {
    await this.untilNoneStops(given.owner);
    await this.removedLeftovers();
    const vm: SandboxVm = {
      ...given,
      name: `mirador-${this.hostLabel}-${shortHash(given.key, 8)}`,
      workspace: this.host.workspaceOf(given.owner),
      writableRoots: [],
      helds: [],
      started: Promise.resolve(),
      startOver: Promise.resolve(),
      running: false,
      left: false,
      agents: 0,
      sockets: [],
      routes: new Map(),
    };
    this.vms.set(vm.key, vm);
    const start = this.lastStart.then(() => this.start(vm));
    vm.startOver = start.catch(() => {});
    vm.started = start.catch(async (error: unknown) => {
      await this.stopVm(vm);
      throw error instanceof HostProblemError ? error : new SandboxNotReady({ kind: "could-not-start", cause: messageOf(error) });
    });
    this.lastStart = vm.started.catch(() => {});
    await vm.started;
    return vm;
  }

  /** A VM that stops hands over what it held only once it has, so none starts in its folders before. */
  private async untilNoneStops(owner: SandboxOwner) {
    const stopping = () => this.vmsOf(owner).flatMap((vm) => vm.stopping ?? []);
    while (stopping().length > 0) await Promise.all(stopping());
  }

  private async start(vm: SandboxVm) {
    this.assertNotStopped(vm);
    const way = vm.workspace === null ? null : await wayTo(vm.workspace);
    const workspace = vm.workspace && (await realpath(vm.workspace).catch(() => null));
    if (!way || !workspace) throw new HostProblemError({ code: "workspace-gone" });
    const refused = (await this.workspaceRefusal(workspace)) ?? (await this.besideOthersRefusal(vm.workspace!, vm.owner));
    if (refused) throw new SandboxNotReady({ kind: "blocked", blocker: refused });
    const otherMiradorsWrite = await this.keepClearOfOtherMiradors(way, []);
    const guardedWorkspace = await this.guardedIn(workspace, way, vm);
    const folders = vm.broughtAgent === null ? await this.addedFoldersIn(vm, otherMiradorsWrite) : null;
    // Unix socket paths hold about a hundred bytes on macOS, so each VM's sockets live in a short private folder.
    vm.socketsFolder = await mkdtemp(join(this.socketsParent, SOCKETS_FOLDER_PREFIX));
    const mounted = [guardedWorkspace, ...(folders?.guarded ?? [])];
    const guardedFolders = await guardedTogether(mounted, await this.namedInSandbox(vm.owner, mounted));
    const wayOut = await this.wayOut(vm, vm.socketsFolder);
    const seen = vm.broughtAgent === null ? await this.agentsOwn(vm, vm.socketsFolder) : NOTHING_OF_THE_AGENTS;
    const guarded = await guardMounts([...guardedFolders, ...seen.guarded], manifestFolder(this.host.dataDir, vm));
    const relays = [...seen.relays, wayOut];
    this.assertNotStopped(vm);
    await this.keepClearOfOtherMiradors(way, [...vm.writableRoots, ...(folders?.readOnly ?? []).map(({ source }) => source)]);
    vm.launching = this.launcher.start({
      name: vm.name,
      labels: { [HOST_LABEL]: this.hostLabel, [OWNER_LABEL]: ownerKey(vm.owner) },
      image: vm.base.image,
      memory: VM_MEMORY,
      mounts: [
        ...guarded,
        ...(folders?.readOnly ?? []),
        ...seen.mounts,
        { source: this.tools.root, target: TOOLS_IN_VM, readOnly: true },
        { source: IN_VM_SCRIPTS, target: SCRIPTS_IN_VM, readOnly: true },
      ],
      relays,
    });
    await vm.launching;
    this.assertNotStopped(vm);
    if (vm.keepsCaches) await this.linkKeptCachesIn(vm);
    vm.running = true;
    if (!folders) return;
    this.folderStarts.set(ownerKey(vm.owner), { ...folders.started, startedWith: vm.folders.map(({ path, writable }) => ({ path, writable })) });
    this.host.agentsVmChanged(vm.owner);
  }

  /**
   * What git names by whole path in the sandbox's folders: those the VM mounts, as planned, and each other folder the
   * owner added read and write, left out of it or for another VM of the sandbox, planned now; one that can't be planned
   * is a repository no sandbox knows, as any other of this computer.
   */
  private async namedInSandbox(owner: SandboxOwner, mounted: PlannedFolder[]): Promise<NamedIn[]> {
    const known = new Set(mounted.map(({ folder }) => folder));
    const notMounted = this.host.foldersOf(owner).filter(({ writable, path }) => writable && !known.has(path));
    const planned = await Promise.all(
      notMounted.map(async ({ path }) => {
        const plan = await guardPlanOf(path, this.host.places).catch(() => null);
        return plan && "named" in plan ? [{ folder: path, named: plan.named }] : [];
      }),
    );
    return [...mounted.map(({ folder, named }) => ({ folder, named })), ...planned.flat()];
  }

  /** The agent user's home in the VM keeps its package managers' downloads in the folder kept for them, from before any agent runs. */
  private async linkKeptCachesIn(vm: SandboxVm) {
    const link = [BUN_IN_VM, `${SCRIPTS_IN_VM}/link-kept-caches.ts`, HOME_IN_VM, keptCachesFolder(this.host.dataDir, vm.owner)];
    const linked = await this.launcher.runAsAgent(vm.name, AGENT_USER, link, "", LINK_CACHES_WITHIN_MS);
    if (linked.exitCode !== 0) throw new Error("its kept download caches could not be linked into it");
  }

  /** The folder of the sandbox's kept download caches, where the VM starts with them; one that starts without leaves none behind. */
  private async keptCachesOf(vm: SandboxVm): Promise<string[]> {
    const folder = keptCachesFolder(this.host.dataDir, vm.owner);
    if (!vm.keepsCaches) {
      await removeKeptCaches(folder);
      return [];
    }
    await madeKeptCaches(folder);
    return [folder];
  }

  /**
   * What the sandbox's own agents have in their VM: their kinds' folders and their kept download caches, which they
   * write, through the guard where the runtime shows this computer's files as another's than theirs; the packages they
   * run; and the canvas and model sockets.
   */
  private async agentsOwn(vm: SandboxVm, socketsFolder: string): Promise<SeenInVm> {
    const configFolders = sandboxConfigFolders(this.host.dataDir, vm.owner);
    await Promise.all(configFolders.map((folder) => mkdir(folder, { recursive: true, mode: 0o700 })));
    const written = [...configFolders, ...(await this.keptCachesOf(vm))];
    const [canvas, model] = [join(socketsFolder, "canvas.sock"), join(socketsFolder, "model.sock")];
    vm.sockets.push(await startCanvasSocket(canvas, CANVAS_RELAY_PORT, this.host.canvasOf(vm.owner)));
    vm.sockets.push(await startModelProxy(model, MODEL_RELAY_PORT, (routeKey) => routeByKey(vm.routes, routeKey), () => this.host.reachOf(vm.owner).network));
    const writtenThroughGuard = this.launcher.filesOwner !== AGENT_USER;
    return {
      mounts: [
        ...(writtenThroughGuard ? [] : written.map((folder) => atItsOwnPath(folder, false))),
        atItsOwnPath(agentPackages(), true),
        { source: OPENCODE_CANVAS_PLUGIN_SOURCE, target: OPENCODE_CANVAS_PLUGIN_IN_VM, readOnly: true },
      ],
      guarded: writtenThroughGuard ? written.map(unprotected) : [],
      relays: [
        { port: CANVAS_RELAY_PORT, socket: canvas },
        { port: MODEL_RELAY_PORT, socket: model },
      ],
    };
  }

  /** Each VM's only way out besides its canvases and models, which lets through what the owner has the sandbox reach at the moment. */
  private async wayOut(vm: SandboxVm, socketsFolder: string): Promise<Relay> {
    const socket = join(socketsFolder, "network.sock");
    vm.network = await startNetworkProxy(socket, () => this.host.reachOf(vm.owner), this.host.networkWatchOf(vm.owner, vm.broughtAgent));
    vm.sockets.push(vm.network);
    return { port: NETWORK_RELAY_PORT, socket };
  }

  /**
   * The workspace as the VM's guard is to guard it, planned while no VM writes on the way to it that could swap a folder
   * for a link to elsewhere, and just as the guards of the VMs that work there do.
   */
  private async guardedIn(workspace: string, way: WayTo, vm: SandboxVm): Promise<PlannedFolder> {
    vm.writableRoots.push(workspace);
    await this.untilNoneStopsOnTheWay(way, vm);
    await this.keepOthersOffTheWay(workspace, way, vm);
    const shared = await this.planShared(workspace, vm);
    await this.untilNoneLingersOnTheWay(way);
    if ((await realpath(vm.workspace!).catch(() => null)) !== workspace) throw new HeldFilesRefused("the workspace was moved or replaced");
    const plan = shared ?? (await this.newPlan(workspace, vm));
    if (this.tooManyHeldFor(vm.owner, isBrought(vm))) throw new SandboxNotReady({ kind: "too-many-held-changes", most: HELD_CHANGES_MOST });
    return plan.guarded;
  }

  /**
   * A VM that writes on the way to the workspace and works elsewhere keeps this one from starting, except a brought
   * agent's VM stops for an own agents' VM that needs the folder.
   */
  private async keepOthersOffTheWay(workspace: string, way: WayTo, vm: SandboxVm) {
    const others = this.othersOnTheWay(way, vm).filter((other) => !worksInWorkspace(workspace)(other));
    if (isBrought(vm) && others.length > 0) throw new SandboxNotReady({ kind: "blocked", blocker: overlappedBy(others[0]!, way) });
    const staying = others.find((other) => !isBrought(other));
    if (staying) throw new SandboxNotReady({ kind: "blocked", blocker: overlappedBy(staying, way) });
    await Promise.all(others.map((other) => this.stopVm(other)));
  }

  /**
   * The plan of the other VMs in the workspace, where there are any, whose held files the VM then works among; null where
   * there are none. Where the folder itself was replaced meanwhile, as by the owner, a brought agent's VM does not start,
   * nor one beside another room's or workspace's agents at work; else the others stop, for it all to be planned anew.
   */
  private async planShared(workspace: string, vm: SandboxVm): Promise<WorkspacePlan | null> {
    const others = () => [...this.vms.values()].filter((other) => other !== vm && worksInWorkspace(workspace)(other));
    const stopping = () => others().flatMap((other) => other.stopping ?? []);
    while (stopping().length > 0) await Promise.all(stopping());
    const held = others().flatMap(({ helds }) => helds).find((each) => each.workspace === workspace);
    const plan = held && this.plans.get(held);
    if (!held || !plan) return null;
    if (plan.entry !== null && (await entryOf(workspace)) === plan.entry) {
      this.worksAmong(held, vm);
      return plan;
    }
    if (isBrought(vm) || others().some((other) => this.isAnothersAtWork(other, vm))) throw new HeldFilesRefused("the workspace was moved or replaced");
    await Promise.all(others().map((other) => this.stopVm(other)));
    return this.planShared(workspace, vm);
  }

  private isAnothersAtWork(other: SandboxVm, vm: SandboxVm) {
    if (sameOwner(other.owner, vm.owner)) return false;
    const { agents, conversationIds } = this.host.atWork(other.owner);
    return agents.length + conversationIds.length > 0;
  }

  /** The plan each held workspace's VMs share. */
  private readonly plans = new WeakMap<HeldFiles, WorkspacePlan>();

  /** The watch of each held folder's plan, while a VM works there. */
  private readonly planWatches = new Map<HeldFiles, PlanWatch>();

  private watchPlan(held: HeldFiles, plan: GuardPlan) {
    this.planWatches.set(held, new PlanWatch(plan, () => guardPlanOf(held.workspace, this.host.places), () => this.stopOutgrown(held), this.planLookedAtMs));
  }

  /** Git reads or runs more of the folder than the guards of the VMs that work there keep as it is: they stop at once, and the next one is planned anew. */
  private async stopOutgrown(held: HeldFiles) {
    this.plans.delete(held);
    const working = this.workingAmong(held);
    working.forEach((vm) => (vm.stoppedAs = { kind: "sandbox-outgrown" }));
    await Promise.all(working.map((vm) => this.stopVm(vm)));
  }

  private async newPlan(workspace: string, vm: SandboxVm): Promise<WorkspacePlan> {
    const held = await this.newHeldFiles(workspace, vm);
    const planned = await guardPlanOf(workspace, this.host.places, await held.start());
    if ("refused" in planned) {
      await held.stop().catch(() => {});
      throw new SandboxNotReady({ kind: "blocked", blocker: planned.refused });
    }
    const plan = { guarded: { folder: workspace, parts: planned.parts, named: planned.named }, entry: await entryOf(workspace) };
    this.plans.set(held, plan);
    this.takeOverStoppedHeld(held);
    this.worksAmong(held, vm);
    this.watchPlan(held, planned);
    return plan;
  }

  private async newHeldFiles(folder: string, vm: SandboxVm) {
    const vms = new Set([vm]);
    const held: HeldFiles = new HeldFiles(folder, this.heldSandbox(() => held.owners(), vms), this.heldStorageDir);
    this.vmsAmong.set(held, vms);
    return held;
  }

  /**
   * The sandbox's added folders as its VM shows them, each looked at as it stands now: a read-only one mounted at its own
   * path, and one read and write guarded as the workspace is, with held files of its own. One that fails is left out.
   */
  private async addedFoldersIn(vm: SandboxVm, otherMiradorsWrite: string[]): Promise<{ readOnly: Mount[]; guarded: PlannedFolder[]; started: FoldersMounted }> {
    const checked = await foldersMounted(vm.folders, await this.surroundingsBesideRunning(vm, otherMiradorsWrite));
    const guarded: PlannedFolder[] = [];
    for (const { path } of checked.mounted.filter(({ writable }) => writable)) {
      const planned = await this.writableFolderIn(vm, path);
      if ("leftOut" in planned) checked.leftOut.set(path, planned.leftOut);
      else guarded.push(planned);
    }
    const mounted = checked.mounted.filter(({ path }) => !checked.leftOut.has(path));
    const readOnly = mounted.filter(({ writable }) => !writable).map(({ path }) => atItsOwnPath(path, true));
    return { readOnly, guarded, started: { mounted, leftOut: checked.leftOut } };
  }

  /**
   * As the owner set the other sandboxes, and where their VMs write now, as one whose room moved to another workspace may
   * still, or one of another Mirador on this computer.
   */
  private async surroundingsBesideRunning(vm: SandboxVm, otherMiradorsWrite: string[]): Promise<FolderSurroundings> {
    const surroundings = await this.folderSurroundings(vm.owner);
    const writtenHere = [...this.vms.values(), ...this.lingering].filter((other) => other !== vm).flatMap(({ writableRoots }) => writableRoots);
    const writtenNow = [...writtenHere, ...otherMiradorsWrite];
    return { ...surroundings, otherSandboxes: { ...surroundings.otherSandboxes, workspaces: [...surroundings.otherSandboxes.workspaces, ...writtenNow] } };
  }

  /** A folder read and write, guarded as the workspace is, its held files watched from now on; or why it is left out. */
  private async writableFolderIn(vm: SandboxVm, folder: string): Promise<PlannedFolder | { leftOut: LeftOutFolder }> {
    const held = await this.newHeldFiles(folder, vm);
    const heldThere = await held.start().catch(leftOutFor);
    if (!Array.isArray(heldThere)) return heldThere;
    const planned = await guardPlanOf(folder, this.host.places, heldThere).catch(leftOutFor);
    if (!("parts" in planned)) {
      await held.stop().catch(() => {});
      return "refused" in planned ? leftOutAs(repositoryRefusal(planned.refused)) : planned;
    }
    vm.writableRoots.push(folder);
    this.takeOverStoppedHeld(held);
    this.worksAmong(held, vm, true);
    this.watchPlan(held, planned);
    return { folder, parts: planned.parts, named: planned.named };
  }

  /** Whether every piece of setup a VM of the owner's agent needs is ready, as far as this host knows. */
  private readyFor(owner: SandboxOwner, agent: AgentTools | null) {
    const { name, setup, build, checkedOwn } = this.imagePlanOf(owner);
    const baseKeys = name === null ? [DEFAULT_BASE] : [ownBaseKey(name)];
    const setupKeys = setup === null ? [] : [build ? setupBuildStep(build).key : SETUP_NOT_BUILT];
    const checkKeys = checkedOwn ? [checkKey(checkedOwn)] : [];
    return [RUNTIME, ...baseKeys, ...setupKeys, ...checkKeys, ...toolsOf(agent).map(toolKey)].every((key) => this.ready.has(key));
  }

  /**
   * The image the owner's VMs run on, as far as this host knows it: the owner's base image, as they named it, here or not
   * yet; what their setup makes of it, which is built once the base image is here; and the image the agents' needs are
   * checked on, where it is the owner's base or the one their setup made.
   */
  private imagePlanOf(owner: SandboxOwner) {
    const name = this.host.baseImageOf(owner);
    const setup = this.host.imageSetupOf(owner);
    const own = name === null ? undefined : (this.ready.get(ownBaseKey(name)) as OwnBase | undefined);
    const from = name === null ? (this.ready.get(DEFAULT_BASE) as BaseImage | undefined) : own;
    const build = setup && from ? buildOn(owner, name, from, setup) : null;
    const setUp = build ? (this.ready.get(setupBuildStep(build).key) as OwnBase | undefined) : undefined;
    const checked: CheckedImage | null = setup ? SETUP_IMAGE : name === null ? null : { kind: "base", name };
    return { name, setup, own, build, checked, checkedOwn: setup ? setUp : own };
  }

  /**
   * The runtime runs; the base image is here, Mirador's or the owner's; each tool a VM of this agent needs is too, the
   * agent kind's own at its version; and the owner's image has what the agents need: each set up once, on first use,
   * one at a time, its progress told to the sandboxes it is for as it goes. The base image, to run on.
   */
  private async preparedFor(owner: SandboxOwner, agent: AgentTools | null): Promise<BaseImage> {
    const preparing = this.startPreparing(owner, agent);
    try {
      await this.piece(serviceStep(this.runtimeKind()), () => this.launcher.prepare(this.toEveryOnePreparing));
      const name = this.host.baseImageOf(owner);
      const setup = this.host.imageSetupOf(owner);
      const own = name === null ? null : await this.ownBaseHere(owner, name);
      const defaultBase = own ? null : await this.piece(BASE_BUILD_STEP, () => this.launcher.defaultBase(this.toEveryOnePreparing));
      for (const tool of TOOLS_OF_EVERY_VM) await this.piece(toolStep(tool), () => this.installed(tool));
      const setUp = setup ? await this.setUpImage(owner, buildOn(owner, name, own ?? defaultBase!, setup)) : null;
      const checkedImage: [CheckedImage, OwnBase] | null = setUp ? [SETUP_IMAGE, setUp] : own ? [{ kind: "base", name: name! }, own] : null;
      const base = checkedImage ? await this.checked(owner, ...checkedImage) : defaultBase!;
      if (agent) await this.piece(toolStep(toolOfAgent(agent)), () => this.installed(toolOfAgent(agent)));
      if (checkedImage && agent) await this.runsAgent(owner, ...checkedImage, agent);
      this.removeOtherSetupImages(owner, setUp?.image ?? null);
      if (preparing.launches === 1 && this.setupOf(owner).stage !== "ready") this.tell(owner, { stage: "ready" });
      return base;
    } catch (error) {
      const unusableBase = error instanceof BaseUnusable ? error.unusable : null;
      const unusableSetup = error instanceof SetupUnusable ? error.problem : null;
      const problem = messageOf(error);
      this.tell(owner, unusableBase ? { stage: "failed", unusableBase } : unusableSetup ? { stage: "failed", unusableSetup } : { stage: "failed", problem });
      throw new SandboxNotReady(
        unusableBase ? { kind: "base-image-unusable", ...unusableBase } : unusableSetup ? { kind: "setup-image-unusable", problem: unusableSetup } : { kind: "setup-failed", cause: problem },
      );
    } finally {
      this.stopPreparing(owner, agent);
    }
  }

  /**
   * Each step a VM of the owner's agents takes, as preparedFor takes them: the service, its base image, the tools of every
   * VM, the owner's image checked, then each agent's own program, checked on the owner's image where it runs by itself. A
   * check's step is known by the content of the owner's image, so it has no key before the image is pulled.
   */
  private stepsOf(owner: SandboxOwner, agents: (AgentTools | null)[]): PlannedStep[] {
    const { name, setup, build, checked, checkedOwn } = this.imagePlanOf(owner);
    const ofAgents = [...new Map(agents.flatMap((agent) => (agent ? [[toolKey(toolOfAgent(agent)), agent] as const] : []))).values()];
    const checkedOnImage = (agent: AgentTools): PlannedStep[] =>
      checked === null || nativeProgramInVm(agent) === null ? [] : [checkedOwn ? agentCheckStep(checkedOwn, checked, toolOfAgent(agent)) : { key: null, piece: agentCheckPiece(checked, toolOfAgent(agent)) }];
    return [
      serviceStep(this.runtimeKind()),
      ...(name === null ? [BASE_BUILD_STEP] : [{ key: ownBaseKey(name), piece: { kind: "base-pull", image: name } } satisfies PlannedStep]),
      ...TOOLS_OF_EVERY_VM.map(toolStep),
      ...(setup === null ? [] : [build ? setupBuildStep(build) : ({ key: null, piece: { kind: "setup-build" } } satisfies PlannedStep)]),
      ...(checked === null ? [] : [checkedOwn ? checkStep(checkedOwn, checked) : { key: null, piece: checkPiece(checked) }]),
      ...ofAgents.flatMap((agent) => [toolStep(toolOfAgent(agent)), ...checkedOnImage(agent)]),
    ];
  }

  private runtimeKind(): SandboxKind {
    const availability = this.launcher.availability();
    return availability.available ? availability.kind : "apple-container";
  }

  /**
   * What the owner's setup tells, with every step it takes and where each stands while it is set up or failed: those
   * made done, the one being made now, and the first not made failed where it failed. Where none of its steps is being
   * made, another sandbox's is, which this one waits behind.
   */
  private withSteps(owner: SandboxOwner, setup: SandboxSetup): SandboxSetup {
    const preparing = this.preparing.get(ownerKey(owner));
    if (!preparing || setup.stage === "ready" || setup.stage === "not-started") return setup;
    const planned = this.stepsOf(owner, preparing.agents);
    const isDone = ({ key }: PlannedStep) => key !== null && this.ready.has(key) && !foundUnusable(this.ready.get(key));
    const failed = setup.stage === "failed" ? planned.find((step) => !isDone(step)) : undefined;
    const now = setup.stage === "failed" ? undefined : planned.find((step) => this.isUnderWay(step, preparing));
    const behind = setup.stage === "failed" || now ? null : this.making;
    const stateOf = (step: PlannedStep): SetupStep["state"] => (isDone(step) ? "done" : step === now ? "now" : step === failed ? "failed" : "waiting");
    const stepStartedAt = now ? this.startOf(now) : behind?.startedAt;
    return {
      ...setup,
      steps: planned.map((step) => ({ piece: step.piece, state: stateOf(step) })),
      startedAt: preparing.startedAt,
      ...(stepStartedAt === undefined ? {} : { stepStartedAt }),
      ...(behind ? { waitingBehind: behind.piece } : {}),
    };
  }

  /** Whether this step of the owner's is taken now: its piece being made, or the owner's own image being pulled for it. */
  private isUnderWay({ key, piece }: PlannedStep, preparing: Preparing) {
    if (key === null) return false;
    return piece.kind === "base-pull" ? preparing.pulling > 0 && this.pulls.has(key) : key === this.making?.key;
  }

  private startOf({ key, piece }: PlannedStep) {
    return piece.kind === "base-pull" && key !== null ? this.pulls.get(key)?.startedAt : this.making?.startedAt;
  }

  /**
   * The owner's own base image, pulled once in each run of the host, or the one here: pulled beside the other pieces of
   * setup, not after them, so a long pull holds up no other sandbox, and once for every sandbox that names it.
   */
  private async ownBaseHere(owner: SandboxOwner, name: string): Promise<OwnBase> {
    const key = ownBaseKey(name);
    if (this.ready.has(key)) return this.ready.get(key) as OwnBase;
    const preparing = this.preparing.get(ownerKey(owner));
    if (preparing) preparing.pulling += 1;
    const pull = this.pullOf(key, name);
    pull.join(owner, name);
    try {
      return await pull.done;
    } catch (error) {
      throw error instanceof BaseNotPulled ? new BaseUnusable({ image: name, problem: { kind: "pull-failed", cause: error.message } }) : error;
    } finally {
      pull.leave(owner);
      if (preparing && --preparing.pulling === 0) this.tellOfPieceUnderWay(owner);
    }
  }

  private pullOf(key: string, name: string): BasePull {
    const underWay = this.pulls.get(key);
    if (underWay) return underWay;
    const pulled = async (progress: (setup: SandboxSetup) => void) => {
      try {
        const full = fullImageName(name);
        const wasHere = await this.launcher.hasImage(full).catch(() => true);
        const here = await this.launcher.ownBase(full, progress);
        if (!wasHere) this.pulledImages.add(this.runtimeKind(), full);
        this.ready.set(key, here);
        return here;
      } finally {
        this.pulls.delete(key);
      }
    };
    const pull = new BasePull(pulled, (owner, setup) => this.tell(owner, setup));
    this.pulls.set(key, pull);
    return pull;
  }

  /**
   * The owner's base image to run on, once a check of its content found what the agents need in it: checked once for
   * each content, whatever it found, as that never changes; a check that didn't get to its end is tried again.
   */
  private async checked(owner: SandboxOwner, image: CheckedImage, own: OwnBase): Promise<BaseImage> {
    const verdict = await this.checkOnce(checkStep(own, image), owner, image, baseCheck(own.image, this.tools.root), verdictIn);
    if ("lacks" in verdict) throw unusable(image, { kind: "lacks", needs: verdict.lacks });
    return { image: own.image, path: verdict.path };
  }

  /**
   * The image the owner's setup makes, built once for each base and setup, how far the build got told to the owner alone,
   * as no other sandbox takes that step.
   */
  private async setUpImage(owner: SandboxOwner, build: SetupBuild): Promise<OwnBase> {
    try {
      return await this.piece(setupBuildStep(build), () => this.launcher.setUpImage(build, (setup) => this.tell(owner, setup)));
    } catch (error) {
      throw error instanceof SetupBuildFailed ? new SetupUnusable({ kind: "build-failed", said: error.message }) : error;
    }
  }

  /** The images the owner's setup built before go, but the one its VMs run on now: once in each run of the host, and each time that one changes. */
  private removeOtherSetupImages(owner: SandboxOwner, kept: string | null) {
    if (this.setupImageKept.get(ownerKey(owner)) === kept) return;
    this.setupImageKept.set(ownerKey(owner), kept);
    this.launcher.removeSetupImages(owner, kept).catch(() => {});
  }

  /** Whether the agent kind's own program, at its version, runs on the owner's base image, where it is one of its own: checked once for each content. */
  private async runsAgent(owner: SandboxOwner, image: CheckedImage, own: OwnBase, agent: AgentTools) {
    const program = nativeProgramInVm(agent);
    if (program === null) return;
    const verdict = await this.checkOnce(agentCheckStep(own, image, toolOfAgent(agent)), owner, image, agentCheck(own.image, this.tools.root, program), agentVerdictIn);
    if ("fails" in verdict) throw unusable(image, { kind: "agent-fails", harness: agent.harness, version: agent.version, cause: verdict.fails });
  }

  /** A check of the owner's base image, run once for each content, whatever it found; one that didn't get to its end is tried again. */
  private checkOnce<T>(step: TakenStep, owner: SandboxOwner, image: CheckedImage, check: ThrowawayRun, verdictIn: (output: string) => T | null): Promise<T> {
    return this.piece(step, async () => {
      this.tell(owner, { stage: "checking-image", ...(image.kind === "base" && { image: image.name }) });
      const ran = await this.launcher.runOnce(check, CHECK_TIMEOUT_MS);
      const found = verdictIn(ran.output);
      if (found === null) throw unusable(image, { kind: "could-not-check", cause: lastLineOf(ran.output) || `exit ${ran.exitCode}` });
      return found;
    });
  }

  /** A sandbox that starts being set up while a piece is made hears of it at once: it takes it, or waits behind it. */
  private startPreparing(owner: SandboxOwner, agent: AgentTools | null) {
    const before = this.preparing.get(ownerKey(owner));
    const preparing = before ?? { owner, launches: 0, pulling: 0, agents: [], startedAt: Date.now() };
    preparing.launches += 1;
    preparing.agents.push(agent);
    this.preparing.set(ownerKey(owner), preparing);
    if (!before) this.tellOfPieceUnderWay(owner);
    return preparing;
  }

  private stopPreparing(owner: SandboxOwner, agent: AgentTools | null) {
    const preparing = this.preparing.get(ownerKey(owner));
    if (!preparing) return;
    preparing.agents.splice(preparing.agents.indexOf(agent), 1);
    if (--preparing.launches === 0) this.preparing.delete(ownerKey(owner));
  }

  private tell(owner: SandboxOwner, given: SandboxSetup) {
    const setup = this.withSteps(owner, given);
    if (Bun.deepEquals(this.setups.get(ownerKey(owner))?.setup, setup)) return;
    this.setups.set(ownerKey(owner), { owner, setup });
    this.host.setupChanged(owner, setup);
  }

  /** Whether the preparing sandbox still needs at least one piece that isn't made yet. */
  private needsAnyPiece(owner: SandboxOwner) {
    const agents = this.preparing.get(ownerKey(owner))?.agents ?? [];
    return this.stepsOf(owner, agents).some(({ key }) => key === null || !this.ready.has(key));
  }

  /** What every sandbox needs moves on: each of those being set up now hears of it, but those that wait for their own image's pull or need nothing more. */
  private readonly toEveryOnePreparing = (setup: SandboxSetup) => {
    this.toldEveryOne = setup;
    [...this.preparing.values()]
      .filter(({ owner, pulling }) => pulling === 0 && this.needsAnyPiece(owner))
      .forEach(({ owner }) => this.tellOfPieceMade(owner, setup));
  };

  /** A sandbox hears of the piece being made, where one is and this sandbox still needs a piece: how far it got, as it told every sandbox, or which it is, where it told only its own, as a check does. */
  private tellOfPieceUnderWay(owner: SandboxOwner) {
    if (this.making && this.needsAnyPiece(owner)) this.tellOfPieceMade(owner, this.toldEveryOne ?? setupStarting(this.making.piece));
  }

  /** Each sandbox being set up hears of a piece as it starts being made, however soon it turns out to be there, but those that wait for their own image's pull. */
  private tellEachOfPieceUnderWay() {
    [...this.preparing.values()].filter(({ pulling }) => pulling === 0).forEach(({ owner }) => this.tellOfPieceUnderWay(owner));
  }

  /** How the piece being made moves on, to a sandbox that takes it; one that doesn't hears only that it waits behind it. */
  private tellOfPieceMade(owner: SandboxOwner, setup: SandboxSetup) {
    const agents = this.preparing.get(ownerKey(owner))?.agents ?? [];
    const takesIt = this.making === null || this.stepsOf(owner, agents).some(({ key }) => key === this.making!.key);
    this.tell(owner, takesIt ? setup : { stage: setup.stage });
  }

  /** A piece of setup, made once: its result where it is ready, else made after the pieces asked for before. */
  private async piece<T>({ key, piece }: TakenStep, make: () => Promise<T>): Promise<T> {
    if (this.ready.has(key)) return this.ready.get(key) as T;
    return this.setupStep(async () => {
      if (this.ready.has(key)) return this.ready.get(key) as T;
      this.making = { key, piece, startedAt: Date.now() };
      this.tellEachOfPieceUnderWay();
      try {
        const made = await make();
        this.ready.set(key, made);
        return made;
      } finally {
        this.making = null;
        this.toldEveryOne = null;
      }
    });
  }

  private setupStep<T>(step: () => Promise<T>): Promise<T> {
    const done = this.settingUp.catch(() => {}).then(step);
    this.settingUp = done;
    return done;
  }

  /** The installer's image is here, noted as pulled where it wasn't. */
  private async installerHere(image: string, progress: (pulled: SandboxSetup) => void) {
    const pulled = await this.launcher.installerImage(image, progress);
    if (pulled) this.pulledImages.add(this.runtimeKind(), image);
    return pulled;
  }

  private async installed(tool: SandboxTool) {
    if (await this.tools.has(tool)) return;
    const installing: SandboxSetup = { stage: "installing-tool", tool };
    this.toEveryOnePreparing(installing);
    try {
      await this.tools.install(tool, (fetch) => this.toEveryOnePreparing({ ...installing, ...fetch }));
    } catch (error) {
      throw error instanceof ToolInstallFailed ? new SetupFailed(`installing ${toolNameOf(tool)}: ${error.message}`) : error;
    }
  }
}

/** A pull of an owner's base image under way, how far it got told to each sandbox that waits for it, by the name it gave the image. */
class BasePull {
  private readonly waiting = new Map<string, { owner: SandboxOwner; name: string }>();
  private got: SandboxSetup = { stage: "pulling-image" };
  readonly startedAt = Date.now();
  readonly done: Promise<OwnBase>;

  constructor(
    pulled: (progress: (setup: SandboxSetup) => void) => Promise<OwnBase>,
    private readonly tell: (owner: SandboxOwner, setup: SandboxSetup) => void,
  ) {
    this.done = pulled((got) => this.moved(got));
  }

  join(owner: SandboxOwner, name: string) {
    this.waiting.set(ownerKey(owner), { owner, name });
    this.tell(owner, { ...this.got, image: name });
  }

  leave(owner: SandboxOwner) {
    this.waiting.delete(ownerKey(owner));
  }

  private moved(got: SandboxSetup) {
    if (got.percent === this.got.percent && got.unpacking === this.got.unpacking) return;
    this.got = got;
    this.waiting.forEach(({ owner, name }) => this.tell(owner, { ...got, image: name }));
  }
}

/** A check of the owner's image that ran to its end, kept as it is, which found what the agents need missing there, or their program not running. */
const foundUnusable = (made: unknown) => typeof made === "object" && made !== null && ("lacks" in made || "fails" in made);

/** The owner's base image is no use to its agents: which, and why. */
class BaseUnusable extends Error {
  constructor(readonly unusable: UnusableBase) {
    super(`the base image ${unusable.image} is no use: ${unusable.problem.kind}`);
  }
}

/** The image the owner's setup makes is no use to its agents: why. */
class SetupUnusable extends Error {
  constructor(readonly problem: SetupImageProblem) {
    super(`the image the setup makes is no use: ${problem.kind}`);
  }
}

/** Which image the agents' needs are checked on: the owner's base image, by the name they gave it, or the one their setup made. */
type CheckedImage = { kind: "base"; name: string } | { kind: "setup" };

const SETUP_IMAGE: CheckedImage = { kind: "setup" };

/** What a check found wrong with the image, of the base image or of the one the setup made. */
const unusable = (image: CheckedImage, problem: Extract<SetupImageProblem, { kind: "lacks" | "agent-fails" | "could-not-check" }>) =>
  image.kind === "base" ? new BaseUnusable({ image: image.name, problem }) : new SetupUnusable(problem);

/** The base image the owner's setup builds on: theirs, by the name the runtime pulled, or Mirador's, by its tag, which is its content. */
const buildOn = (owner: SandboxOwner, name: string | null, from: BaseImage | OwnBase, setup: ImageSetup) =>
  setupBuildOf(owner, { image: name === null ? from.image : fullImageName(name), content: "content" in from ? from.content : from.image }, setup);

const RUNTIME = "runtime";
const DEFAULT_BASE = "base:default";
const ownBaseKey = (name: string) => `base:${fullImageName(name)}`;
const checkKey = ({ content }: OwnBase) => `checked:${content}`;
/** No key of a piece made: a setup's build, which has none before the base image is here. */
const SETUP_NOT_BUILT = "setup:not-built";
const TOOL_KEY = "tool:";
const toolKey = (tool: SandboxTool) => `${TOOL_KEY}${tool.kind}${"version" in tool ? `-${tool.version}` : ""}`;
const isToolKey = (key: string) => key.startsWith(TOOL_KEY);
const setupKey = (tag: string) => `setup:${tag}`;
const lastPartOf = (name: string) => name.split("/").at(-1)!;
const NOTHING_USES: KeptUse = { sandboxes: [], profileIds: [], everySandbox: false, toolInstalls: false };

/** What of Mirador's an image is, by its name as the runtime lists it; null for one that isn't Mirador's to remove. */
function keptImageOf(name: string, currentBase: string, pulled: Set<string>): SandboxKept | null {
  if (isMiradorsBase(name)) return { kind: "base-image", name, current: lastPartOf(name) === currentBase };
  if (lastPartOf(name).startsWith(`${SETUP_IMAGE_NAME}:`)) return { kind: "setup-image", name, owner: ownerOfSetupImage(name) };
  return pulled.has(fullImageName(name)) ? { kind: "pulled-image", name } : null;
}

/** A step of a sandbox's setup by the key of the piece it makes, which every sandbox that takes it shares; none yet where that waits for a pull. */
interface PlannedStep {
  key: string | null;
  piece: SetupPiece;
}

type TakenStep = PlannedStep & { key: string };

const serviceStep = (runtime: SandboxKind): TakenStep => ({ key: RUNTIME, piece: { kind: "service", runtime } });
const BASE_BUILD_STEP: TakenStep = { key: DEFAULT_BASE, piece: { kind: "base-build" } };
const toolStep = (tool: SandboxTool): TakenStep => ({ key: toolKey(tool), piece: { kind: "tool", tool } });
const setupBuildStep = ({ tag }: SetupBuild): TakenStep => ({ key: setupKey(tag), piece: { kind: "setup-build" } });
const checkPiece = (image: CheckedImage): SetupPiece => (image.kind === "base" ? { kind: "base-check", image: image.name } : { kind: "setup-check" });
const agentCheckPiece = (image: CheckedImage, tool: SandboxTool): SetupPiece => (image.kind === "base" ? { kind: "agent-check", image: image.name, tool } : { kind: "setup-agent-check", tool });
const checkStep = (own: OwnBase, image: CheckedImage): TakenStep => ({ key: checkKey(own), piece: checkPiece(image) });
const agentCheckStep = (own: OwnBase, image: CheckedImage, tool: SandboxTool): TakenStep => ({ key: `${checkKey(own)}:${toolKey(tool)}`, piece: agentCheckPiece(image, tool) });

const STAGE_OF_PIECE: Record<SetupPiece["kind"], SandboxSetupStage> = {
  service: "starting-service",
  "base-build": "building-image",
  "base-pull": "pulling-image",
  "base-check": "checking-image",
  tool: "installing-tool",
  "agent-check": "checking-image",
  "setup-build": "building-image",
  "setup-check": "checking-image",
  "setup-agent-check": "checking-image",
};

/** What a sandbox hears of a piece as it starts being made, before the piece tells more of itself. */
const setupStarting = (piece: SetupPiece): SandboxSetup => ({
  stage: STAGE_OF_PIECE[piece.kind],
  ...(piece.kind === "tool" && { tool: piece.tool }),
  ...((piece.kind === "base-pull" || piece.kind === "base-check" || piece.kind === "agent-check") && { image: piece.image }),
});

/** A sandbox being set up: how many of its launches wait for it, how many of those for its own image's pull, the agents they are for, and since when. */
interface Preparing {
  owner: SandboxOwner;
  launches: number;
  pulling: number;
  agents: (AgentTools | null)[];
  startedAt: number;
}

/** The tools a VM of this agent runs on: those of every VM, and its kind's at its version. */
const toolsOf = (agent: AgentTools | null): SandboxTool[] => [...TOOLS_OF_EVERY_VM, ...(agent ? [toolOfAgent(agent)] : [])];

/** What a sandboxed agent's start waits for, where it waits: its sandbox set up, or its VM started. */
export type SandboxStartStep = Extract<BusyWith, "preparing-sandbox" | "starting-sandbox">;

/** What the conversations of sandboxed rooms and workspaces need of the sandboxes. */
export type SandboxedAgents = Pick<Sandboxes, "launch" | "confirmedRunning" | "turnStarted" | "turnEnded" | "settleHeldFilesFor" | "stopSandboxesWorkingIn" | "stop" | "mountedFolders" | "runsWithOtherFolders">;

/** Until the host gives its conversations the sandboxes, a sandboxed room's or workspace's agent never starts. */
export const NO_SANDBOXES: SandboxedAgents = {
  launch: () => Promise.reject(new SandboxNotReady({ kind: "unavailable", why: "turned-off" })),
  confirmedRunning: () => false,
  turnStarted: async () => {},
  turnEnded: async () => {},
  settleHeldFilesFor: async () => {},
  stopSandboxesWorkingIn: async () => {},
  stop: async () => {},
  mountedFolders: () => [],
  runsWithOtherFolders: () => false,
};
