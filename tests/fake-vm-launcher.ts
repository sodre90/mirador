import type { SandboxAvailability, SandboxOwner, SandboxSetup } from "../shared/sandbox.ts";
import { AGENT_USER } from "../host/sandbox/agent-environment.ts";
import { pulledOrHere, SetupBuildFailed } from "../host/sandbox/image.ts";
import type { SetupBuild } from "../host/sandbox/image-setup.ts";
import { SandboxNotReady, type AgentInVm, type ThrowawayRun, type VmPlan, type VmLauncher } from "../host/sandbox/vm-launcher.ts";
import { runHere } from "./in-vm-here.ts";

/** The link of a VM's home to its kept download caches, which this computer's own /tmp is not for. */
export const linksKeptCaches = (command: string[]) => command.some((arg) => arg.endsWith("/link-kept-caches.ts"));

/** A launcher of rooms' VMs that starts nothing: it notes what it was asked, and fails where a test says. */
export class FakeVmLauncher implements VmLauncher {
  readonly started: VmPlan[] = [];
  readonly stopped: string[] = [];
  readonly agents: AgentInVm[] = [];
  readonly ranAsAgent: string[][] = [];
  /** A command run as the agent user gives this instead, where it gives anything. */
  ranAsAgentGives: ((command: string[]) => { exitCode: number; stdout: string } | null) | null = null;
  prepareFails: string | null = null;
  startFails: string | null = null;
  /** A start waits for this before it has started its VM. */
  starting: Promise<void> = Promise.resolve();
  available: SandboxAvailability = { available: true, kind: "apple-container" };
  filesOwner = AGENT_USER;

  availability() {
    return this.available;
  }

  /** What the runtime says once asked again, as one whose daemon started after Mirador; null where it says what it said. */
  saysOnceAskedAgain: SandboxAvailability | null = null;
  timesAskedAgain = 0;

  async askAgain() {
    this.timesAskedAgain += 1;
    if (this.saysOnceAskedAgain === null) return false;
    this.available = this.saysOnceAskedAgain;
    this.saysOnceAskedAgain = null;
    return true;
  }

  /** The base image built, each time it was. */
  readonly basesBuilt: string[] = [];
  /** The throwaway containers run, the installers of tools among them. */
  readonly ranOnce: ThrowawayRun[] = [];
  /** A throwaway container's run waits for this. */
  runningOnce: Promise<void> = Promise.resolve();
  /** A throwaway container whose arguments name this fails, saying so. */
  runOnceFailsFor: string | null = null;

  async prepare() {
    if (this.prepareFails) throw new Error(this.prepareFails);
  }

  async defaultBase(progress: (setup: SandboxSetup) => void) {
    const image = "fake-base:1";
    if (!this.basesBuilt.includes(image)) progress({ stage: "building-image" });
    this.basesBuilt.push(image);
    return { image, path: null };
  }

  /** What a registry has, by full name: each image's content. */
  readonly registry = new Map<string, string>();
  /** The images here, by full name: each one's content. */
  readonly imagesHere = new Map<string, string>();
  /** The owner's base images pulled, by full name, each time one was. */
  readonly pulled: string[] = [];
  /** A pull of an owner's base image waits for this. */
  pulling: Promise<void> = Promise.resolve();
  /** Tells how far the pull under way got, as a runtime would. */
  pullMoves: (setup: SandboxSetup) => void = () => {};

  async ownBase(name: string, progress: (setup: SandboxSetup) => void) {
    const pull = async () => {
      this.pulled.push(name);
      this.pullMoves = progress;
      await this.pulling;
      const content = this.registry.get(name);
      if (content) this.imagesHere.set(name, content);
      return content ? { exitCode: 0, output: "" } : { exitCode: 1, output: `Error: ${name} is not in the registry` };
    };
    const here = async () => {
      const content = this.imagesHere.get(name);
      return content ? { image: `runs-${name}`, content } : null;
    };
    return pulledOrHere(name, pull, here);
  }

  /** The images setups made, each time one was built. */
  readonly setupsBuilt: SetupBuild[] = [];
  /** A setup's build whose recipe has this in it fails, saying so last. */
  setupBuildFailsFor: string | null = null;
  /** A setup's build waits for this. */
  settingUp: Promise<void> = Promise.resolve();
  /** Each time an owner's setup images but one were removed: whose, and the one kept. */
  readonly setupImagesRemoved: { owner: SandboxOwner; kept: string | null }[] = [];

  async setUpImage(build: SetupBuild, progress: (setup: SandboxSetup) => void) {
    if (!this.setupsBuilt.some(({ tag }) => tag === build.tag)) {
      progress({ stage: "building-image", step: { at: 1, of: 2 } });
      await this.settingUp;
      if (this.setupBuildFailsFor !== null && build.recipe.includes(this.setupBuildFailsFor)) throw new SetupBuildFailed(`+ ${this.setupBuildFailsFor}\nE: Unable to locate package`);
      this.setupsBuilt.push(build);
    }
    return { image: build.tag, content: build.tag };
  }

  async removeSetupImages(owner: SandboxOwner, kept: string | null) {
    this.setupImagesRemoved.push({ owner, kept });
  }

  /** The installers' images not here, which a tool's install pulls first, telling how far it got. */
  readonly installersMissing = new Set<string>();
  /** The installers' images pulled, each time one was. */
  readonly installersPulled: string[] = [];

  async installerImage(image: string, progress: (pulled: SandboxSetup) => void) {
    if (!this.installersMissing.has(image)) return false;
    progress({ stage: "pulling-image" });
    progress({ stage: "pulling-image", percent: 40 });
    progress({ stage: "pulling-image", percent: 100, unpacking: true });
    this.installersPulled.push(image);
    this.installersMissing.delete(image);
    return true;
  }

  /** The images here with the room each takes, by name, as the runtime lists them. */
  readonly onDisk = new Map<string, number>();
  /** The images removed, each time one was. */
  readonly imagesRemoved: string[] = [];

  async imagesOnDisk() {
    return [...this.onDisk].map(([name, bytes]) => ({ name, bytes, downloadSize: false }));
  }

  async hasImage(name: string) {
    return this.onDisk.has(name) || this.imagesHere.has(name);
  }

  async removeImage(name: string) {
    this.imagesRemoved.push(name);
    this.onDisk.delete(name);
    this.imagesHere.delete(name);
  }

  /** What a check of a base image says, by the image it runs: usable, with a PATH, where it isn't given. */
  checkSays = (_image: string) => ({ exitCode: 0, output: "mirador-base-check\nPATH=/own/bin:/usr/bin:/bin" });

  /** The checks of owners' base images run, by the image each ran. */
  checked() {
    return this.ranOnce.filter(isCheck).map(({ image }) => image);
  }

  /** What a check of an agent's program on an owner's base image says, by the image it runs: that it runs, where it isn't given. */
  agentCheckSays = (_image: string) => ({ exitCode: 0, output: "mirador-agent-check\nagent-runs" });

  async runOnce(run: ThrowawayRun) {
    this.ranOnce.push(run);
    await this.runningOnce;
    if (isCheck(run)) return this.checkSays(run.image);
    if (isAgentCheck(run)) return this.agentCheckSays(run.image);
    const fails = this.runOnceFailsFor !== null && run.args.join(" ").includes(this.runOnceFailsFor);
    return fails ? { exitCode: 1, output: `npm error 404 ${this.runOnceFailsFor} is not in this registry` } : { exitCode: 0, output: "" };
  }

  /** What the throwaway containers installed: each npm package at its version, `@anthropic-ai/claude-code@2.1.330`, the guard or Node.js. */
  installed() {
    return this.ranOnce.filter((run) => !isCheck(run) && !isAgentCheck(run)).map(({ args }) => {
      const script = args.join(" ");
      return /--loglevel=error ([^\s;]+)/.exec(script)?.[1] ?? (script.includes("/src/build.sh") ? "guard" : "node");
    });
  }

  async start(plan: VmPlan) {
    await this.starting;
    if (this.startFails) throw new SandboxNotReady({ kind: "could-not-start", cause: this.startFails });
    this.started.push(plan);
  }

  agentProcess(agent: AgentInVm) {
    this.agents.push(agent);
    return { command: ["/fake/launcher/runs/nothing"], environment: {} };
  }

  /** Whether linking the kept download caches into a VM's home fails. */
  linkingCachesFails = false;

  async runAsAgent(vm: string, _user: string, command: string[], input: string) {
    this.ranAsAgent.push(command);
    if (!this.started.some(({ name }) => name === vm) || this.stopped.includes(vm)) return { exitCode: 1, stdout: "" };
    if (linksKeptCaches(command)) return { exitCode: this.linkingCachesFails ? 1 : 0, stdout: "" };
    return this.ranAsAgentGives?.(command) ?? (await runHere(command, input));
  }

  /** The VMs started and not stopped since, as a runtime would list them. */
  running() {
    const last = (names: string[], name: string) => names.filter((each) => each === name).length;
    const started = this.started.map(({ name }) => name);
    return [...new Set(started)].filter((name) => last(started, name) > last(this.stoppedOnceStarted, name));
  }

  private readonly stoppedOnceStarted: string[] = [];

  async stop(vm: string) {
    this.stopped.push(vm);
    if (this.running().includes(vm)) this.stoppedOnceStarted.push(vm);
  }

  async listMiradors() {
    return [];
  }

  /** What other Miradors' VMs mount read and write, by how many times the launcher was asked before. */
  otherMiradorsWrite: (askedBefore: number) => string[] = () => [];
  private askedForOtherMiradors = 0;

  async writtenByOtherMiradors() {
    return this.otherMiradorsWrite(this.askedForOtherMiradors++);
  }

  /** Each removal of this host's leftover VMs, by how many VMs had started before it. */
  readonly leftoversRemoved: number[] = [];
  leftoversStay = false;

  async removeLeftovers() {
    this.leftoversRemoved.push(this.started.length);
    if (this.leftoversStay) throw new Error("the runtime refused to remove them");
  }
}

const isCheck = ({ args }: ThrowawayRun) => args.join(" ").includes("mirador-base-check");
const isAgentCheck = ({ args }: ThrowawayRun) => args.join(" ").includes("mirador-agent-check");
