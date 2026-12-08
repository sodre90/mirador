import { HostProblemError } from "../../shared/host-problems.ts";
import type { SandboxAvailability, SandboxNotReadyWhy, SandboxOwner, SandboxSetup } from "../../shared/sandbox.ts";
import type { AgentLaunch } from "../acp/harness.ts";
import type { SetupBuild } from "./image-setup.ts";

/** A folder or file of this computer shown in the VM at `target`, read-only or not. */
export interface Mount {
  source: string;
  target: string;
  readOnly: boolean;
}

/** Why a sandboxed agent can't run in its sandbox: the turn fails with it, and never runs on this computer instead. */
export class SandboxNotReady extends HostProblemError {
  constructor(readonly why: SandboxNotReadyWhy) {
    super({ code: "sandbox-not-ready", why });
  }
}

/** The labels Mirador gives its VMs: the host that started one, told apart by its data folder, and the room or workspace it is for. */
export const HOST_LABEL = "mirador.host";
export const OWNER_LABEL = "mirador.owner";

/** Whether a VM whose host label is this was started by another Mirador on this computer, not by this one. */
export const isAnotherMiradors = (label: unknown, hostLabel: string) => typeof label === "string" && label !== hostLabel;

/** A mount's source as the runtime lists it, a folder's with a slash at its end, as a path. */
export const withoutTrailingSlash = (path: string) => path.replace(/(.)\/+$/, "$1");

/** What a VM's first process prints once its agents can reach Mirador's sockets. */
export const VM_READY_LINE = "relays ready";

/** A port of the VM's own 127.0.0.1, and the unix socket of this computer it leads to. */
export interface Relay {
  port: number;
  socket: string;
}

/**
 * A sandbox's VM: its name, labels and image, its memory, what of this computer is mounted in it, and the relays that
 * lead its agents to Mirador's sockets. Each launcher makes its first process of it, the guard's.
 */
export interface VmPlan {
  name: string;
  labels: Record<string, string>;
  image: string;
  memory: string;
  mounts: Mount[];
  relays: Relay[];
}

/**
 * A VM as the runtime runs it: its plan's name, labels, image and memory, all it mounts, and its first process, which is
 * root there, able to mount the folders it guards: a program of a mount by its whole path, in place of any the image
 * names, and its arguments.
 */
export interface VmRun {
  name: string;
  labels: Record<string, string>;
  image: string;
  memory: string;
  mounts: Mount[];
  entrypoint: string;
  args: string[];
}

/**
 * A container run once and removed, outside every sandbox: an installer of a tool, with the network, or a look at an
 * image, without. Its program is given by whole path, in place of any the image names, and runs as this user.
 */
export interface ThrowawayRun {
  image: string;
  mounts: Mount[];
  entrypoint: string;
  args: string[];
  user: string;
  network: boolean;
}

/** The image a sandbox's VM runs on, as the runtime is to run it, and the PATH it sets, where it sets one. */
export interface BaseImage {
  image: string;
  path: string | null;
}

/** The owner's own base image here: how the runtime is to run it, and its content, which a check of it holds for. */
export interface OwnBase {
  image: string;
  content: string;
}

/** An image here, by a name the runtime lists it by, and the room it takes on disk: only its download's where the runtime keeps the rest out of reach. */
export interface ImageOnDisk {
  name: string;
  bytes: number;
  downloadSize: boolean;
}

/** An agent run in a sandbox's VM as an unprivileged user that can't regain root, in its folder, with only the environment it is given. */
export interface AgentInVm {
  vm: string;
  user: string;
  workingDirectory: string;
  environment: Record<string, string>;
  command: string[];
  /** A shell someone types in: it runs on a terminal of the VM's, which the process on this computer carries on its own. */
  onTerminal?: true;
}

/**
 * What runs sandboxes' VMs on this computer, with no network of their own: Apple's `container` on a Mac, rootless Podman's
 * containers on Linux. A launcher for another computer takes its place without anything else of the sandboxes changing.
 */
export interface VmLauncher {
  /** Whether VMs run here, and why not where they don't. */
  availability(): SandboxAvailability;
  /**
   * Where the runtime was found but couldn't run VMs, as where its daemon had not started with Mirador, asks it again, one
   * ask at a time; whether it says otherwise now.
   */
  askAgain(): Promise<boolean>;
  /**
   * Whose this computer's user's files are in its VMs, as `<uid>:<gid>` there: the agents' user's, where the runtime maps
   * the two, else another's, as whom the guard writes them for the agents.
   */
  readonly filesOwner: string;
  /** The runtime runs, started where it was not, its progress told. */
  prepare(progress: (setup: SandboxSetup) => void): Promise<void>;
  /** Mirador's own base image, built from its recipe where it is not here yet, its progress told. */
  defaultBase(progress: (setup: SandboxSetup) => void): Promise<BaseImage>;
  /**
   * The owner's own base image, by its full name: pulled afresh, unless it names its digest and is here already, else the
   * one here where the pull fails, how far the pull got told where the runtime says. Throws BaseNotPulled where there is
   * none here.
   */
  ownBase(name: string, progress: (setup: SandboxSetup) => void): Promise<OwnBase>;
  /**
   * The image an owner's setup makes: here already, else built from its recipe with no files given, how far the build got
   * told. Throws SetupBuildFailed, with the last of what the build said, where it fails.
   */
  setUpImage(build: SetupBuild, progress: (setup: SandboxSetup) => void): Promise<OwnBase>;
  /** Removes the images the owner's setup built, but the one kept, as no VM of its runs on them any more. */
  removeSetupImages(owner: SandboxOwner, kept: string | null): Promise<void>;
  /**
   * The image a throwaway container runs on is here: pulled only where it is not, so one here serves with no registry
   * in reach, the pull's start and how far it got told where the runtime says. Whether it pulled; throws SetupFailed
   * where the pull fails.
   */
  installerImage(image: string, progress: (pulled: SandboxSetup) => void): Promise<boolean>;
  /** Every image here by each name the runtime lists it by, with the room it takes on disk. */
  imagesOnDisk(): Promise<ImageOnDisk[]>;
  /** Whether an image of this name is here. */
  hasImage(name: string): Promise<boolean>;
  /** Removes the image of this name; throws SetupFailed, with what the runtime said, where it doesn't. */
  removeImage(name: string): Promise<void>;
  /** Runs a throwaway container to its end: its exit code and what it said. */
  runOnce(run: ThrowawayRun, timeoutMs: number): Promise<{ exitCode: number; output: string }>;
  /** Starts the VM, once its first process says it is ready; throws SandboxNotReady where it does not get there. */
  start(plan: VmPlan): Promise<void>;
  /**
   * The process on this computer that runs the agent in its VM, its stdin and stdout the agent's, lasting as long as the
   * agent does: a signal sent to it may end it, but never reaches the agent.
   */
  agentProcess(agent: AgentInVm): Pick<AgentLaunch, "command" | "environment">;
  /** Runs a command in the VM as this user, dropped as an agent is, reading `input`: its exit code and stdout. */
  runAsAgent(vm: string, user: string, command: string[], input: string, timeoutMs: number): Promise<{ exitCode: number; stdout: string }>;
  /** Stops the VM and removes it; throws where it is still there after. */
  stop(vm: string): Promise<void>;
  /** The VMs, running or not, that the host with this label started. */
  listMiradors(hostLabel: string): Promise<string[]>;
  /**
   * What the VMs of every other Mirador on this computer mount read and write, booting, running or just stopped: the
   * places another host's agents may write now. Throws SandboxNotReady where the runtime can't list them.
   */
  writtenByOtherMiradors(hostLabel: string): Promise<string[]>;
  /** Removes the VMs the host with this label left from a crash; starts nothing to look for them. */
  removeLeftovers(hostLabel: string): Promise<void>;
}
