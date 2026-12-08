/**
 * Stands in for Apple's `container` in e2e. It keeps its service, builder, images and VMs in state.json under
 * FAKE_CONTAINER_STATE and notes each call it gets in calls.log there, but the throwaway runs that install the sandbox's
 * tools, which it notes in installs.log. `exec` starts the agent "in" a VM by running
 * e2e/fake-acp-agent.ts on this computer, in the folder `-w` names, with only the values `-e` names, and runs the
 * script that puts held files back in a VM here, from host/sandbox/in-vm; what it runs ends with the VM. A throwaway
 * `run`, which installs a tool, installs nothing and succeeds. With FAKE_CONTAINER_BUILD_HELD_BY, the base image's build
 * stops after its second step until that file exists; with FAKE_CONTAINER_INSTALL_HELD_BY, so does Claude Code's install,
 * and with FAKE_CONTAINER_SETUP_HELD_BY, the build of an owner's setup before its commands.
 * A pull gets any image but one whose name has /missing in it, saying how far it got as `--progress plain` does; with
 * FAKE_CONTAINER_PULL_HELD_BY, one whose name has /dev: in it stops at 40% until that file exists, and with
 * FAKE_CONTAINER_UNPACK_HELD_BY, at 60% of its unpacking; with FAKE_CONTAINER_INSTALLER_PULL_HELD_BY, the pull of the
 * Node.js image tools are installed with stops at 40% too. The check of an owner's base image, noted in checks.log, finds
 * all the agents need but in one whose name has lacks-git in it; with FAKE_CONTAINER_CHECK_HELD_BY, that of one whose
 * name has slow-check in it waits for that file. Every image is a 50 MB download, and `system status` names no storage
 * folder, so the room an image takes on disk is that download.
 * `exec -it` runs the shell it names on this computer, on the terminal this program has, with only the values `-e`
 * names, and notes its process under the mark of its run, by which the script that says what runs in a shell's
 * terminal is answered here as `ps` tells it. While the file FAKE_CONTAINER_START_FAILS_BY names exists, no VM starts.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { mountsOfRun } from "../tests/guard-told.ts";

interface State {
  serviceRunning: boolean;
  builderRunning: boolean;
  images: string[];
  vms: Record<string, Record<string, string>>;
  /** What each VM mounts, by its name, as `container list` shows it. */
  mounts?: Record<string, { source: string; options: string[] }[]>;
}

const AGENT = join(import.meta.dirname, "fake-acp-agent.ts");
const DOWNLOAD_BYTES = 50_000_000;
const HELD_PLACES_IN_VM = "/mirador/sandbox/held-places.ts";
const HELD_PLACES_HERE = join(import.meta.dirname, "../host/sandbox/in-vm/held-places.ts");
const FOREGROUND_COMMAND_IN_VM = "/mirador/sandbox/foreground-command.ts";
/** Links a VM's home to its kept download caches, which this computer's own /tmp is not for: the call is noted, and nothing linked. */
const LINK_KEPT_CACHES_IN_VM = "/mirador/sandbox/link-kept-caches.ts";
const RUN_MARK = "MIRADOR_AGENT_RUN";
const shellPidFile = (mark: string) => join(stateFolder, `shell-${mark}.pid`);

const stateFolder = process.env.FAKE_CONTAINER_STATE!;
const statePath = join(stateFolder, "state.json");
const args = process.argv.slice(2);
const isThrowaway = args[0] === "run" && !args.includes("--detach");
const isAgentCheck = isThrowaway && args.join(" ").includes("mirador-agent-check");
const isCheck = (isThrowaway && args.join(" ").includes("mirador-base-check")) || isAgentCheck;
appendFileSync(join(stateFolder, isCheck ? "checks.log" : isThrowaway ? "installs.log" : "calls.log"), `${JSON.stringify(args)}\n`);

const read = (): State => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { serviceRunning: false, builderRunning: false, images: [], vms: {} });
const write = (state: State) => {
  writeFileSync(`${statePath}.${process.pid}`, JSON.stringify(state));
  renameSync(`${statePath}.${process.pid}`, statePath);
};
const change = (changing: (state: State) => void) => {
  const state = read();
  changing(state);
  write(state);
};
const valueAfter = (flag: string) => args[args.indexOf(flag) + 1]!;
const valuesAfter = (flag: string) => args.flatMap((arg, index) => (args[index - 1] === flag ? [arg] : []));
const mountsAsListed = () => mountsOfRun(args).map(({ source, readOnly }) => ({ source: `${source}/`, options: readOnly ? ["ro"] : [] }));

async function waitForFile(path: string | undefined) {
  while (path && !existsSync(path)) await Bun.sleep(100);
}

async function build() {
  const tag = valueAfter("-t");
  if (tag.startsWith("mirador-sandbox-setup:")) return buildSetup(tag, readFileSync(valueAfter("-f"), "utf8"));
  console.log("#1 [internal] load build definition from base.Containerfile");
  console.log("#5 [1/3] FROM docker.io/library/debian:bookworm-slim");
  console.log("#6 [2/3] RUN apt-get update");
  await waitForFile(process.env.FAKE_CONTAINER_BUILD_HELD_BY);
  console.log("#7 [3/3] RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} +");
  change((state) => state.images.push(tag));
}

/**
 * An owner's setup, built as its recipe says, which setup-builds.log keeps: each command said as `sh -x` says it, and a
 * package named no-such-… not found, as apt-get says, which fails the build.
 */
async function buildSetup(tag: string, recipe: string) {
  appendFileSync(join(stateFolder, "setup-builds.log"), `${JSON.stringify(recipe)}\n`);
  const runLine = /^RUN (.*)$/m.exec(recipe)?.[1];
  const commands = runLine ? (JSON.parse(runLine) as string[]).at(-1)!.split("\n") : [];
  console.log("#1 [internal] load build definition from Containerfile");
  console.log(`#5 [1/2] ${/^FROM .*$/m.exec(recipe)![0]}`);
  console.log("#6 [2/2] RUN /bin/sh -eux -c ...");
  await waitForFile(process.env.FAKE_CONTAINER_SETUP_HELD_BY);
  for (const command of commands) {
    console.log(`#6 0.21 + ${command}`);
    const missing = /install -y (no-such-\S+)/.exec(command)?.[1];
    if (missing) {
      console.log(`#6 0.48 E: Unable to locate package ${missing}`);
      console.error(`Error: failed to solve: process "/bin/sh -eux -c ..." did not complete successfully: exit code: 100`);
      process.exit(1);
    }
  }
  change((state) => state.images.push(tag));
}

/** A line as `--progress plain` says it: uncoloured, which console.error isn't where the run forces colour. */
const sayPlainly = (line: string) => process.stderr.write(`${line}\n`);

async function pull(name: string) {
  sayPlainly("[1/2] Fetching image [0s]");
  if (name.includes("/missing")) {
    console.error(`Error: HTTP request to ${name} failed with response: 404 Not Found`);
    process.exit(1);
  }
  sayPlainly("[1/2] Fetching image 40% (3 of 7 blobs, 16,4 MB/41,3 MB, 8,2 MB/s) [2s]");
  if (name.includes("/dev:")) await waitForFile(process.env.FAKE_CONTAINER_PULL_HELD_BY);
  if (name.includes("/library/node:")) await waitForFile(process.env.FAKE_CONTAINER_INSTALLER_PULL_HELD_BY);
  sayPlainly("[2/2] Unpacking image for platform linux/arm64/v8 60% (3 424 entries, 82,1 MB) [3s]");
  if (name.includes("/dev:")) await waitForFile(process.env.FAKE_CONTAINER_UNPACK_HELD_BY);
  sayPlainly("[2/2] Unpacking image for platform linux/arm64/v8 100% (5 706 entries, 136,9 MB) [4s]");
  change((state) => void (state.images.includes(name) || state.images.push(name)));
}

function inspect(names: string[]) {
  const { images } = read();
  if (!names.every((name) => images.includes(name))) process.exit(1);
  const inspected = names.map((name) => ({ name, index: { digest: `sha256:${new Bun.CryptoHasher("sha256").update(name).digest("hex")}` }, variants: [{ size: DOWNLOAD_BYTES }] }));
  console.log(JSON.stringify(inspected));
}

async function checkImage() {
  const image = args[args.indexOf("--entrypoint") + 2]!;
  if (isAgentCheck) return checkAgent(image);
  if (image.includes("slow-check")) await waitForFile(process.env.FAKE_CONTAINER_CHECK_HELD_BY);
  console.log("mirador-base-check");
  if (image.includes("lacks-git")) console.log("lacks git");
  console.log("PATH=/team/bin:/usr/local/bin:/usr/bin:/bin");
}

/** Claude Code runs on every image, but one whose name says its glibc is too old. */
function checkAgent(image: string) {
  console.log("mirador-agent-check");
  console.log(image.includes("old-glibc") ? "agent-fails claude: /lib/aarch64-linux-gnu/libc.so.6: version `GLIBC_2.38' not found" : "agent-runs");
}

async function installTool() {
  if (args.some((arg) => arg.includes("@anthropic-ai/claude-code@"))) await waitForFile(process.env.FAKE_CONTAINER_INSTALL_HELD_BY);
}

const psOf = (pid: string, columns: string) => execFileSync("ps", ["-o", columns, "-p", pid], { encoding: "utf8" }).trim();

/** What runs in the foreground of the terminal of the shell started under this mark, as host/sandbox/in-vm/foreground-command.ts says it in a VM. */
function sayForegroundCommand(mark: string) {
  const [foregroundGroup, shellGroup] = psOf(readFileSync(shellPidFile(mark), "utf8"), "tpgid=,pgid=").split(/\s+/);
  if (foregroundGroup !== shellGroup && Number(foregroundGroup) > 0) process.stdout.write(basename(psOf(foregroundGroup!, "comm=")) || "a command");
}

/**
 * `exec [-i|-it] [--user U] [-w DIR] [-e NAME[=VALUE]]… VM mirador-guard as U -- COMMAND…`: the fake agent, given what a VM's process
 * would get, and the FAKE_ACP_ values of this program's own for the fake agent itself; the put-back of held files; with
 * `-it`, the shell the command names; or what runs in such a shell's terminal.
 */
async function exec() {
  const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith("FAKE_ACP_") && entry[1] !== undefined));
  let folder = process.cwd();
  let index = 1;
  const onTerminal = args[1] === "-it";
  for (; index < args.length && args[index]!.startsWith("-"); index++) {
    const flag = args[index]!;
    if (flag === "-i" || flag === "-it") continue;
    const value = args[++index]!;
    if (flag === "-w") folder = value;
    if (flag === "-e") {
      const [name, ...rest] = value.split("=");
      environment[name!] = rest.length > 0 ? rest.join("=") : (process.env[name!] ?? "");
    }
  }
  const vm = args[index]!;
  if (!read().vms[vm]) {
    console.error(`Error: container ${vm} not found`);
    process.exit(1);
  }
  const command = args.slice(index + 1);
  if (command.includes(FOREGROUND_COMMAND_IN_VM)) return sayForegroundCommand(command.at(-1)!);
  if (command.includes(LINK_KEPT_CACHES_IN_VM)) return;
  const program = command.includes(HELD_PLACES_IN_VM) ? HELD_PLACES_HERE : AGENT;
  const inVm = onTerminal ? command.slice(command.indexOf("--") + 1) : [process.execPath, program];
  const ran = Bun.spawn(inVm, { cwd: folder, env: environment, stdio: ["inherit", "inherit", "inherit"] });
  if (onTerminal) writeFileSync(shellPidFile(environment[RUN_MARK]!), String(ran.pid));
  setInterval(() => read().vms[vm] || ran.kill("SIGKILL"), 100);
  process.exit(await ran.exited);
}

const [command, sub] = args;
switch (command) {
  case "system":
    if (sub === "status") process.exit(read().serviceRunning ? 0 : 1);
    change((state) => (state.serviceRunning = sub === "start"));
    break;
  case "builder":
    if (sub === "status") console.log(read().builderRunning ? JSON.stringify([{ status: "running", configuration: { id: "buildkit" } }]) : "builder is not running");
    if (sub === "start") change((state) => (state.builderRunning = true));
    if (sub === "stop") change((state) => (state.builderRunning = false));
    break;
  case "build":
    await build();
    break;
  case "image":
    if (sub === "list") console.log(JSON.stringify(read().images.map((reference) => ({ reference }))));
    if (sub === "pull") await pull(args.at(-1)!);
    if (sub === "inspect") inspect(args.slice(2));
    if (sub === "delete") change((state) => (state.images = state.images.filter((name) => !args.slice(2).includes(name))));
    break;
  case "run":
    if (isCheck) {
      await checkImage();
      break;
    }
    if (isThrowaway) {
      await installTool();
      break;
    }
    if (existsSync(process.env.FAKE_CONTAINER_START_FAILS_BY ?? "")) {
      console.error("Error: the VM could not start: no memory left for it");
      process.exit(1);
    }
    change((state) => {
      state.vms[valueAfter("--name")] = Object.fromEntries(valuesAfter("--label").map((label) => label.split("=") as [string, string]));
      state.mounts = { ...state.mounts, [valueAfter("--name")]: mountsAsListed() };
    });
    break;
  case "logs":
    if (read().vms[args.at(-1)!]) console.log("relays ready");
    break;
  case "exec":
    await exec();
    break;
  case "stop":
  case "delete":
    change((state) =>
      args.slice(1).forEach((name) => {
        delete state.vms[name];
        delete state.mounts?.[name];
      }),
    );
    break;
  case "list":
    console.log(JSON.stringify(Object.entries(read().vms).map(([id, labels]) => ({ status: "running", configuration: { id, labels, mounts: read().mounts?.[id] ?? [] } }))));
    break;
  default:
    console.error(`fake container: no ${command}`);
    process.exit(1);
}
