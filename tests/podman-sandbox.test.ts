import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NO_REACH, roomSandbox, type ImageSetup, type SandboxAvailability, type SandboxNotReadyWhy, type SandboxSetup } from "../shared/sandbox.ts";
import { KEY_PLACEHOLDER } from "../host/sandbox/agent-environment.ts";
import { BASE_IMAGE_NAME } from "../host/sandbox/image.ts";
import { ANTHROPIC_API, CLAUDE_FAMILIES } from "../host/sandbox/model-proxy.ts";
import { linuxEnginesHere } from "../host/sandbox/engines.ts";
import { computersOwnOnLinux, containersLabelled, imageNamesIn, othersContainersIn, Podman, writableSourcesIn } from "../host/sandbox/podman.ts";
import { Sandboxes, type AgentInSandbox, type SandboxHost } from "../host/sandbox/sandboxes.ts";
import { BUN_IN_VM, GUARD_IN_VM, toolsFolderOf } from "../host/sandbox/tools-folder.ts";
import { imageOfRun, isBaseCheck } from "./fake-container-cli.ts";
import { DEBIAN_IMAGE, FakePodmanCli } from "./fake-podman-cli.ts";
import { guardedIn, mountsOfRun } from "./guard-told.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";
import { UNWATCHED } from "./unwatched-network.ts";

const scratch = mkdtempSync(join(tmpdir(), "podman-sandbox-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const KEY = "sk-ant-the-profiles-own-key-5678";
const PLAIN: SandboxAvailability = { available: true, kind: "podman", selinuxEnforcing: false };
const IDLE_STOP_MS = 30;
const runsShellScripts = process.platform !== "win32";

function repository() {
  const folder = join(scratch, `workspace-${crypto.randomUUID()}`);
  mkdirSync(folder);
  Bun.spawnSync(["git", "init", "-q", folder]);
  return realpathSync.native(folder);
}

function hostFor(workspace: string, baseImage: string | null = null, imageSetup: ImageSetup | null = null) {
  const setups: SandboxSetup[] = [];
  const host: SandboxHost = {
    dataDir: join(scratch, `data-${crypto.randomUUID()}`),
    workspaceOf: () => workspace,
    canvasOf: () => ({ belongs: () => true, tokenOf: () => "token", handle: () => new Response("canvas") }),
    atWork: () => ({ agents: ["builder"], conversationIds: [] }),
    setupChanged: (_, setup) => setups.push(setup),
    baseImageOf: () => baseImage,
    imageSetupOf: () => imageSetup,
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
  return { host, setups };
}

const agentIn = (workspace: string, changes: Partial<AgentInSandbox> = {}): AgentInSandbox => ({
  owner: roomSandbox("room-1"),
  allowsSharedKernel: true,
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
const until = async (holds: () => boolean) => {
  for (const started = Date.now(); Date.now() - started < 5_000 && !holds(); ) await Bun.sleep(5);
};
const valuesAfter = (args: string[], flag: string) => args.flatMap((arg, index) => (args[index - 1] === flag ? [arg] : []));
const mountedAt = (run: string[], target: string) => mountsOfRun(run).find((mount) => mount.target === target)!.source;
const modeOf = (path: string) => statSync(path).mode & 0o777;

describe("a room's sandbox on rootless Podman", () => {
  test.skipIf(!RUNS_SANDBOXES)("starts as a root that is nobody on this computer and may only guard the workspace, and its agents as the agent user, who is this computer's user there, with no capability nor any to gain, no network, limits, and a capped log; the key is nowhere in it", async () => {
    const workspace = repository();
    const { host, setups } = hostFor(workspace);
    const cli = new FakePodmanCli();
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), host, IDLE_STOP_MS);

    const launched = await sandboxes.launch(agentIn(workspace));

    const [run] = cli.callsOf("run");
    expect(cli.calls.find((args) => args.includes("run"))![0]).toBe("run");
    expect(run).toEqual(expect.arrayContaining(["--detach", "--rm", "--init"]));
    expect(valueAfter(run!, "--userns")).toBe("keep-id:uid=1000,gid=1000");
    expect(valueAfter(run!, "--user")).toBe("0:0");
    expect(valueAfter(run!, "--cap-drop")).toBe("all");
    expect(valueAfter(run!, "--cap-add")).toBe("SYS_ADMIN,DAC_OVERRIDE,FOWNER,SETUID,SETGID,SETPCAP");
    expect(valuesAfter(run!, "--device")).toEqual(["/dev/fuse"]);
    expect(valuesAfter(run!, "--security-opt")).toEqual(["no-new-privileges", "label=disable"]);
    expect(valueAfter(run!, "--network")).toBe("none");
    expect(run).toContain("--http-proxy=false");
    expect([valueAfter(run!, "--memory"), valueAfter(run!, "--memory-swap"), valueAfter(run!, "--cpus"), valueAfter(run!, "--pids-limit")]).toEqual(["3G", "3G", "4", "4096"]);
    expect([valueAfter(run!, "--log-driver"), valueAfter(run!, "--log-opt")]).toEqual(["k8s-file", "max-size=1mb"]);
    expect(valuesAfter(run!, "--label")).toContain("mirador.owner=room:room-1");
    const mounts = mountsOfRun(run!);
    expect(mounts.filter(({ source }) => source === workspace || source.startsWith(`${workspace}/`))).toEqual([{ source: workspace, target: "/mirador/raw/0", readOnly: false }]);
    expect(guardedIn(mounts)).toEqual([{ folder: workspace, parts: { files: [], folders: [], onTheWay: [], gitFolders: [".git"] } }]);
    expect(mounts).toContainEqual({ source: toolsFolderOf(host.dataDir), target: "/opt/mirador", readOnly: true });
    expect(run!.slice(run!.indexOf("--entrypoint"))).toEqual([
      "--entrypoint",
      JSON.stringify([GUARD_IN_VM]),
      expect.stringMatching(new RegExp(`^${BASE_IMAGE_NAME}:[0-9a-f]{10}$`)),
      "/mirador/guard/folders",
      "1000:1000",
      "1000:1000",
      "/run/mirador",
      "--",
      BUN_IN_VM,
      "/mirador/sandbox/relays.mjs",
      "7701=/run/mirador/canvas.sock",
      "7702=/run/mirador/model.sock",
      "7703=/run/mirador/network.sock",
    ]);
    const sockets = ["canvas", "model", "network"].map((name) => mountedAt(run!, `/run/mirador/${name}.sock`));
    expect(sockets.map(modeOf)).toEqual([0o600, 0o600, 0o600]);
    expect(modeOf(dirname(sockets[0]!))).toBe(0o700);
    expect(new Set(sockets.map(dirname)).size).toBe(1);

    const [program, ...exec] = launched.command;
    expect(program).toBe(cli.program);
    expect(exec.slice(0, 6)).toEqual(["exec", "-i", "--user", "0:0", "-w", workspace]);
    expect(exec.slice(-6)).toEqual([GUARD_IN_VM, "as", "1000:1000", "--", ...agentIn(workspace).agent]);
    expect(exec).toContain("HOME=/tmp/mirador-home");
    expect(exec).toContain("XDG_RUNTIME_DIR=/run/user/given");
    expect(exec).toContain("DEPLOY_TARGET");
    expect(exec.join(" ")).not.toContain("staging");
    expect(launched.environment).toMatchObject({ ANTHROPIC_API_KEY: KEY_PLACEHOLDER, DEPLOY_TARGET: "staging", HOME: process.env.HOME });
    expect(JSON.stringify([cli.calls, launched.command, launched.environment])).not.toContain(KEY);

    expect(setups.map(({ stage }) => stage)).toEqual(["starting-service", "building-image", ...Array.from({ length: 8 }, () => "building-image" as const), "installing-tool", "installing-tool", "installing-tool", "installing-tool", "ready"]);
    expect(setups.flatMap(({ step }) => (step ? [`${step.at}/${step.of}`] : []))).toEqual(["1/8", "2/8", "3/8", "4/8", "5/8", "6/8", "7/8", "8/8"]);
    expect(cli.callsOf("build")[0]).toContain("--layers=false");
    expect(cli.callsOf("build")[0]).not.toContain("--platform");
    for (const install of cli.ranOnce) expect(install).toEqual(expect.arrayContaining(["--rm", "--user", "0:0", "--security-opt", "label=disable"]));
    expect(cli.ranOnce.map((install) => install[install.indexOf("--entrypoint") + 2])).toEqual(["docker.io/library/alpine:3.22", "docker.io/library/node:22-bookworm-slim", "docker.io/library/node:22-bookworm-slim", "docker.io/library/node:22-bookworm-slim"]);

    launched.gone!();
    await until(() => !existsSync(dirname(sockets[0]!)));
    expect(cli.containers.size).toBe(0);
    expect(cli.callsOf("rm").at(-1)).toEqual(["rm", "--force", "--ignore", "--time", "5", run![run!.indexOf("--name") + 1]!]);
    expect(existsSync(dirname(sockets[0]!))).toBe(false);
    await sandboxes.stopAll();
  });

  test("never lets a value the room gives its agent steer Podman on this computer: Podman's own variables reach the container on the command line, and Podman sees only this computer's", async () => {
    const workspace = repository();
    const cli = new FakePodmanCli();
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), hostFor(workspace).host, IDLE_STOP_MS);
    const steering = {
      CONTAINER_HOST: "ssh://elsewhere.example/run/podman/podman.sock",
      CONTAINERS_CONF: "/tmp/given/containers.conf",
      _CONTAINERS_USERNS_CONFIGURED: "done",
      STORAGE_DRIVER: "vfs",
      REGISTRIES_CONFIG_PATH: "/tmp/given/registries.conf",
      PODMAN_USERNS: "host",
    };
    const unsetHere = Object.keys(steering).filter((name) => process.env[name] === undefined);

    const launched = await sandboxes.launch(agentIn(workspace, { given: { ...agentIn(workspace).given, ...steering } }));

    const exec = launched.command.slice(1);
    Object.entries(steering).forEach(([name, value]) => expect(exec).toContain(`${name}=${value}`));
    unsetHere.forEach((name) => expect(launched.environment[name]).toBeUndefined());
    expect(launched.environment.DEPLOY_TARGET).toBe("staging");
    launched.gone!();
    await sandboxes.stopAll();
  });

  test("is never a plain container sharing this computer's kernel for a room that did not allow it", async () => {
    const workspace = repository();
    const cli = new FakePodmanCli();
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), hostFor(workspace).host, IDLE_STOP_MS);

    await expect(sandboxes.launch(agentIn(workspace, { allowsSharedKernel: false }))).rejects.toMatchObject(notReady({ kind: "shared-kernel-not-allowed" }));

    expect(cli.calls).toEqual([]);
    await sandboxes.stopAll();
  });

  test("pulls an installer's image only where it isn't here, saying it fetches it, as Podman says nothing of how far", async () => {
    const workspace = repository();
    const { host, setups } = hostFor(workspace);
    const cli = new FakePodmanCli();
    cli.images.delete("docker.io/library/alpine:3.22");
    cli.registry.set("docker.io/library/alpine:3.22", "alpine-id");
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), host, IDLE_STOP_MS);

    (await sandboxes.launch(agentIn(workspace))).gone!();

    expect(cli.callsOf("pull")).toEqual([["pull", "--quiet", "docker.io/library/alpine:3.22"]]);
    expect(setups.filter(({ fetching }) => fetching).map(({ tool, fetching, percent }) => [tool, fetching, percent])).toEqual([[{ kind: "guard" }, "alpine:3.22", undefined]]);
    await sandboxes.stopAll();
  });

  test("builds the base image once, removes the image it builds on where the build pulled it and the bases of other recipes, and leaves every other image", async () => {
    const workspace = repository();
    const cli = new FakePodmanCli();
    cli.images.add(`localhost/${BASE_IMAGE_NAME}:0123456789`);
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), hostFor(workspace).host, IDLE_STOP_MS);

    (await sandboxes.launch(agentIn(workspace))).gone!();
    await sandboxes.stop(roomSandbox("room-1"));
    (await sandboxes.launch(agentIn(workspace))).gone!();

    expect(cli.callsOf("build")).toHaveLength(1);
    expect([...cli.images].filter((name) => !name.startsWith(`localhost/${BASE_IMAGE_NAME}:`))).toEqual(["docker.io/library/postgres:16", "docker.io/library/node:22-bookworm-slim", "docker.io/library/alpine:3.22"]);
    expect(cli.callsOf("image").filter(([, sub]) => sub === "rm")).toEqual([
      ["image", "rm", DEBIAN_IMAGE],
      ["image", "rm", `localhost/${BASE_IMAGE_NAME}:0123456789`],
    ]);
    await sandboxes.stopAll();
  });

  test.skipIf(!RUNS_SANDBOXES)("runs on the owner's own base image by its ID, pulled for this computer and checked as nobody with no network, and builds none", async () => {
    const workspace = repository();
    const { host, setups } = hostFor(workspace, "ghcr.io/team/dev:1");
    const cli = new FakePodmanCli();
    const id = "c".repeat(64);
    cli.registry.set("ghcr.io/team/dev:1", id);
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), host, IDLE_STOP_MS);

    (await sandboxes.launch(agentIn(workspace))).gone!();

    expect(cli.callsOf("pull")).toEqual([["pull", "--quiet", "ghcr.io/team/dev:1"]]);
    expect(cli.callsOf("build")).toEqual([]);
    const [run] = cli.callsOf("run");
    expect(run![run!.indexOf("--entrypoint") + 2]).toBe(id);
    const [check] = cli.ranOnce.filter(isBaseCheck);
    expect([imageOfRun(check!), valueAfter(check!, "--user"), valueAfter(check!, "--network")]).toEqual([id, "65534:65534", "none"]);
    expect(setups.flatMap(({ stage, image }) => (image ? [`${stage} ${image}`] : []))).toEqual(["pulling-image ghcr.io/team/dev:1", "checking-image ghcr.io/team/dev:1", "checking-image ghcr.io/team/dev:1"]);
    await sandboxes.stopAll();
  });

  test("keeps the image it builds on where it was there before", async () => {
    const workspace = repository();
    const cli = new FakePodmanCli();
    cli.images.add(DEBIAN_IMAGE);
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), hostFor(workspace).host, IDLE_STOP_MS);

    (await sandboxes.launch(agentIn(workspace))).gone!();

    expect(cli.images.has(DEBIAN_IMAGE)).toBe(true);
    await sandboxes.stopAll();
  });

  test("whose first process ends at start fails the agent's start at once, with the last it said", async () => {
    const workspace = repository();
    const cli = new FakePodmanCli();
    cli.endsAtStart = "starting relays\nError: listen EADDRINUSE 127.0.0.1:7701";
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), hostFor(workspace).host, IDLE_STOP_MS);
    const startedAt = Date.now();

    await expect(sandboxes.launch(agentIn(workspace))).rejects.toMatchObject(notReady({ kind: "could-not-start", cause: "Error: listen EADDRINUSE 127.0.0.1:7701" }));

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(cli.callsOf("exec")).toEqual([]);
    await sandboxes.stopAll();
  });

  test.skipIf(!RUNS_SANDBOXES)("builds the owner's setup on Mirador's base from its recipe alone, checks it and runs on it, and removes the owner's setup images of other recipes, but no other owner's", async () => {
    const workspace = repository();
    const { host } = hostFor(workspace, null, { setup: ["apt-get install -y openjdk-17-jdk"], env: { JAVA_HOME: "/usr/lib/jvm/java-17" } });
    const cli = new FakePodmanCli();
    const [before, others] = ["localhost/mirador-sandbox-setup:room-room-1-0123456789ab", "localhost/mirador-sandbox-setup:workspace-w1-0123456789ab"];
    [before, others].forEach((name) => cli.images.add(name));
    const sandboxes = new Sandboxes(new Podman(cli, PLAIN), host, IDLE_STOP_MS);

    (await sandboxes.launch(agentIn(workspace))).gone!();

    const setupBuild = cli.builds.at(-1)!;
    expect(setupBuild.recipe).toStartWith(`FROM ${BASE_IMAGE_NAME}:`);
    expect(setupBuild.recipe).toContain('RUN ["/bin/sh","-eux","-c","apt-get install -y openjdk-17-jdk"]');
    expect(setupBuild.context).toEqual([]);
    expect(cli.callsOf("build").at(-1)).toContain("--layers=false");
    const [run] = cli.callsOf("run");
    const image = run![run!.indexOf("--entrypoint") + 2]!;
    expect(image).toMatch(/^mirador-sandbox-setup:room-room-1-[0-9a-f]{12}$/);
    expect(cli.ranOnce.filter(isBaseCheck).map(imageOfRun)).toEqual([image]);
    await until(() => !cli.images.has(before));
    expect([...cli.images].filter((name) => name.includes("mirador-sandbox-setup:"))).toEqual([others, `localhost/${image}`]);
    await sandboxes.stopAll();
  });

  test("makes sure a stopped sandbox is gone, and says so where Podman still has it", async () => {
    const cli = new FakePodmanCli();
    const podman = new Podman(cli, PLAIN);
    cli.containers.set("mirador-stuck", {});
    cli.staying.add("mirador-stuck");
    await expect(podman.stop("mirador-stuck")).rejects.toThrow("did not stop");
    cli.staying.clear();
    await podman.stop("mirador-stuck");
    expect(cli.containers.size).toBe(0);
  });

  test("removes at start only the sandboxes this host left behind", async () => {
    const cli = new FakePodmanCli();
    cli.containers.set("mirador-ours", { "mirador.host": "abc", "mirador.owner": "room:r" });
    cli.containers.set("mirador-theirs", { "mirador.host": "def" });
    cli.containers.set("plex", {});

    await new Podman(cli, PLAIN).removeLeftovers("abc");

    expect([...cli.containers.keys()].toSorted()).toEqual(["mirador-theirs", "plex"]);
    expect(cli.callsOf("ps")[0]).toEqual(["ps", "--all", "--filter", "label=mirador.host=abc", "--format", "json"]);
  });

  test("runs a command as the agent user, reading its input, as held files are put back", async () => {
    const cli = new FakePodmanCli();
    cli.containers.set("mirador-vm", {});
    const ran = await new Podman(cli, PLAIN).runAsAgent("mirador-vm", "1000:1000", [process.execPath, "-e", "process.stdin.pipe(process.stdout)"], "held", 5_000);
    expect(ran).toEqual({ exitCode: 0, stdout: "held" });
    expect(cli.callsOf("exec")[0]!.slice(0, 9)).toEqual(["exec", "-i", "--user", "0:0", "mirador-vm", GUARD_IN_VM, "as", "1000:1000", "--"]);
  });

  test("runs nothing where Podman can't run sandboxes, and tells why", async () => {
    const cli = new FakePodmanCli();
    const podman = new Podman(cli, { available: false, why: "podman-not-rootless" });
    await expect(podman.prepare()).rejects.toMatchObject(notReady({ kind: "unavailable", why: "podman-not-rootless" }));
    await podman.removeLeftovers("abc");
    expect(cli.calls).toEqual([]);
    expect(linuxEnginesHere("off", null, "/usr/bin").launcher.availability()).toEqual({ available: false, why: "turned-off" });
    expect(linuxEnginesHere(join(scratch, "no-such-podman"), null, "/usr/bin").launcher.availability()).toEqual({ available: false, why: "no-linux-engine" });
  });

  test.skipIf(!runsShellScripts)("asks Podman only for its info, never for another runtime, and runs a plain container wherever Podman is rootless; Podman's storage is this computer's own", () => {
    const fakePodman = join(scratch, "podman");
    const asked = join(scratch, "podman-asked");
    const says = (rootless: boolean) =>
      writeFileSync(
        fakePodman,
        `#!/bin/sh\necho "$*" >> '${asked}'\necho '{"host":{"security":{"rootless":${rootless}}},"store":{"graphRoot":"/home/someone/.local/share/containers/storage","runRoot":"/run/user/1000/containers"}}'\n`,
      );
    says(true);
    chmodSync(fakePodman, 0o755);
    const podman = linuxEnginesHere(fakePodman, null, "/usr/bin");
    expect(podman.launcher.availability()).toMatchObject({ available: true, kind: "podman" });
    expect(podman.launcher.filesOwner).toBe("1000:1000");
    expect(podman.storage()).toEqual(["/home/someone/.local/share/containers/storage", "/run/user/1000/containers"]);
    expect(computersOwnOnLinux("/home/someone", podman.storage())).toEqual(["/home/someone/.config", "/home/someone/.local", "/home/someone/.local/share/containers/storage", "/run/user/1000/containers"]);
    const enforce = join(scratch, "selinux-enforce");
    writeFileSync(enforce, "1\n");
    expect(linuxEnginesHere(fakePodman, null, "/usr/bin", { selinuxEnforce: enforce }).launcher.availability()).toEqual({ available: true, kind: "podman", selinuxEnforcing: true });
    says(false);
    expect(linuxEnginesHere(fakePodman, null, "/usr/bin").launcher.availability()).toEqual({ available: false, why: "podman-not-rootless" });
    expect(readFileSync(asked, "utf8").trim().split("\n")).toEqual(["info --format json", "info --format json", "info --format json"]);
  });
});

test("Podman's lists are read for what the sandboxes need of them, and nothing else", () => {
  const listed = JSON.stringify([
    { Names: ["mirador-ours"], Labels: { "mirador.host": "abc" } },
    { Names: ["mirador-theirs"], Labels: { "mirador.host": "def" } },
    { Names: ["unlabelled"], Labels: null },
  ]);
  expect(containersLabelled(listed, "mirador.host", "abc")).toEqual(["mirador-ours"]);
  expect(containersLabelled("garbage", "mirador.host", "abc")).toEqual([]);
  expect(imageNamesIn(JSON.stringify([{ Names: ["localhost/a:1", "localhost/a:latest"] }, { Names: null }]))).toEqual(["localhost/a:1", "localhost/a:latest"]);
  expect(imageNamesIn("{}")).toEqual([]);
  expect(othersContainersIn(listed, "abc")).toEqual(["mirador-theirs"]);
  expect(othersContainersIn("garbage", "abc")).toEqual([]);
  const bind = (Source: string, Destination: string, RW: boolean) => ({ Type: "bind", Source, Destination, Driver: "", Mode: "", Options: ["nosuid", "nodev", "rbind"], RW, Propagation: "rprivate" });
  const inspected = JSON.stringify([
    { Name: "mirador-theirs", State: { Status: "running" }, Config: { Labels: { "mirador.host": "def" } }, Mounts: [bind("/home/me/docs", "/ro", false), bind("/home/me/project", "/workspace", true)] },
    { Name: "mounts-nothing", Mounts: null },
  ]);
  expect(writableSourcesIn(inspected)).toEqual(["/home/me/project"]);
  expect(writableSourcesIn("[]")).toEqual([]);
  expect(writableSourcesIn("")).toBeNull();
});
