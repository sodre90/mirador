import { closeSync, openSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { basename } from "node:path";
import type { SandboxAvailability } from "../../shared/sandbox.ts";
import { AGENT_USER, SCRIPTS_IN_VM } from "./agent-environment.ts";
import type { EngineHere, EngineProgram } from "./availability.ts";
import { lastLineOf, type ContainerCli } from "./container-cli.ts";
import { execProcessEnvironment } from "./exec-environment.ts";
import { SOCKETS_IN_VM, startingAgentsBehindGuard } from "./guard.ts";
import { START_REQUEST_VARIABLE, STARTER_READY_LINE, type StartRequest } from "./in-vm/start-frames.ts";
import { AGENT_RUN_MOST_BYTES, arrayIn, CPUS, LOG_MOST, mountFlags, Podman, PODMAN_READS, readyOnceItSays, RUN_TIMEOUT_MS } from "./podman.ts";
import { BUN_IN_VM, TOOLS_IN_VM } from "./tools-folder.ts";
import { HOST_LABEL, SandboxNotReady, VM_READY_LINE, type AgentInVm, type Mount, type VmPlan } from "./vm-launcher.ts";

/** Ports of the pod's own 127.0.0.1, beside the relays': the starter's in the VM, and the lifeline the relay container holds out to it. */
export const STARTER_PORT = 7710;
export const LIFELINE_PORT = 7711;

/** Who the relay container runs as: nobody, a user of its own on this computer, as the relays in a VM of plain Podman. */
export const RELAY_USER = "65534:65534";

/** Room for the connectors of a sandbox's agents at work and the commands run as them, each a Bun of a dozen threads and some 25 MB. */
export const RELAY_MOST_PROCESSES = "1024";
export const RELAY_MEMORY = "1g";

/** What the VM's own process on this computer may take beyond the VM's memory: a VM that fills its memory is killed where it may take no more. */
const VMM_MEMORY_BESIDES_MIB = 512;

/** The pod's label, of the host that made it: its infra container carries it too, which no list of VMs may take for one. */
export const POD_HOST_LABEL = "mirador.pod-host";

/** Where a command run as the agents' user for Mirador runs, as `exec` runs one in the image's own folder elsewhere. */
const COMMANDS_FOLDER = "/";

export const podOf = (vm: string) => `${vm}-pod`;
export const relayOf = (vm: string) => `${vm}-relay`;

const socketInRelay = (socket: string) => `${SOCKETS_IN_VM}/${basename(socket)}`;

/** A memory size as Podman takes one, `3G` or `512m`, in mebibytes. */
export function mebibytesOf(memory: string) {
  const [, amount, unit] = /^(\d+)([mg])$/i.exec(memory) ?? [];
  if (amount === undefined || unit === undefined) throw new Error(`not a memory size: ${memory}`);
  return Number(amount) * (unit.toLowerCase() === "g" ? 1024 : 1);
}

/** Whether light VMs of krun run here, of a Podman that runs sandboxes: KVM is open to Mirador's user. */
export function krunAvailability(podman: SandboxAvailability, kvmOpens: boolean): SandboxAvailability {
  if (!podman.available || podman.kind === "apple-container") return podman;
  return kvmOpens ? { ...podman, kind: "podman-krun" } : { available: false, why: "no-kvm" };
}

/** Whether this user can open the KVM device read and write, as krun's VMs need. */
export function opensReadWrite(device: string) {
  try {
    closeSync(openSync(device, "r+"));
    return true;
  } catch {
    return false;
  }
}

export const KVM_DEVICE = "/dev/kvm";

/** `podman pod create` of a sandbox's pod: no network at all, and this computer's user the agents' user in it, as in a container of plain Podman. */
export function podArguments({ name, labels }: Pick<VmPlan, "name" | "labels">) {
  const [uid, gid] = AGENT_USER.split(":");
  return ["pod", "create", "--name", podOf(name), "--label", `${POD_HOST_LABEL}=${labels[HOST_LABEL]}`, "--network", "none", "--userns", `keep-id:uid=${uid},gid=${gid}`];
}

/** What of a plan's mounts the relay container shows: Mirador's programs and scripts, read-only; never a folder agents work in. */
const relayMounts = (mounts: Mount[]) => mounts.filter(({ target }) => target === TOOLS_IN_VM || target === SCRIPTS_IN_VM).map((mount) => ({ ...mount, readOnly: true }));

/**
 * `podman run` of the pod's relay container, a plain one on this computer's kernel beside the VM: the one part of the
 * sandbox the VM reaches that runs here, so it runs as nobody, with no capability nor any to gain, a read-only system,
 * limits, and only Mirador's sockets, programs and scripts. Its relays pass the VM's connections to Mirador's sockets,
 * and its lifeline holds the VM to it.
 */
export function relayArguments({ name, image, mounts, relays }: VmPlan) {
  return [
    "run",
    "--detach",
    "--rm",
    "--pod",
    podOf(name),
    "--name",
    relayOf(name),
    "--user",
    RELAY_USER,
    "--cap-drop",
    "all",
    "--security-opt",
    "no-new-privileges",
    "--security-opt",
    "label=disable",
    "--read-only",
    "--http-proxy=false",
    "--memory",
    RELAY_MEMORY,
    "--memory-swap",
    RELAY_MEMORY,
    "--pids-limit",
    RELAY_MOST_PROCESSES,
    "--log-driver",
    "k8s-file",
    "--log-opt",
    `max-size=${LOG_MOST}`,
    ...relayMounts(mounts).flatMap(mountFlags),
    ...relays.flatMap(({ socket }) => mountFlags({ source: socket, target: socketInRelay(socket), readOnly: false })),
    "--entrypoint",
    JSON.stringify([BUN_IN_VM]),
    image,
    `${SCRIPTS_IN_VM}/relays.mjs`,
    `--lifeline=${LIFELINE_PORT}`,
    ...relays.map(({ port, socket }) => `${port}=${socketInRelay(socket)}`),
  ];
}

/**
 * `podman run` of the sandbox's VM in its pod, with a kernel of its own: its first process is the guard, root in the VM
 * alone, which runs the starter as the agents' user once the folders are guarded. Its memory is the VM's, its process
 * here given room beyond it; container flags of capabilities don't reach into a VM, which keeps them itself.
 */
export function vmArguments({ name, labels, image, memory, mounts }: VmPlan, filesOwner: string) {
  const vmMebibytes = mebibytesOf(memory);
  const { entrypoint, args } = startingAgentsBehindGuard(filesOwner, [BUN_IN_VM, `${SCRIPTS_IN_VM}/starter.ts`, "127.0.0.1", String(STARTER_PORT), `127.0.0.1:${LIFELINE_PORT}`]);
  const processMemory = `${vmMebibytes + VMM_MEMORY_BESIDES_MIB}m`;
  return [
    "run",
    "--detach",
    "--rm",
    "--pod",
    podOf(name),
    "--runtime",
    "krun",
    "--name",
    name,
    ...Object.entries(labels).flatMap(([label, value]) => ["--label", `${label}=${value}`]),
    "--user",
    "0:0",
    "--device",
    "/dev/fuse",
    "--security-opt",
    "label=disable",
    "--http-proxy=false",
    "--annotation",
    `krun.cpus=${CPUS}`,
    "--annotation",
    `krun.ram_mib=${vmMebibytes}`,
    "--memory",
    processMemory,
    "--memory-swap",
    processMemory,
    "--log-driver",
    "k8s-file",
    "--log-opt",
    `max-size=${LOG_MOST}`,
    ...mounts.flatMap(mountFlags),
    "--entrypoint",
    JSON.stringify([entrypoint]),
    image,
    ...args,
  ];
}

/** `podman exec` of the connector in the relay container: the request it carries to the VM's starter is in its environment. */
export const connectorArguments = (vm: string) => [
  "exec",
  "-i",
  "--user",
  RELAY_USER,
  "-e",
  START_REQUEST_VARIABLE,
  relayOf(vm),
  BUN_IN_VM,
  `${SCRIPTS_IN_VM}/start-in-vm.ts`,
  "127.0.0.1",
  String(STARTER_PORT),
];

/** The variables of an image's config, `NAME=value` each, as `podman image inspect --format json` gives them. */
export function imageEnvironmentIn(inspected: string): Record<string, string> {
  const env = arrayIn<{ Config?: { Env?: unknown } }>(inspected)?.[0]?.Config?.Env;
  const entries = (Array.isArray(env) ? env : []).flatMap((entry) => {
    if (typeof entry !== "string" || !entry.includes("=")) return [];
    const at = entry.indexOf("=");
    return [[entry.slice(0, at), entry.slice(at + 1)] as const];
  });
  return Object.fromEntries(entries);
}

/** The names of the pods `podman pod ps --format json` lists whose label has this value. */
export const podsLabelled = (listed: string, label: string, value: string): string[] =>
  (arrayIn<{ Name?: unknown; Labels?: Record<string, unknown> | null }>(listed) ?? []).flatMap(({ Name, Labels }) => (Labels?.[label] === value && typeof Name === "string" ? [Name] : []));

async function mustStart(cli: ContainerCli, args: string[]) {
  const run = await cli.run(args, { timeoutMs: RUN_TIMEOUT_MS });
  if (run.exitCode !== 0) throw new SandboxNotReady({ kind: "could-not-start", cause: lastLineOf(run.output) || `exit ${run.exitCode}` });
}

const removePods = (cli: ContainerCli, pods: string[]) => cli.run(["pod", "rm", "--force", "--ignore", "--time", "0", ...pods]);

/**
 * Rooms' sandboxes on rootless Podman on Linux, each in a light VM of krun with a kernel of its own, in a pod beside a
 * relay container. `podman exec` can't reach into such a VM: agents start through the relay container instead, whose
 * connector asks the VM's starter to run them, and the VM ends once the relay container does. Images are Podman's own.
 */
export class PodmanKrun extends Podman {
  constructor(cli: ContainerCli | null, available: SandboxAvailability, storage: string[] = [], asked: EngineProgram | null = null, private readonly kvm = KVM_DEVICE) {
    super(cli, available, storage, asked);
  }

  /** The `podman` of `asked` running krun's VMs, as it and KVM say they run here. */
  static override of(asked: EngineProgram, here: EngineHere, kvm = KVM_DEVICE) {
    const krun = new PodmanKrun(null, { available: false, why: "podman-fails" }, [], asked, kvm);
    krun.took(here);
    return krun;
  }

  protected override availabilityOf(here: EngineHere) {
    return krunAvailability(super.availabilityOf(here), opensReadWrite(this.kvm));
  }

  /** What each running VM's image gives its programs, beneath what each is given, as `exec` gives them elsewhere. */
  private readonly imageEnvironments = new Map<string, Record<string, string>>();

  /** The pod of an earlier VM of this name that ended by itself is removed first; a start that fails leaves nothing. */
  override async start(plan: VmPlan) {
    const cli = this.usable();
    await removePods(cli, [podOf(plan.name)]);
    try {
      this.imageEnvironments.set(plan.name, await this.environmentOfImage(cli, plan.image));
      await Promise.all(plan.relays.map(({ socket }) => chmod(socket, 0o666)));
      await mustStart(cli, podArguments(plan));
      await mustStart(cli, relayArguments(plan));
      await readyOnceItSays(cli, relayOf(plan.name), VM_READY_LINE);
      await mustStart(cli, vmArguments(plan, this.filesOwner));
      await readyOnceItSays(cli, plan.name, STARTER_READY_LINE);
    } catch (failed) {
      this.imageEnvironments.delete(plan.name);
      await removePods(cli, [podOf(plan.name)]);
      throw failed;
    }
  }

  private async environmentOfImage(cli: ContainerCli, image: string) {
    const inspected = await cli.run(["image", "inspect", "--format", "json", image]);
    return inspected.exitCode === 0 ? imageEnvironmentIn(inspected.stdout) : {};
  }

  /** The request of a command in the VM: what the image gives it, then what it is given, the last of each name winning. */
  private requestOf(vm: string, workingDirectory: string, environment: Record<string, string>, command: string[]): StartRequest {
    return { workingDirectory, environment: { ...this.imageEnvironments.get(vm), ...environment }, command };
  }

  override agentProcess(agent: AgentInVm) {
    const cli = this.usable();
    runsAsTheAgentsUser(agent.user);
    if (agent.onTerminal) throw new Error("a terminal can't open in a sandbox that runs on krun yet");
    const request = this.requestOf(agent.vm, agent.workingDirectory, agent.environment, agent.command);
    return { command: [cli.program, ...connectorArguments(agent.vm)], environment: { ...execProcessEnvironment({}, process.env, PODMAN_READS), [START_REQUEST_VARIABLE]: JSON.stringify(request) } };
  }

  override async runAsAgent(vm: string, user: string, command: string[], input: string, timeoutMs: number) {
    runsAsTheAgentsUser(user);
    const request = this.requestOf(vm, COMMANDS_FOLDER, {}, command);
    const ran = await this.usable().run(connectorArguments(vm), { input, timeoutMs, stdoutMostBytes: AGENT_RUN_MOST_BYTES, environment: { [START_REQUEST_VARIABLE]: JSON.stringify(request) } });
    return { exitCode: ran.exitCode, stdout: ran.stdout };
  }

  /** Removes the sandbox's pod at once, as its VM ignores being asked to stop, then makes sure Podman no longer has it. */
  override async stop(vm: string) {
    const cli = this.usable();
    await removePods(cli, [podOf(vm)]);
    this.imageEnvironments.delete(vm);
    const exists = await cli.run(["pod", "exists", podOf(vm)]);
    if (exists.exitCode !== 1) throw new Error(`the sandbox ${vm} did not stop: ${lastLineOf(exists.output) || `exit ${exists.exitCode}`}`);
  }

  /** The pods this host left, with all they hold, and then any container of plain Podman it left. */
  override async removeLeftovers(hostLabel: string) {
    if (!this.cli || !this.available.available) return;
    const listed = await this.cli.run(["pod", "ps", "--filter", `label=${POD_HOST_LABEL}=${hostLabel}`, "--format", "json"]);
    const pods = podsLabelled(listed.stdout, POD_HOST_LABEL, hostLabel);
    if (pods.length > 0) await removePods(this.cli, pods);
    await super.removeLeftovers(hostLabel);
  }
}

/** The starter runs as the agents' user, and so does each command it starts: one asked to run as another can't. */
function runsAsTheAgentsUser(user: string) {
  if (user !== AGENT_USER) throw new Error(`a light VM of krun runs commands as the agents' user ${AGENT_USER} alone, not as ${user}`);
}
