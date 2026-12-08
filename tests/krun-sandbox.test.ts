import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NO_REACH, roomSandbox, type SandboxAvailability, type SandboxNotReadyWhy } from "../shared/sandbox.ts";
import { KEY_PLACEHOLDER } from "../host/sandbox/agent-environment.ts";
import { defaultBaseTag } from "../host/sandbox/image.ts";
import { START_REQUEST_VARIABLE, type StartRequest } from "../host/sandbox/in-vm/start-frames.ts";
import { connectorArguments, imageEnvironmentIn, krunAvailability, mebibytesOf, opensReadWrite, PodmanKrun, podsLabelled } from "../host/sandbox/krun.ts";
import { ANTHROPIC_API, CLAUDE_FAMILIES } from "../host/sandbox/model-proxy.ts";
import { containersLabelled } from "../host/sandbox/podman.ts";
import { Sandboxes, type AgentInSandbox, type SandboxHost } from "../host/sandbox/sandboxes.ts";
import { BUN_IN_VM, GUARD_IN_VM, toolsFolderOf } from "../host/sandbox/tools-folder.ts";
import type { VmPlan } from "../host/sandbox/vm-launcher.ts";
import { FakeKrunCli } from "./fake-krun-cli.ts";
import { guardedIn, mountsOfRun } from "./guard-told.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";
import { UNWATCHED } from "./unwatched-network.ts";

const scratch = mkdtempSync(join(tmpdir(), "krun-sandbox-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const KEY = "sk-ant-the-profiles-own-key-5678";
const KRUN: SandboxAvailability = { available: true, kind: "podman-krun", selinuxEnforcing: false };
const IDLE_STOP_MS = 30;
const IN_VM_SCRIPTS = join(import.meta.dir, "../host/sandbox/in-vm");

function repository() {
  const folder = join(scratch, `workspace-${crypto.randomUUID()}`);
  mkdirSync(folder);
  Bun.spawnSync(["git", "init", "-q", folder]);
  return realpathSync.native(folder);
}

function hostFor(workspace: string) {
  const host: SandboxHost = {
    dataDir: join(scratch, `data-${crypto.randomUUID()}`),
    workspaceOf: () => workspace,
    canvasOf: () => ({ belongs: () => true, tokenOf: () => "token", handle: () => new Response("canvas") }),
    atWork: () => ({ agents: ["builder"], conversationIds: [] }),
    setupChanged: () => {},
    baseImageOf: () => null,
    imageSetupOf: () => null,
    lookAtImageFile: () => {},
    heldChanged: () => {},
    foldersOf: () => [],
    reachOf: () => NO_REACH,
    keepsCachesOf: () => false,
    networkWatchOf: () => UNWATCHED,
    otherSandboxes: () => ({ workspaces: [], writableFolders: [], writableFoldersOn: [], foldersLeft: [] }),
    agentsVmChanged: () => {},
    runtimeChanged: () => {},
    places: { home: "/nonexistent-home", dataDir: join(scratch, "mirador-data"), checkout: "/nonexistent-checkout", computersOwn: [] },
  };
  return host;
}

const agentIn = (workspace: string, changes: Partial<AgentInSandbox> = {}): AgentInSandbox => ({
  owner: roomSandbox("room-1"),
  allowsSharedKernel: false,
  profileId: "builder",
  kind: { harness: "claude", keyVariable: "ANTHROPIC_API_KEY" },
  version: "2.1.330",
  workingDirectory: workspace,
  given: { ANTHROPIC_API_KEY: KEY, DEPLOY_TARGET: "staging", XDG_RUNTIME_DIR: "/run/user/given" },
  routes: [{ upstream: ANTHROPIC_API, api: "anthropic-messages", key: KEY, keyHeader: "x-api-key", headers: [], models: { families: CLAUDE_FAMILIES, ids: [] } }],
  agent: ["/usr/local/bin/bun", "/checkout/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"],
  ...changes,
});

const notReady = (why: Partial<SandboxNotReadyWhy>) => ({ problem: { code: "sandbox-not-ready", why } });
const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const valuesAfter = (args: string[], flag: string) => args.flatMap((arg, index) => (args[index - 1] === flag ? [arg] : []));
const modeOf = (path: string) => statSync(path).mode & 0o777;
const runOf = (cli: FakeKrunCli, named: (name: string) => boolean) => cli.callsOf("run").find((run) => named(valueAfter(run, "--name")!))!;
const isRelay = (name: string) => name.endsWith("-relay");
const requestIn = (environment: Record<string, string>) => JSON.parse(environment[START_REQUEST_VARIABLE]!) as StartRequest;

/** A plan of a VM with its sockets here, as Sandboxes makes them. */
function planOf(name: string): VmPlan {
  const sockets = mkdtempSync(join(scratch, "sockets-"));
  const socket = join(sockets, "model.sock");
  writeFileSync(socket, "");
  chmodSync(socket, 0o600);
  return { name, labels: { "mirador.host": "abc", "mirador.owner": "room:r" }, image: "localhost/base:1", memory: "3G", mounts: [], relays: [{ port: 7702, socket }] };
}

describe("a room's sandbox in a light VM of krun", () => {
  test.skipIf(!RUNS_SANDBOXES)(
    "starts a pod with no network, a relay container in it as nobody with no capability nor any to gain, a read-only system, limits and only Mirador's sockets, programs and scripts, then the VM, whose guard starts the starter as the agents' user; the agent starts through the relay, its request in its environment, and the key is nowhere",
    async () => {
      const workspace = repository();
      const host = hostFor(workspace);
      const cli = new FakeKrunCli();
      const sandboxes = new Sandboxes(new PodmanKrun(cli, KRUN), host, IDLE_STOP_MS);

      const launched = await sandboxes.launch(agentIn(workspace));

      const vmRun = runOf(cli, (name) => !isRelay(name));
      const vm = valueAfter(vmRun, "--name")!;
      const image = vmRun[vmRun.indexOf("--entrypoint") + 2]!;
      const steps = cli.calls.filter(([command, sub]) => command === "run" || command === "logs" || (command === "pod" && sub !== "ps")).map((call) => (call[0] === "run" ? `run ${valueAfter(call, "--name")}` : call.slice(0, 2).join(" ")));
      expect(steps.filter((step, index) => step !== steps[index - 1]).slice(0, 6)).toEqual(["pod rm", "pod create", `run ${vm}-relay`, `logs ${vm}-relay`, `run ${vm}`, `logs ${vm}`]);
      expect(cli.callsOf("pod").find(([, sub]) => sub === "create")).toEqual([
        "pod",
        "create",
        "--name",
        `${vm}-pod`,
        "--label",
        expect.stringMatching(/^mirador\.pod-host=./),
        "--network",
        "none",
        "--userns",
        "keep-id:uid=1000,gid=1000",
      ]);

      const relayRun = runOf(cli, isRelay);
      expect(valueAfter(relayRun, "--pod")).toBe(`${vm}-pod`);
      expect(valueAfter(relayRun, "--user")).toBe("65534:65534");
      expect(valueAfter(relayRun, "--cap-drop")).toBe("all");
      expect(relayRun).not.toContain("--cap-add");
      expect(valuesAfter(relayRun, "--security-opt")).toEqual(["no-new-privileges", "label=disable"]);
      expect(relayRun).toEqual(expect.arrayContaining(["--detach", "--rm", "--read-only", "--http-proxy=false"]));
      expect([valueAfter(relayRun, "--memory"), valueAfter(relayRun, "--memory-swap"), valueAfter(relayRun, "--pids-limit")]).toEqual(["1g", "1g", "1024"]);
      expect(valuesAfter(relayRun, "--label")).toEqual([]);
      const relayMounts = mountsOfRun(relayRun);
      expect(relayMounts.filter(({ readOnly }) => readOnly).toSorted((one, other) => one.target.localeCompare(other.target))).toEqual([
        { source: IN_VM_SCRIPTS, target: "/mirador/sandbox", readOnly: true },
        { source: toolsFolderOf(host.dataDir), target: "/opt/mirador", readOnly: true },
      ]);
      const sockets = relayMounts.filter(({ readOnly }) => !readOnly);
      expect(sockets.map(({ target }) => target)).toEqual(["/run/mirador/canvas.sock", "/run/mirador/model.sock", "/run/mirador/network.sock"]);
      expect(sockets.map(({ source }) => modeOf(source))).toEqual([0o666, 0o666, 0o666]);
      expect(modeOf(dirname(sockets[0]!.source))).toBe(0o700);
      expect(relayRun.slice(relayRun.indexOf("--entrypoint"))).toEqual([
        "--entrypoint",
        JSON.stringify([BUN_IN_VM]),
        image,
        "/mirador/sandbox/relays.mjs",
        "--lifeline=7711",
        "7701=/run/mirador/canvas.sock",
        "7702=/run/mirador/model.sock",
        "7703=/run/mirador/network.sock",
      ]);

      expect(valueAfter(vmRun, "--pod")).toBe(`${vm}-pod`);
      expect(valueAfter(vmRun, "--runtime")).toBe("krun");
      expect(valueAfter(vmRun, "--user")).toBe("0:0");
      expect(valuesAfter(vmRun, "--device")).toEqual(["/dev/fuse"]);
      expect(valuesAfter(vmRun, "--security-opt")).toEqual(["label=disable"]);
      expect(valuesAfter(vmRun, "--annotation")).toEqual(["krun.cpus=4", "krun.ram_mib=3072"]);
      expect([valueAfter(vmRun, "--memory"), valueAfter(vmRun, "--memory-swap")]).toEqual(["3584m", "3584m"]);
      expect(vmRun).not.toContain("--userns");
      expect(valuesAfter(vmRun, "--label")).toContain("mirador.owner=room:room-1");
      const vmMounts = mountsOfRun(vmRun);
      expect(vmMounts.filter(({ source }) => source === workspace)).toEqual([{ source: workspace, target: "/mirador/raw/0", readOnly: false }]);
      expect(guardedIn(vmMounts)).toEqual([{ folder: workspace, parts: { files: [], folders: [], onTheWay: [], gitFolders: [".git"] } }]);
      expect(vmMounts.some(({ target }) => target.startsWith("/run/mirador"))).toBe(false);
      expect(vmRun.slice(vmRun.indexOf("--entrypoint") + 3)).toEqual(["for-agents", "/mirador/guard/folders", "1000:1000", "1000:1000", "--", BUN_IN_VM, "/mirador/sandbox/starter.ts", "127.0.0.1", "7710", "127.0.0.1:7711"]);
      expect(vmRun[vmRun.indexOf("--entrypoint") + 1]).toBe(JSON.stringify([GUARD_IN_VM]));

      expect(launched.command).toEqual([cli.program, ...connectorArguments(vm)]);
      expect(connectorArguments(vm)).toEqual(["exec", "-i", "--user", "65534:65534", "-e", START_REQUEST_VARIABLE, `${vm}-relay`, BUN_IN_VM, "/mirador/sandbox/start-in-vm.ts", "127.0.0.1", "7710"]);
      const request = requestIn(launched.environment);
      expect(request.workingDirectory).toBe(workspace);
      expect(request.command).toEqual(agentIn(workspace).agent);
      expect(request.environment).toMatchObject({ ANTHROPIC_API_KEY: KEY_PLACEHOLDER, DEPLOY_TARGET: "staging", HOME: "/tmp/mirador-home", XDG_RUNTIME_DIR: "/run/user/given" });
      expect(launched.environment.DEPLOY_TARGET).toBeUndefined();
      expect(launched.environment.HOME).toBe(process.env.HOME!);
      expect(JSON.stringify([cli.calls, launched.command, launched.environment])).not.toContain(KEY);

      launched.gone!();
      await sandboxes.stopAll();
      expect(cli.pods.size).toBe(0);
      expect(cli.containers.size).toBe(0);
      expect(cli.callsOf("pod").at(-2)).toEqual(["pod", "rm", "--force", "--ignore", "--time", "0", `${vm}-pod`]);
    },
  );

  test.skipIf(!RUNS_SANDBOXES)("gives the agent what its image gives beneath what it is given, as exec gives them elsewhere", async () => {
    const workspace = repository();
    const cli = new FakeKrunCli();
    cli.imageEnvironments.set(await defaultBaseTag(), ["PATH=/image/bin", "JAVA_HOME=/usr/lib/jvm/java-17", "DEPLOY_TARGET=image's", "EMPTY="]);
    const sandboxes = new Sandboxes(new PodmanKrun(cli, KRUN), hostFor(workspace), IDLE_STOP_MS);

    const launched = await sandboxes.launch(agentIn(workspace));

    const { environment } = requestIn(launched.environment);
    expect(environment).toMatchObject({ JAVA_HOME: "/usr/lib/jvm/java-17", DEPLOY_TARGET: "staging", EMPTY: "" });
    expect(environment.PATH).not.toBe("/image/bin");
    launched.gone!();
    await sandboxes.stopAll();
  });

  test.skipIf(!RUNS_SANDBOXES)("whose relay ends at start fails the agent's start with the last it said, starts no VM and leaves no pod", async () => {
    const workspace = repository();
    const cli = new FakeKrunCli();
    cli.endsAtStartWhere = (name) => (isRelay(name) ? "Error: listen EADDRINUSE 127.0.0.1:7701" : null);
    const sandboxes = new Sandboxes(new PodmanKrun(cli, KRUN), hostFor(workspace), IDLE_STOP_MS);

    await expect(sandboxes.launch(agentIn(workspace))).rejects.toMatchObject(notReady({ kind: "could-not-start", cause: "Error: listen EADDRINUSE 127.0.0.1:7701" }));

    expect(cli.callsOf("run").filter((run) => run.includes("krun"))).toEqual([]);
    expect(cli.pods.size).toBe(0);
    await sandboxes.stopAll();
  });

  test.skipIf(!RUNS_SANDBOXES)("whose VM ends at start, as where its starter finds no lifeline, fails the agent's start with the last it said and leaves no pod", async () => {
    const workspace = repository();
    const cli = new FakeKrunCli();
    cli.endsAtStartWhere = (name) => (isRelay(name) ? null : "starter: no lifeline at 127.0.0.1:7711");
    const sandboxes = new Sandboxes(new PodmanKrun(cli, KRUN), hostFor(workspace), IDLE_STOP_MS);

    await expect(sandboxes.launch(agentIn(workspace))).rejects.toMatchObject(notReady({ kind: "could-not-start", cause: "starter: no lifeline at 127.0.0.1:7711" }));

    expect(cli.pods.size).toBe(0);
    expect(cli.containers.size).toBe(0);
    await sandboxes.stopAll();
  });

  test("removes the pod a VM of the same name left by ending on its own before it starts one", async () => {
    const cli = new FakeKrunCli();
    cli.pods.set("mirador-vm-pod", { labels: {}, containers: new Set() });
    await new PodmanKrun(cli, KRUN).start(planOf("mirador-vm"));
    expect(cli.callsOf("pod")[0]).toEqual(["pod", "rm", "--force", "--ignore", "--time", "0", "mirador-vm-pod"]);
    expect([...cli.pods.get("mirador-vm-pod")!.containers].toSorted()).toEqual(["mirador-vm", "mirador-vm-relay"]);
  });

  test("leaves no pod of a start that fails, whichever of its containers ends", async () => {
    for (const ends of ["-relay", "mirador-vm"]) {
      const cli = new FakeKrunCli();
      cli.endsAtStartWhere = (name) => (name.endsWith(ends) ? "it ended" : null);
      await expect(new PodmanKrun(cli, KRUN).start(planOf("mirador-vm"))).rejects.toMatchObject(notReady({ kind: "could-not-start", cause: "it ended" }));
      expect(cli.pods.size).toBe(0);
    }
  });

  test("makes sure a stopped sandbox's pod is gone, and says so where Podman still has it", async () => {
    const cli = new FakeKrunCli();
    const krun = new PodmanKrun(cli, KRUN);
    await krun.start(planOf("mirador-stuck"));
    cli.staying.add("mirador-stuck-pod");
    await expect(krun.stop("mirador-stuck")).rejects.toThrow("did not stop");
    cli.staying.clear();
    await krun.stop("mirador-stuck");
    expect(cli.pods.size).toBe(0);
    expect(cli.containers.size).toBe(0);
  });

  test("removes at start only the pods and containers this host left behind", async () => {
    const cli = new FakeKrunCli();
    cli.pods.set("mirador-ours-pod", { labels: { "mirador.pod-host": "abc" }, containers: new Set(["mirador-ours", "mirador-ours-relay"]) });
    cli.pods.set("mirador-theirs-pod", { labels: { "mirador.pod-host": "def" }, containers: new Set(["mirador-theirs"]) });
    cli.containers.set("mirador-ours", { "mirador.host": "abc" });
    cli.containers.set("mirador-ours-relay", {});
    cli.containers.set("mirador-theirs", { "mirador.host": "def" });
    cli.containers.set("mirador-plain-ours", { "mirador.host": "abc" });

    await new PodmanKrun(cli, KRUN).removeLeftovers("abc");

    expect([...cli.pods.keys()]).toEqual(["mirador-theirs-pod"]);
    expect([...cli.containers.keys()]).toEqual(["mirador-theirs"]);
    expect(cli.callsOf("pod")[0]).toEqual(["pod", "ps", "--filter", "label=mirador.pod-host=abc", "--format", "json"]);
  });

  test("runs a command as the agent user through the relay, as given and reading its input, as held files are put back; never as another user", async () => {
    const cli = new FakeKrunCli();
    const krun = new PodmanKrun(cli, KRUN);
    await krun.start(planOf("mirador-vm"));
    const command = [process.execPath, "-e", "process.stdin.pipe(process.stdout)"];

    expect(await krun.runAsAgent("mirador-vm", "1000:1000", command, "held", 5_000)).toEqual({ exitCode: 0, stdout: "held" });

    expect(cli.callsOf("exec")[0]).toEqual(connectorArguments("mirador-vm"));
    expect(cli.requests).toEqual([{ request: { workingDirectory: "/", environment: {}, command }, input: "held" }]);
    expect(() => krun.agentProcess({ vm: "mirador-vm", user: "0:0", workingDirectory: "/", environment: {}, command })).toThrow("agents' user");
    await expect(krun.runAsAgent("mirador-vm", "0:0", command, "", 5_000)).rejects.toThrow("agents' user");
  });

  test("runs nothing where Podman can't run sandboxes, and tells why", async () => {
    const cli = new FakeKrunCli();
    const krun = new PodmanKrun(cli, { available: false, why: "no-kvm" });
    await expect(krun.start(planOf("mirador-vm"))).rejects.toMatchObject(notReady({ kind: "unavailable", why: "no-kvm" }));
    await krun.removeLeftovers("abc");
    expect(cli.calls).toEqual([]);
  });
});

test("krun's light VMs run where Podman runs sandboxes and KVM opens read and write, and say why not where it doesn't", () => {
  const podman: SandboxAvailability = { available: true, kind: "podman", selinuxEnforcing: true };
  expect(krunAvailability(podman, true)).toEqual({ available: true, kind: "podman-krun", selinuxEnforcing: true });
  expect(krunAvailability(podman, false)).toEqual({ available: false, why: "no-kvm" });
  expect(krunAvailability({ available: false, why: "podman-not-rootless" }, true)).toEqual({ available: false, why: "podman-not-rootless" });

  const device = join(scratch, "kvm");
  writeFileSync(device, "");
  expect(opensReadWrite(device)).toBe(true);
  chmodSync(device, 0o444);
  expect(opensReadWrite(device)).toBe(process.getuid?.() === 0);
  expect(opensReadWrite(join(scratch, "no-such-kvm"))).toBe(false);

  const rootless = JSON.stringify({ host: { security: { rootless: true } }, store: { graphRoot: "/podman/storage", runRoot: "/run/podman" } });
  chmodSync(device, 0o644);
  const krun = PodmanKrun.of({ program: "/fake/bin/podman", selinuxEnforce: "/nonexistent" }, { info: rootless, selinuxEnforcing: false }, device);
  expect(krun.availability()).toEqual({ available: true, kind: "podman-krun", selinuxEnforcing: false });
  expect(krun.storage).toEqual(["/podman/storage", "/run/podman"]);
});

test("a light VM's memory, its image's variables and Podman's lists of pods are read for what the sandboxes need of them", () => {
  expect([mebibytesOf("3G"), mebibytesOf("512m"), mebibytesOf("2g")]).toEqual([3072, 512, 2048]);
  expect(() => mebibytesOf("3GB")).toThrow("not a memory size");
  expect(imageEnvironmentIn(JSON.stringify([{ Config: { Env: ["PATH=/a:/b", "OPTS=x=y", "BROKEN", 7] } }]))).toEqual({ PATH: "/a:/b", OPTS: "x=y" });
  expect(imageEnvironmentIn("not json")).toEqual({});
  const pods = JSON.stringify([{ Name: "ours-pod", Labels: { "mirador.pod-host": "abc" } }, { Name: "theirs-pod", Labels: { "mirador.pod-host": "def" } }, { Name: "plain", Labels: null }]);
  expect(podsLabelled(pods, "mirador.pod-host", "abc")).toEqual(["ours-pod"]);
  const listed = JSON.stringify([{ Names: ["0123abcd-infra"], Labels: { "mirador.pod-host": "abc" } }, { Names: ["mirador-vm"], Labels: { "mirador.host": "abc" } }]);
  expect(containersLabelled(listed, "mirador.host", "abc")).toEqual(["mirador-vm"]);
});
