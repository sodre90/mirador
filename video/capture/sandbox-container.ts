/**
 * Trailer stand-in for Apple's `container` CLI, modeled on e2e/fake-container.ts: paces Mirador's real sandbox setup
 * steps crisply for filming and launches `sandbox-agent.ts` on `exec` while Mirador's real web proxy (`network.sock`)
 * and held-config guard run live on the host.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mountsOfRun } from "../../tests/guard-told.ts";

interface State {
  serviceRunning: boolean;
  builderRunning: boolean;
  images: string[];
  vms: Record<string, Record<string, string>>;
  mounts?: Record<string, { source: string; options: string[] }[]>;
}

const AGENT = join(import.meta.dirname, "sandbox-agent.ts");
const HELD_PLACES_IN_VM = "/mirador/sandbox/held-places.ts";
const HELD_PLACES_HERE = join(import.meta.dirname, "../../host/sandbox/in-vm/held-places.ts");
const DOWNLOAD_BYTES = 50_000_000;

const stateFolder = process.env.SANDBOX_CONTAINER_STATE!;
const statePath = join(stateFolder, "state.json");
const args = process.argv.slice(2);
const isThrowaway = args[0] === "run" && !args.includes("--detach");
const isCheck = isThrowaway && (args.join(" ").includes("mirador-base-check") || args.join(" ").includes("mirador-agent-check"));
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

async function build() {
  const tag = valueAfter("-t");
  console.log("#1 [internal] load build definition from base.Containerfile");
  await Bun.sleep(160);
  console.log("#5 [1/3] FROM docker.io/library/debian:bookworm-slim");
  await Bun.sleep(180);
  console.log("#6 [2/3] RUN apt-get update");
  await Bun.sleep(180);
  console.log("#7 [3/3] RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} +");
  change((state) => state.images.push(tag));
}

async function pull(name: string) {
  process.stderr.write("[1/2] Fetching image 40% [1s]\n");
  await Bun.sleep(140);
  process.stderr.write("[2/2] Unpacking image 100% [2s]\n");
  change((state) => void (state.images.includes(name) || state.images.push(name)));
}

function inspect(names: string[]) {
  const { images } = read();
  if (!names.every((name) => images.includes(name))) process.exit(1);
  const inspected = names.map((name) => ({ name, index: { digest: `sha256:${new Bun.CryptoHasher("sha256").update(name).digest("hex")}` }, variants: [{ size: DOWNLOAD_BYTES }] }));
  console.log(JSON.stringify(inspected));
}

async function exec() {
  const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith("SANDBOX_TURN_") && entry[1] !== undefined));
  let folder = process.cwd();
  let index = 1;
  for (; index < args.length && args[index]!.startsWith("-"); index++) {
    const flag = args[index]!;
    if (flag === "-i") continue;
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
  const program = command.includes(HELD_PLACES_IN_VM) ? HELD_PLACES_HERE : AGENT;
  const ran = Bun.spawn([process.execPath, program], { cwd: folder, env: environment, stdio: ["inherit", "inherit", "inherit"] });
  setInterval(() => read().vms[vm] || ran.kill("SIGKILL"), 100);
  process.exit(await ran.exited);
}

const [command, sub] = args;
switch (command) {
  case "system":
    if (sub === "status") process.exit(read().serviceRunning ? 0 : 1);
    await Bun.sleep(140);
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
      console.log(args.join(" ").includes("mirador-agent-check") ? "mirador-agent-check\nagent-runs" : "mirador-base-check\nPATH=/usr/local/bin:/usr/bin:/bin");
      break;
    }
    if (isThrowaway) {
      await Bun.sleep(140);
      break;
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
    console.error(`sandbox container: no ${command}`);
    process.exit(1);
}
