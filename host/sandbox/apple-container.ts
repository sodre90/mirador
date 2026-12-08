import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SandboxAvailability, SandboxOwner, SandboxSetup } from "../../shared/sandbox.ts";
import { AGENT_USER } from "./agent-environment.ts";
import { appleContainerRuntime } from "./availability.ts";
import { containerCli, lastLineOf, type ContainerCli } from "./container-cli.ts";
import { diskUsageOf } from "./disk-usage.ts";
import { droppedTo, environmentFlags, execProcessEnvironment, readByTool } from "./exec-environment.ts";
import { buildAppleSetupImage, buildImage, DEFAULT_BASE_PATH, defaultBaseTag, imageExists, listImages, mustRun, pulledOrHere, PULL_TIMEOUT_MS, serviceRuns, startService } from "./image.ts";
import { isOwnersOtherSetupImage, type SetupBuild } from "./image-setup.ts";
import { HOST_LABEL, isAnotherMiradors, SandboxNotReady, VM_READY_LINE, withoutTrailingSlash, type AgentInVm, type ImageOnDisk, type Mount, type OwnBase, type ThrowawayRun, type VmPlan, type VmRun, type VmLauncher } from "./vm-launcher.ts";
import { runWithRelaysInVm } from "./guard.ts";

const READY_WITHIN_S = 30;

/** What the `container` process itself reads of this Mac's environment to run: the agent's values of these go on its command line. */
export const CONTAINER_READS = readByTool(["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "SHELL"]);

const mountFlags = ({ source, target, readOnly }: Mount) => ["-v", `${source}:${target}${readOnly ? ":ro" : ""}`];

/**
 * `container run` of a room's VM: detached, removed once stopped, its first process, as root that may mount whatever
 * user the image names, under an init that passes signals on, with no network at all.
 */
export const runArguments = ({ name, labels, image, memory, mounts, entrypoint, args }: VmRun) => [
  "run",
  "--detach",
  "--rm",
  "--init",
  "--name",
  name,
  ...Object.entries(labels).flatMap(([label, value]) => ["--label", `${label}=${value}`]),
  "--user",
  "0:0",
  "--cap-add",
  "CAP_SYS_ADMIN",
  "--memory",
  memory,
  "--network",
  "none",
  "--progress",
  "none",
  ...mounts.flatMap(mountFlags),
  "--entrypoint",
  entrypoint,
  image,
  ...args,
];

/** `container image pull` of the owner's base image, for this Mac's processor. */
export const pullArguments = (name: string) => ["image", "pull", "--progress", "plain", "--platform", "linux/arm64", name];

/**
 * How far a pull got, as `container image pull --progress plain` says it about once a second: `[1/2] Fetching image 45%
 * (3 of 7 blobs, …) [12s]`, then, its last part, `[2/2] Unpacking image for platform linux/arm64/v8 80% (…) [14s]`.
 */
export function pullProgressIn(line: string): SandboxSetup | null {
  const part = /^\[(\d+)\/(\d+)\] /.exec(line);
  if (!part) return null;
  const percent = /\s(\d{1,3})%/.exec(line)?.[1];
  const unpacking = Number(part[2]) > 1 && part[1] === part[2];
  return { stage: "pulling-image", ...(percent === undefined ? {} : { percent: Math.min(Number(percent), 100) }), ...(unpacking ? { unpacking } : {}) };
}

/** The images `container image inspect` gives, `[{ name, index: { digest }, variants: [{ size }] }]`: each one's name, index and download size. */
export function appleImagesIn(inspected: string): { name: string; index: string; downloadBytes: number }[] {
  try {
    const images = JSON.parse(inspected) as { name?: unknown; index?: { digest?: unknown }; variants?: { size?: unknown }[] }[];
    return images.flatMap(({ name, index, variants }) => {
      const digest = index?.digest;
      if (typeof name !== "string" || typeof digest !== "string" || !isDigest(digest)) return [];
      const downloadBytes = (variants ?? []).map(({ size }) => (typeof size === "number" ? size : 0)).reduce((sum, size) => sum + size, 0);
      return [{ name, index: digest, downloadBytes }];
    });
  } catch {
    return [];
  }
}

/** Where `container system status --format json` says the service keeps its images; null where it doesn't say. */
export function storageFolderIn(status: string): string | null {
  try {
    const { appRoot } = JSON.parse(status) as { appRoot?: unknown };
    return typeof appRoot === "string" ? appRoot : null;
  } catch {
    return null;
  }
}

const isDigest = (digest: string) => /^sha256:[a-f0-9]{64}$/.test(digest);
const hexOf = (digest: string) => digest.slice("sha256:".length);

/**
 * The room an image's unpacked copies take, which `container` doesn't tell: one for each platform it unpacked, in its
 * storage folder's snapshots, by the digest of that platform's manifest, which the image's index names. Null where none
 * is found there, as where an update of `container` keeps them elsewhere.
 */
export async function unpackedBytes(storage: string, index: string): Promise<number | null> {
  const blob = await readFile(join(storage, "content", "blobs", "sha256", hexOf(index)), "utf8").catch(() => null);
  const snapshots = (blob === null ? [] : manifestsIn(blob, index)).map((digest) => join(storage, "snapshots", hexOf(digest)));
  const used = await diskUsageOf(snapshots);
  return used.size === 0 ? null : [...used.values()].reduce((sum, bytes) => sum + bytes, 0);
}

/** The manifests an image index names, `{ manifests: [{ digest }] }`, or the image's own digest where it is a manifest itself. */
function manifestsIn(blob: string, digest: string): string[] {
  try {
    const { manifests } = JSON.parse(blob) as { manifests?: { digest?: unknown }[] };
    if (!Array.isArray(manifests)) return [digest];
    return manifests.flatMap((manifest) => (typeof manifest.digest === "string" && isDigest(manifest.digest) ? [manifest.digest] : []));
  } catch {
    return [];
  }
}

/**
 * The owner's base image as `container image inspect` gives it, `[{ name, index: { digest } }]`: run by its name, as
 * `container` runs a name with a digest only where it pulled that very name, and its content the index's digest.
 */
export function ownBaseIn(inspected: string, name: string): OwnBase | null {
  try {
    const digest = (JSON.parse(inspected) as { index?: { digest?: unknown } }[])[0]?.index?.digest;
    return typeof digest === "string" ? { image: name, content: digest } : null;
  } catch {
    return null;
  }
}

/** `container run` of a throwaway container, removed once it ends. */
export const runOnceArguments = ({ image, mounts, entrypoint, args, user, network }: ThrowawayRun) => [
  "run",
  "--rm",
  "--progress",
  "none",
  "--user",
  user,
  ...(network ? [] : ["--network", "none"]),
  ...mounts.flatMap(mountFlags),
  "--entrypoint",
  entrypoint,
  image,
  ...args,
];

/** The most a command run as the agent user may print: what a put-back of held files tells, with room to spare. */
const AGENT_RUN_MOST_BYTES = 16 * 1024 * 1024;

/** `container exec` of an agent, as its user, in its folder, its values by name. */
export const execArguments = ({ vm, user, workingDirectory, environment, command, onTerminal }: AgentInVm) => [
  "exec",
  onTerminal ? "-it" : "-i",
  "--user",
  "0:0",
  "-w",
  workingDirectory,
  ...environmentFlags(environment, CONTAINER_READS),
  vm,
  ...droppedTo(user, command),
];

type ListedMount = { source?: unknown; options?: unknown };

type ListedContainer = { configuration?: { id?: unknown; labels?: Record<string, unknown>; mounts?: ListedMount[] } };

function containersIn(listed: string): ListedContainer[] {
  try {
    const containers = JSON.parse(listed);
    return Array.isArray(containers) ? containers : [];
  } catch {
    return [];
  }
}

const idOf = ({ configuration }: ListedContainer) => (typeof configuration?.id === "string" ? [configuration.id] : []);

/** The ids of the containers `container list --format json` gives. */
export const vmIdsIn = (listed: string): string[] => containersIn(listed).flatMap(idOf);

/** The ids of the containers `container list --format json` gives whose label has this value. */
export const vmIdsLabelled = (listed: string, label: string, value: string): string[] => containersIn(listed).filter(({ configuration }) => configuration?.labels?.[label] === value).flatMap(idOf);

const isReadOnly = ({ options }: ListedMount) => Array.isArray(options) && options.includes("ro");

const writableSourcesOf = (mounts: unknown): string[] =>
  (Array.isArray(mounts) ? (mounts as ListedMount[]) : []).filter((mount) => typeof mount?.source === "string" && !isReadOnly(mount)).map(({ source }) => withoutTrailingSlash(source as string));

/** What the containers `container list --all --format json` gives that another Mirador started mount read and write, as this Mac spells it. */
export function writtenByOthersIn(listed: string, hostLabel: string): string[] {
  const othersVms = containersIn(listed).filter(({ configuration }) => isAnotherMiradors(configuration?.labels?.[HOST_LABEL], hostLabel));
  return othersVms.flatMap(({ configuration }) => writableSourcesOf(configuration?.mounts));
}

/** Rooms' VMs on Apple's `container`, macOS 26 on Apple silicon: its service started and the base image built on first use. */
export class AppleContainer implements VmLauncher {
  constructor(
    private readonly cli: ContainerCli | null,
    private readonly available: SandboxAvailability,
  ) {}

  /** The `container` the setting names, else the one installed; none where the setting is off or this Mac can't run it. */
  static here(setting: string | undefined, path: string) {
    const { program, availability } = appleContainerRuntime(setting, path);
    return new AppleContainer(program ? containerCli(program) : null, availability);
  }

  /** The files of this Mac that the VM mounts are its agents' to them. */
  readonly filesOwner = AGENT_USER;

  availability() {
    return this.available;
  }

  /** Whether `container` runs here is told by this Mac and the program alone, which stay as Mirador found them; its service starts as a sandbox does. */
  async askAgain() {
    return false;
  }

  async prepare(progress: (setup: SandboxSetup) => void) {
    await startService(this.usable(), progress);
  }

  async defaultBase(progress: (setup: SandboxSetup) => void) {
    const cli = this.usable();
    const tag = await defaultBaseTag();
    if (!(await imageExists(cli, tag))) await buildImage(cli, tag, progress);
    return { image: tag, path: DEFAULT_BASE_PATH };
  }

  async ownBase(name: string, progress: (setup: SandboxSetup) => void) {
    const cli = this.usable();
    const here = async () => {
      const inspected = await cli.run(["image", "inspect", name]);
      return inspected.exitCode === 0 ? ownBaseIn(inspected.stdout, name) : null;
    };
    const told = (line: string) => {
      const pulled = pullProgressIn(line);
      if (pulled) progress(pulled);
    };
    return pulledOrHere(name, () => cli.run(pullArguments(name), { timeoutMs: PULL_TIMEOUT_MS, onLine: told }), here);
  }

  async setUpImage(build: SetupBuild, progress: (setup: SandboxSetup) => void) {
    const cli = this.usable();
    if (!(await imageExists(cli, build.tag))) await buildAppleSetupImage(cli, build, progress);
    return { image: build.tag, content: build.tag };
  }

  async removeSetupImages(owner: SandboxOwner, kept: string | null) {
    const cli = this.usable();
    const others = [...(await listImages(cli))].filter((name) => isOwnersOtherSetupImage(name, owner, kept));
    if (others.length > 0) await cli.run(["image", "delete", ...others]);
  }

  async installerImage(image: string, progress: (pulled: SandboxSetup) => void) {
    const cli = this.usable();
    if (await imageExists(cli, image)) return false;
    progress({ stage: "pulling-image" });
    const told = (line: string) => {
      const pulled = pullProgressIn(line);
      if (pulled) progress(pulled);
    };
    await mustRun(cli, pullArguments(image), { timeoutMs: PULL_TIMEOUT_MS, onLine: told });
    return true;
  }

  async imagesOnDisk(): Promise<ImageOnDisk[]> {
    const cli = this.usable();
    const names = [...(await listImages(cli))];
    if (names.length === 0) return [];
    const images = appleImagesIn((await cli.run(["image", "inspect", ...names])).stdout);
    const storage = storageFolderIn((await cli.run(["system", "status", "--format", "json"])).stdout);
    return Promise.all(
      images.map(async ({ name, index, downloadBytes }) => {
        const unpacked = storage === null ? null : await unpackedBytes(storage, index);
        return { name, bytes: downloadBytes + (unpacked ?? 0), downloadSize: unpacked === null };
      }),
    );
  }

  async hasImage(name: string) {
    return imageExists(this.usable(), name);
  }

  async removeImage(name: string) {
    await mustRun(this.usable(), ["image", "delete", name]);
  }

  async runOnce(run: ThrowawayRun, timeoutMs: number) {
    const ran = await this.usable().run(runOnceArguments(run), { timeoutMs });
    return { exitCode: ran.exitCode, output: ran.output };
  }

  async start(plan: VmPlan) {
    const run = await this.usable().run(runArguments(runWithRelaysInVm(plan, this.filesOwner)));
    if (run.exitCode !== 0) throw new SandboxNotReady({ kind: "could-not-start", cause: lastLineOf(run.output) || `exit ${run.exitCode}` });
    await this.ready(plan.name);
  }

  agentProcess(agent: AgentInVm) {
    const cli = this.usable();
    return { command: [cli.program, ...execArguments(agent)], environment: execProcessEnvironment(agent.environment, process.env, CONTAINER_READS) };
  }

  async runAsAgent(vm: string, user: string, command: string[], input: string, timeoutMs: number) {
    const ran = await this.usable().run(["exec", "-i", "--user", "0:0", vm, ...droppedTo(user, command)], { input, timeoutMs, stdoutMostBytes: AGENT_RUN_MOST_BYTES });
    return { exitCode: ran.exitCode, stdout: ran.stdout };
  }

  /** Stops the VM and removes it, then makes sure `container` no longer lists it; throws where it still does. */
  async stop(vm: string) {
    const cli = this.usable();
    await cli.run(["stop", vm]);
    await cli.run(["delete", "--force", vm]);
    const listed = await cli.run(["list", "--all", "--format", "json"]);
    if (listed.exitCode !== 0 || vmIdsIn(listed.stdout).includes(vm)) throw new Error(`the VM ${vm} did not stop: ${lastLineOf(listed.output)}`);
  }

  async listMiradors(hostLabel: string) {
    const listed = await this.usable().run(["list", "--all", "--format", "json"]);
    return vmIdsLabelled(listed.stdout, HOST_LABEL, hostLabel);
  }

  async writtenByOtherMiradors(hostLabel: string) {
    const listed = await this.usable().run(["list", "--all", "--format", "json"]);
    if (listed.exitCode !== 0) throw new SandboxNotReady({ kind: "could-not-start", cause: `the VMs of other Miradors here couldn't be listed: ${lastLineOf(listed.output)}` });
    return writtenByOthersIn(listed.stdout, hostLabel);
  }

  async removeLeftovers(hostLabel: string) {
    if (!this.cli || !this.available.available || !(await serviceRuns(this.cli))) return;
    const leftovers = await this.listMiradors(hostLabel);
    if (leftovers.length > 0) await this.cli.run(["delete", "--force", ...leftovers]);
  }

  private usable(): ContainerCli {
    if (!this.cli || !this.available.available) throw new SandboxNotReady({ kind: "unavailable", why: this.available.available ? "turned-off" : this.available.why });
    return this.cli;
  }

  private async ready(vm: string) {
    const giveUpAt = Date.now() + READY_WITHIN_S * 1000;
    while (Date.now() < giveUpAt) {
      if ((await this.usable().run(["logs", vm])).output.includes(VM_READY_LINE)) return;
      await Bun.sleep(150);
    }
    throw new SandboxNotReady({ kind: "not-ready-in-time", seconds: READY_WITHIN_S });
  }
}
