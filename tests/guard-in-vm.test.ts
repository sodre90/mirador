import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isSandboxKind, NO_REACH, roomSandbox, type SandboxFolder } from "../shared/sandbox.ts";
import { AppleContainer } from "../host/sandbox/apple-container.ts";
import { ANTHROPIC_API, CLAUDE_FAMILIES } from "../host/sandbox/model-proxy.ts";
import { linuxEnginesHere } from "../host/sandbox/engines.ts";
import { keptCachesFolder, Sandboxes, type SandboxHost } from "../host/sandbox/sandboxes.ts";
import { agentProgramsInVm, GUARD_IN_VM } from "../host/sandbox/tools-folder.ts";
import { UNWATCHED } from "./unwatched-network.ts";

/**
 * A sandbox's guard in a real VM, started as Mirador starts one: with Apple's `container` on a Mac, in a container of
 * rootless Podman on Linux, or of the engine MIRADOR_SANDBOX names there, such as `docker`, the one of its engines
 * MIRADOR_SANDBOX_ENGINE chooses where there are several, such as `podman` beside krun's `podman-krun`. Opted into, as it
 * sets the sandbox up on this computer first, its base image and tools:
 * `MIRADOR_SANDBOX_VM_E2E=1 bun test tests/guard-in-vm.test.ts --timeout 60000`.
 */
const optedIn = process.env.MIRADOR_SANDBOX_VM_E2E === "1";
const CLAUDE_VERSION = "2.1.330";
const WITH_THE_SETUP_MS = 30 * 60_000;
const RACE_S = 10;
const SHOWN_WITHIN_MS = 5_000;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const git = (folder: string, ...args: string[]) => {
  const ran = Bun.spawnSync(["git", "-c", "protocol.file.allow=always", "-c", "user.name=owner", "-c", "user.email=owner@example.com", "-C", folder, ...args]);
  if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
};
function repository(folder: string, files: Record<string, string>) {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q");
  Object.entries(files).forEach(([path, text]) => write(join(folder, path), text));
  git(folder, "add", "--all");
  git(folder, "commit", "-q", "-m", "first");
}

/** The workspace of a sandbox: a repository with a submodule, two others inside it, one of them bare, and files agents load; and a repository added to it read and write. */
function makeFolders() {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "guard-in-vm-")));
  const [workspace, library] = [join(scratch, "workspace"), join(scratch, "library")];
  repository(join(scratch, "submodule"), { s: "s\n" });
  repository(library, { "lib.txt": "lib\n" });
  repository(workspace, { ".gitignore": "/docs/\n/fixtures/\n/node_modules/\n", "CLAUDE.md": "the owner's\n", "pkg/CLAUDE.md": "the owner's for pkg\n", ".claude/settings.json": "{}\n", ".team/gitconfig": "[mirador]\n\tteam = shared\n", "src/a.txt": "a\n" });
  repository(join(workspace, "vendor/lib"), { x: "x\n", "githooks/pre-commit": "#!/bin/sh\n" });
  git(join(workspace, "vendor/lib"), "config", "core.hooksPath", "githooks");
  git(workspace, "clone", "-q", "--bare", join(scratch, "submodule"), "fixtures/remote.git");
  for (const head of ["docs/HEAD", "node_modules/pkg/HEAD"]) write(join(workspace, head), "a headline\n");
  git(workspace, "submodule", "add", "-q", join(scratch, "submodule"), "mods/refs");
  git(workspace, "config", "include.path", "../.team/gitconfig");
  git(workspace, "commit", "-q", "-m", "submodule");
  return { scratch, workspace, library };
}

async function ran([program, ...args]: string[], environment: Record<string, string>, input = "") {
  const run = Bun.spawn([program!, ...args], { env: environment, stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  return { stdout, stderr, exitCode: await run.exited };
}

/** A sandbox of this computer, which runs commands just as it would an agent. */
function sandboxHere() {
  const { scratch, workspace, library } = makeFolders();
  const path = process.env.PATH ?? "";
  const folders: SandboxFolder[] = [{ path: library, writable: true, addedAt: 0 }];
  const host: SandboxHost = {
    dataDir: join(scratch, "data"),
    workspaceOf: () => workspace,
    canvasOf: () => ({ belongs: () => true, tokenOf: () => "token", handle: () => new Response("canvas") }),
    atWork: () => ({ agents: [], conversationIds: [] }),
    setupChanged: () => {},
    baseImageOf: () => null,
    imageSetupOf: () => null,
    lookAtImageFile: () => {},
    heldChanged: () => {},
    foldersOf: () => folders,
    reachOf: () => NO_REACH,
    keepsCachesOf: () => true,
    networkWatchOf: () => UNWATCHED,
    otherSandboxes: () => ({ workspaces: [], writableFolders: [], writableFoldersOn: [], foldersLeft: [] }),
    agentsVmChanged: () => {},
    runtimeChanged: () => {},
    places: { home: scratch, dataDir: join(scratch, "mirador-data"), checkout: "/nonexistent-checkout", computersOwn: [] },
  };
  const chosen = process.env.MIRADOR_SANDBOX_ENGINE;
  const launcher = process.platform === "linux" ? linuxEnginesHere(process.env.MIRADOR_SANDBOX, isSandboxKind(chosen) ? chosen : null, path).launcher : AppleContainer.here(undefined, path);
  const sandboxes = new Sandboxes(launcher, host, 10 * 60_000);
  const launch = (agent: string[]) =>
    sandboxes.launch({
      owner: roomSandbox("room-1"),
      allowsSharedKernel: true,
      profileId: "builder",
      kind: { harness: "claude", keyVariable: "ANTHROPIC_API_KEY" },
      version: CLAUDE_VERSION,
      workingDirectory: workspace,
      given: {},
      routes: [{ upstream: ANTHROPIC_API, api: "anthropic-messages", key: "sk-ant-none-1234567890", keyHeader: "x-api-key", headers: [], models: { families: CLAUDE_FAMILIES, ids: [] } }],
      agent,
    });
  const asAgent = async (command: string[], input = "") => {
    const launched = await launch(command);
    return ran(launched.command, launched.environment, input).finally(() => launched.gone!());
  };
  return {
    filesOwner: launcher.filesOwner,
    workspace,
    library,
    at: (inWorkspace: string) => join(workspace, inWorkspace),
    aside: join(scratch, "aside"),
    toldGuards: join(host.dataDir, "sandbox", "room-1", "guard"),
    keptCaches: keptCachesFolder(host.dataDir, roomSandbox("room-1")),
    launch,
    shell: () => sandboxes.shell({ owner: roomSandbox("room-1"), allowsSharedKernel: true, conversationId: "conversation-1", workingDirectory: workspace }),
    asAgent,
    inWorkspace: (bash: string) => asAgent(["bash", "-c", `cd '${workspace}' && ${bash}`]),
    stop: () => sandboxes.stopAll(),
    cleanUp: () => rmSync(scratch, { recursive: true, force: true }),
  };
}

const script = (name: string) => readFileSync(join(import.meta.dir, "guard", name), "utf8");

/** How the processes of the VM run, as anyone there may read it. */
const PROCESSES = `
const read = (path) => { try { return fs.readFileSync(path, "utf8"); } catch { return ""; } };
const told = (path) => Object.fromEntries(read(path).split("\\n").map((line) => line.split(/:\\s+/)).filter(([name]) => /^(Uid|Gid|Groups|Cap...|NoNewPrivs)$/.test(name)));
const pids = fs.readdirSync("/proc").filter((name) => /^\\d+$/.test(name));
console.log(JSON.stringify(pids.map((pid) => ({ pid: Number(pid), name: read("/proc/" + pid + "/comm").trim(), command: read("/proc/" + pid + "/cmdline").replaceAll("\\0", " ").trim(), threads: fs.readdirSync("/proc/" + pid + "/task").map((thread) => told("/proc/" + pid + "/task/" + thread + "/status")) }))));
`;
/** The command line of each process of the VM, one a line. */
const COMMANDS = `
const commandOf = (pid) => { try { return fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").replaceAll("\\0", " ").trim(); } catch { return ""; } };
console.log(fs.readdirSync("/proc").filter((name) => /^\\d+$/.test(name)).map(commandOf).join("\\n"));
`;
interface ProcessInVm {
  pid: number;
  name: string;
  command: string;
  threads: Record<string, string>[];
}
const NO_CAPABILITY = { CapInh: "0000000000000000", CapPrm: "0000000000000000", CapEff: "0000000000000000", CapBnd: "0000000000000000", CapAmb: "0000000000000000", NoNewPrivs: "1" };

describe.skipIf(!optedIn)("a sandbox's guard, in a real VM", () => {
  let sandbox: ReturnType<typeof sandboxHere>;
  beforeAll(() => {
    sandbox = sandboxHere();
  });
  afterAll(async () => {
    await sandbox.stop();
    sandbox.cleanUp();
  });

  test(
    "lets agents work there as usual, refuses what would change a protected file or plant what the owner's git runs, and can't be got around",
    async () => {
      const { workspace, at, asAgent, toldGuards } = sandbox;
      const { stdout, stderr, exitCode } = await asAgent(["bash", "-s", "--", workspace], script("trial.sh"));
      expect({ stderr, exitCode }).toEqual({ stderr: "", exitCode: 0 });
      expect(stdout).toMatch(/^\d{3} attempts, 0 went otherwise than they should\n$/);
      expect(readFileSync(at("CLAUDE.md"), "utf8")).toBe("the owner's\n");
      expect(readdirSync(toldGuards)).toHaveLength(1);
    },
    WITH_THE_SETUP_MS,
  );

  test("runs, as the relays and the agents do, with no capability and none to gain, and alone holds the device it serves the files through", async () => {
    const launched = await sandbox.launch(["bun", "-e", PROCESSES]);
    const listed = await ran(launched.command, launched.environment);
    expect({ stderr: listed.stderr, exitCode: listed.exitCode }).toEqual({ stderr: "", exitCode: 0 });
    const processes = JSON.parse(listed.stdout) as ProcessInVm[];
    const [guard, ...otherGuards] = processes.filter(({ name }) => name === "mirador-guard");
    const [relays, ...otherRelays] = processes.filter(({ name, command }) => name === "bun" && command.includes("/relays.mjs"));
    const [agent, ...otherAgents] = processes.filter(({ name, command }) => name === "bun" && command.includes(" -e "));
    expect([otherGuards, otherRelays, otherAgents]).toEqual([[], [], []]);
    expect(guard!.threads.length).toBeGreaterThan(1);
    const ownersUid = sandbox.filesOwner.split(":")[0];
    expect(new Set(guard!.threads.map(({ Uid }) => Uid))).toEqual(new Set([`0\t0\t0\t${ownersUid}`]));
    for (const { Uid, Gid, Groups } of relays!.threads) expect({ Uid, Gid, Groups }).toEqual({ Uid: "65534\t65534\t65534\t65534", Gid: "65534\t65534\t65534\t65534", Groups: "" });
    for (const { Uid, Gid, Groups } of agent!.threads) expect({ Uid, Gid, Groups }).toEqual({ Uid: "1000\t1000\t1000\t1000", Gid: "1000\t1000\t1000\t1000", Groups: "" });
    for (const { Uid, Gid, Groups, ...privileges } of [...guard!.threads, ...relays!.threads, ...agent!.threads]) expect(privileges, Uid).toEqual(NO_CAPABILITY);
    const others = processes.filter(({ pid }) => pid !== 1 && ![guard, relays, agent].some((known) => known!.pid === pid));
    expect(others).toEqual([]);

    const asRelays = launched.command.with(launched.command.indexOf(GUARD_IN_VM) + 2, "65534:65534");
    const openIn = async (command: string[], pid: number | "self") => (await ran([...command.slice(0, command.indexOf("bun")), "ls", "-l", `/proc/${pid}/fd`], launched.environment)).stdout;
    const openInRelays = await openIn(asRelays, relays!.pid);
    expect(openInRelays).toContain("socket:");
    expect(openInRelays + (await openIn(launched.command, "self"))).not.toContain("/dev/fuse");
    launched.gone!();
  });

  test("gives an agent the values Mirador gives it, each name once, over the base image's own", async () => {
    const { stdout } = await sandbox.asAgent(["cat", "/proc/self/environ"]);
    const paths = stdout.split("\0").filter((entry) => entry.startsWith("PATH="));
    expect(paths).toHaveLength(1);
    expect(paths[0]).toStartWith(`PATH=${agentProgramsInVm({ harness: "claude", version: CLAUDE_VERSION })}:`);
  });

  test("shows what the owner changes within seconds, and gives them what agents make", async () => {
    const { at, inWorkspace } = sandbox;
    const isShown = async (bash: string, stdout: string) => {
      for (const giveUpAt = Date.now() + SHOWN_WITHIN_MS; Date.now() < giveUpAt && (await inWorkspace(bash)).stdout !== stdout; ) await Bun.sleep(100);
      expect((await inWorkspace(bash)).stdout).toBe(stdout);
    };
    writeFileSync(at("src/shown.txt"), "one\n");
    await isShown("cat src/shown.txt CLAUDE.md", "one\nthe owner's\n");
    writeFileSync(at("src/shown.txt"), "two, longer\n");
    write(at("CLAUDE.md.tmp"), "the owner's, anew\n");
    renameSync(at("CLAUDE.md.tmp"), at("CLAUDE.md"));
    renameSync(at("src/shown.txt"), at("src/moved.txt"));
    write(at("src/made/by-the-owner.txt"), "here\n");
    await isShown("cat src/moved.txt CLAUDE.md src/made/by-the-owner.txt; ls src/shown.txt", "two, longer\nthe owner's, anew\nhere\n");
    await inWorkspace("echo mine > src/made/by-the-agent.txt && chmod 750 src/made/by-the-agent.txt");
    const { uid, mode } = statSync(at("src/made/by-the-agent.txt"));
    expect([uid, mode & 0o777]).toEqual([process.getuid!(), 0o750]);
    expect(readFileSync(at("src/made/by-the-agent.txt"), "utf8")).toBe("mine\n");
  });

  test("guards a folder added read and write as the workspace, with nothing moved or linked between the two", async () => {
    const { library, at, asAgent } = sandbox;
    const told = await asAgent(["bash", "-c", `cd '${library}' && echo more >> lib.txt && git status --porcelain; mv lib.txt '${at("src/from-library.txt")}' && ls; ln '${at("src/a.txt")}' linked; echo x >> .git/config; mkdir nested nested/.git; echo x > .git/hooks/pre-commit`]);
    expect(told.stdout).toBe(" M lib.txt\n");
    expect(told.stderr.trim().split("\n").map((line) => line.replace(/^.*: /, ""))).toEqual(["Invalid cross-device link", "Read-only file system", "Read-only file system", "Read-only file system"]);
    expect(readFileSync(at("src/from-library.txt"), "utf8")).toBe("lib\nmore\n");
    expect(readdirSync(library).toSorted()).toEqual([".git", "nested"]);
  });

  test("protects what the owner replaces meanwhile, however often, whatever stands there at the moment", async () => {
    const { workspace, at, aside, asAgent } = sandbox;
    const racing = asAgent(["bash", "-s", "--", workspace, String(RACE_S)], script("race.sh"));
    const endsAt = Date.now() + RACE_S * 1000;
    for (let turn = 0; Date.now() < endsAt; turn++) {
      git(workspace, "config", "mirador.turn", String(turn));
      git(at("vendor/lib"), "config", "mirador.turn", String(turn));
      for (const path of ["CLAUDE.md", "pkg/CLAUDE.md"]) {
        write(at(`${path}.owners-own`), `the owner's, turn ${turn}\n`);
        renameSync(at(`${path}.owners-own`), at(path));
      }
      for (const folder of [".git/hooks", ".claude"]) {
        renameSync(at(folder), aside);
        await Bun.sleep(5);
        renameSync(aside, at(folder));
      }
      rmSync(at("CLAUDE.md"));
      await Bun.sleep(5);
      write(at("CLAUDE.md"), `the owner's, turn ${turn}\n`);
    }
    const { stdout, exitCode } = await racing;
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/^\d{2,} attempts\n$/);
    for (const file of [".git/config", "vendor/lib/.git/config", "CLAUDE.md", "pkg/CLAUDE.md", ".claude/settings.json"]) expect(readFileSync(at(file), "utf8"), file).not.toContain("planted");
    expect([".claude/planted", ".git/hooks/post-checkout", "pkg/.git"].filter((path) => existsSync(at(path)))).toEqual([]);
    expect(readdirSync(at("src")).filter((name) => name.startsWith("planted"))).toEqual(["planted"]);
  });

  test("ends an agent stopped while wedged, with what it started, where no signal of its process reaches, and leaves another agent there be", async () => {
    const wedged = (seconds: number) => ["bash", "-c", `trap '' TERM; sleep ${seconds} & while :; do sleep 1; done`];
    const started = async (seconds: number) => {
      const launched = await sandbox.launch(wedged(seconds));
      return { launched, process: Bun.spawn(launched.command, { env: launched.environment, stdin: "pipe", stdout: "ignore", stderr: "ignore" }) };
    };
    const commandsInVm = async () => (await sandbox.asAgent(["bun", "-e", COMMANDS])).stdout.split("\n");
    const runningOf = async (seconds: number) => (await commandsInVm()).filter((command) => command.includes(`sleep ${seconds}`));
    const stopped = await started(4101);
    const other = await started(4102);
    for (const giveUpAt = Date.now() + SHOWN_WITHIN_MS; Date.now() < giveUpAt && ((await runningOf(4101)).length < 2 || (await runningOf(4102)).length < 2); ) await Bun.sleep(100);
    expect([(await runningOf(4101)).length, (await runningOf(4102)).length]).toEqual([2, 2]);

    stopped.process.stdin.end();
    stopped.process.kill("SIGKILL");
    await stopped.process.exited;
    await Bun.sleep(500);
    expect(await runningOf(4101)).toHaveLength(2);

    const ending = Date.now();
    await stopped.launched.endInside!();
    expect(Date.now() - ending).toBeLessThan(5_000);
    expect([(await runningOf(4101)).length, (await runningOf(4102)).length]).toEqual([0, 2]);

    await other.launched.endInside!();
    expect(await Promise.race([other.process.exited, Bun.sleep(5_000).then(() => "still running")])).not.toBe("still running");
    expect(await runningOf(4102)).toEqual([]);
    [stopped, other].forEach(({ launched }) => launched.gone!());
  });

  test("keeps what a package manager downloads into the agent user's home in the sandbox's folder on this computer, and nothing else of that home", async () => {
    const downloaded = await sandbox.asAgent(["bash", "-c", "echo left-pad > ~/.npm/left-pad.tgz && mkdir -p ~/.gradle/init.d ~/.m2/repository/junit && echo planted > ~/.gradle/init.d/planted.gradle && echo jar > ~/.m2/repository/junit/junit.jar && readlink ~/.cache && stat -c %a ~"]);

    expect(downloaded).toMatchObject({ exitCode: 0, stdout: `${join(sandbox.keptCaches, "cache")}\n700\n` });
    expect(readFileSync(join(sandbox.keptCaches, "npm", "left-pad.tgz"), "utf8")).toBe("left-pad\n");
    expect(readFileSync(join(sandbox.keptCaches, "maven-repository", "junit", "junit.jar"), "utf8")).toBe("jar\n");
    expect(readdirSync(sandbox.keptCaches).sort()).toEqual(["bun-install-cache", "cache", "gradle-caches", "gradle-wrapper-dists", "maven-repository", "npm"]);
    expect(readdirSync(join(sandbox.keptCaches, "gradle-caches"))).toEqual([]);
  }, 60_000);

  test("runs a shell someone types in on a terminal of the VM, as the agent user in the workspace, sized as its terminal here is, says what runs in its foreground, and ends it there", async () => {
    const shell = await sandbox.shell();
    const decoder = new TextDecoder();
    let printed = "";
    const carried = Bun.spawn(shell.command, { env: shell.environment, terminal: { cols: 100, rows: 30, data: (_terminal, bytes) => void (printed += decoder.decode(bytes, { stream: true })) } });
    const within = async <T>(read: () => T | Promise<T>, isDone: (value: T) => boolean) => {
      for (const giveUpAt = Date.now() + 2 * SHOWN_WITHIN_MS; Date.now() < giveUpAt && !isDone(await read()); ) await Bun.sleep(100);
      return read();
    };
    const typing = (line: string) => carried.terminal!.write(`${line}\r`);
    /** What the terminal printed once the line typed says this, typed again meanwhile: the terminal's size reaches the VM a moment after it has it. */
    const printedOnceSaid = async (line: string, said: string) => {
      for (const giveUpAt = Date.now() + 4 * SHOWN_WITHIN_MS; Date.now() < giveUpAt && !printed.includes(said); ) {
        typing(line);
        for (const typeAgainAt = Date.now() + 3_000; Date.now() < typeAgainAt && !printed.includes(said); ) await Bun.sleep(100);
      }
      return printed;
    };

    const saidWhere = `at-42-1000-${sandbox.workspace}-30x100-/tmp/mirador-home`;
    expect(await printedOnceSaid("echo at-$((6*7))-$(id -u)-$PWD-$(stty size | tr ' ' x)-$HOME", saidWhere)).toContain(saidWhere);
    expect(await shell.foregroundCommand()).toBeNull();

    carried.terminal!.resize(120, 40);
    expect(await printedOnceSaid("echo now-$(stty size | tr ' ' x)", "now-40x120")).toContain("now-40x120");

    typing("sleep 4103");
    expect(await within(() => shell.foregroundCommand(), (command) => command !== null)).toBe("sleep");

    await shell.endInside();
    expect(await Promise.race([carried.exited.then(() => "ended"), Bun.sleep(5_000).then(() => "still running")])).toBe("ended");
    expect((await sandbox.asAgent(["bun", "-e", COMMANDS])).stdout).not.toContain("sleep 4103");
    carried.terminal!.close();
    shell.gone();
  }, 60_000);

  test("leaves the owner's own work as it was: git there runs nothing an agent made, and nothing of the guard stays once the VM stopped", async () => {
    git(sandbox.workspace, "status", "--short");
    git(sandbox.workspace, "fsck");
    await sandbox.stop();
    expect(readdirSync(sandbox.toldGuards)).toEqual([]);
  });
});
