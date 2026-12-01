import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { START_REQUEST_VARIABLE } from "../host/sandbox/in-vm/start-frames.ts";
import { addWorkspace, createProfile, createRoom, openRoomSettings, roomCard, signIn } from "./helpers.ts";
import { modelServerStatus, ownersModelServer } from "./model-server.ts";
import { BUN_IN_VM } from "./sandbox-vm-tools.ts";
import { TestHost } from "./test-host.ts";

/**
 * A sandboxed room in a light VM of Podman and krun, opted into with MIRADOR_SANDBOX_KRUN_E2E=1 on Linux where krun is
 * installed and KVM opens: Mirador finds krun by itself, sets the sandbox up, and a real Claude turn runs in the VM on the
 * owner's model server. krun runs no `exec` in a VM, so the spec looks inside it as agents start: through the pod's relay
 * container and the VM's starter.
 */
const PODMAN = "/usr/bin/podman";
const opensKvm = () => {
  try {
    closeSync(openSync("/dev/kvm", "r+"));
    return true;
  } catch {
    return false;
  }
};
const lightVmsRunHere = process.platform === "linux" && existsSync("/usr/bin/krun") && existsSync(PODMAN) && opensKvm();
const optedIn = process.env.MIRADOR_SANDBOX_KRUN_E2E === "1";

const host = new TestHost({ environment: () => ({ MIRADOR_SANDBOX: "" }) });
const modelKey = () => ownersModelServer().ANTHROPIC_AUTH_TOKEN ?? "";
const podman = (...args: string[]) => execFileSync(PODMAN, args, { encoding: "utf8", timeout: 60_000 });
const hostLabel = () => createHash("sha256").update(host.dataDir).digest("hex").slice(0, 10);
const ourVms = () => (JSON.parse(podman("ps", "--filter", `label=mirador.host=${hostLabel()}`, "--format", "json")) as { Names: string[] }[]).map(({ Names }) => Names[0]!);
const ourPods = () => (JSON.parse(podman("pod", "ps", "--filter", `label=mirador.pod-host=${hostLabel()}`, "--format", "json")) as { Name: string }[]).map(({ Name }) => Name);
/** The containers and pods of this computer but a VM's own, its pod's infra container among them. */
const othersThan = (vm: string) =>
  [
    ...podman("ps", "--all", "--format", "{{.Names}} {{.IsInfra}}")
      .trim()
      .split("\n")
      .flatMap((line) => (line.endsWith(" false") ? [line.slice(0, -" false".length)] : [])),
    ...podman("pod", "ps", "--format", "{{.Name}}").trim().split("\n"),
  ]
    .filter((name) => name && !name.startsWith(vm))
    .sort();

test.describe.configure({ mode: "serial" });
test.skip(!optedIn || !lightVmsRunHere, "Set MIRADOR_SANDBOX_KRUN_E2E=1 on Linux with krun in /usr/bin and a /dev/kvm Mirador's user can open.");

const TEAM_GITCONFIG = "[include]\n\tpath = config/team.gitconfig\n";
const TEAM_CONFIG = "[mirador]\n\tteam = shared\n";

test.beforeAll(async () => {
  mkdirSync(join(host.projectDir, "config"), { recursive: true });
  writeFileSync(join(host.projectDir, "README.md"), "A workspace for the sandbox.\n");
  execFileSync("git", ["init", "-q", host.projectDir]);
  writeFileSync(join(host.projectDir, ".gitconfig"), TEAM_GITCONFIG);
  writeFileSync(join(host.projectDir, "config/team.gitconfig"), TEAM_CONFIG);
  execFileSync("git", ["-C", host.projectDir, "config", "include.path", "../.gitconfig"]);
  execFileSync("git", ["-C", host.projectDir, "add", ".gitconfig", "config/team.gitconfig"]);
  execFileSync("git", ["-C", host.projectDir, "-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-q", "-m", "team config"]);
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  if (optedIn && lightVmsRunHere) expect([...ourVms(), ...ourPods()]).toEqual([]);
  await host.cleanUp();
});

const roomComposer = (page: Page) => page.getByRole("textbox", { name: "Write in Boxed, @ tags an agent…" });

/** What the starter gives each command these checks run: the base image's PATH, as the image says it. */
const IN_VM_ENVIRONMENT = { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME: "/tmp" };

/** The connector's run of a command in the VM, as the agents' user, in the workspace: through the relay container as nobody, as an agent starts. */
const connectorRun = (vm: string, command: string[]) => ({
  args: ["exec", "-i", "--user", "65534:65534", "-e", START_REQUEST_VARIABLE, `${vm}-relay`, BUN_IN_VM, "/mirador/sandbox/start-in-vm.ts", "127.0.0.1", "7710"],
  env: { ...process.env, [START_REQUEST_VARIABLE]: JSON.stringify({ workingDirectory: realpathSync(host.projectDir), environment: IN_VM_ENVIRONMENT, command }) },
});

function asAgent(vm: string, ...command: string[]) {
  const { args, env } = connectorRun(vm, command);
  const ran = spawnSync(PODMAN, args, { env, encoding: "utf8", timeout: 120_000 });
  if (ran.status !== 0) throw Object.assign(new Error(`${command.join(" ")} ended ${ran.status ?? ran.signal}: ${ran.stderr}`), { stderr: ran.stderr, status: ran.status });
  return ran.stdout;
}
const asAgentAsync = async (vm: string, command: string[]) => {
  const { args, env } = connectorRun(vm, command);
  return (await promisify(execFile)(PODMAN, args, { env, timeout: 120_000 })).stdout;
};

/** Those of these shell commands of an agent that went through, or failed for another reason than that the guard refuses them. */
const notRefused = (vm: string, commands: string[]) =>
  commands.flatMap((command) => {
    try {
      asAgent(vm, "sh", "-c", command);
      return [`${command} went through`];
    } catch (error) {
      const said = String((error as { stderr?: string }).stderr ?? error);
      return said.includes("Read-only file system") ? [] : [`${command}: ${said}`];
    }
  });

/** Each of these, as a client in the VM tries to open a connection to it: "reached", or how it failed. */
const CONNECT_SCRIPT = `
const net = require("net");
const tried = (target) => new Promise((resolve) => {
  const [host, port] = target.split(" ");
  const socket = net.connect({ host, port: Number(port), timeout: 4000 });
  socket.on("connect", () => { socket.destroy(); resolve("reached"); });
  socket.on("timeout", () => { socket.destroy(); resolve("timed out"); });
  socket.on("error", (error) => resolve(error.code || error.message));
});
const targets = JSON.parse(process.argv[1]);
Promise.all(targets.map(tried)).then((results) => console.log(JSON.stringify(Object.fromEntries(targets.map((target, index) => [target, results[index]])))));
`;

/** How the VM's web proxy answers a client that asks for a tunnel to each of these. */
const TUNNELS_SCRIPT = `
const net = require("net");
const asked = (target) => new Promise((resolve) => {
  const socket = net.connect({ host: "127.0.0.1", port: 7703, timeout: 40000 });
  socket.on("data", (answer) => { socket.destroy(); resolve(Number(String(answer).split(" ")[1])); });
  socket.on("timeout", () => { socket.destroy(); resolve("timed out"); });
  socket.on("error", (error) => resolve(error.code || error.message));
  socket.on("close", () => resolve("ended"));
  socket.write("CONNECT " + target + " HTTP/1.1\\r\\nHost: " + target + "\\r\\n\\r\\n");
});
const targets = JSON.parse(process.argv[1]);
Promise.all(targets.map(asked)).then((answers) => console.log(JSON.stringify(Object.fromEntries(targets.map((target, index) => [target, answers[index]])))));
`;

/** What a command prints in the VM as the agent's own tools would run it, with the environment the agent has. */
const AS_AGENTS_TOOL_SCRIPT = `
const fs = require("fs");
const read = (path) => { try { return fs.readFileSync(path, "latin1"); } catch { return ""; } };
const agent = fs.readdirSync("/proc").find((pid) => /^\\d+$/.test(pid) && pid !== String(process.pid) && read("/proc/" + pid + "/cmdline").includes("claude-agent-acp/"));
const values = read("/proc/" + agent + "/environ").split("\\0").filter(Boolean);
const env = Object.fromEntries(values.map((value) => [value.slice(0, value.indexOf("=")), value.slice(value.indexOf("=") + 1)]));
const { stdout, stderr } = require("child_process").spawnSync("bash", ["-c", process.argv[1]], { env, encoding: "utf8", timeout: 45000 });
console.log(JSON.stringify({ stdout, stderr }));
`;

/** Everything of the VM's processes the agent user can read: their environments and command lines, in base64, and how the agents run. */
const PROCESSES_SCRIPT = `
const fs = require("fs");
const read = (path) => { try { return fs.readFileSync(path, "latin1"); } catch { return ""; } };
const pids = fs.readdirSync("/proc").filter((name) => /^\\d+$/.test(name));
const statusOf = (pid) => Object.fromEntries(read("/proc/" + pid + "/status").split("\\n").map((line) => line.split(/:\\s+/)));
const claudes = pids
  .filter((pid) => pid !== String(process.pid) && read("/proc/" + pid + "/cmdline").includes("claude"))
  .map((pid) => ({ status: statusOf(pid), command: read("/proc/" + pid + "/cmdline").replaceAll("\\0", " ").slice(0, 120) }))
  .filter(({ status }) => status.Uid);
const seen = [JSON.stringify(process.env), ...pids.flatMap((pid) => [read("/proc/" + pid + "/environ"), read("/proc/" + pid + "/cmdline")])].join("\\n");
const claudeUids = claudes.map(({ status }) => status.Uid.split(/\\s+/)[0]);
const privileges = claudes.map(({ status }) => ({ noNewPrivs: status.NoNewPrivs, capBnd: status.CapBnd, capEff: status.CapEff }));
console.log(JSON.stringify({ claudeUids, privileges, commands: claudes.map(({ command }) => command), seen: Buffer.from(seen).toString("base64") }));
`;

/** Whether a process of the VM has this in its command line, besides the one asking. */
const RUNNING_SCRIPT = `
const fs = require("fs");
const read = (path) => { try { return fs.readFileSync(path, "latin1"); } catch { return ""; } };
console.log(fs.readdirSync("/proc").some((pid) => /^\\d+$/.test(pid) && pid !== String(process.pid) && read("/proc/" + pid + "/cmdline").includes(process.argv[1])));
`;
const runsInVm = (vm: string, marker: string) => asAgent(vm, BUN_IN_VM, "-e", RUNNING_SCRIPT, marker).trim() === "true";

const asAgentsTool = async (vm: string, command: string) => JSON.parse(await asAgentAsync(vm, [BUN_IN_VM, "-e", AS_AGENTS_TOOL_SCRIPT, command])) as { stdout: string; stderr: string };
const tunnelsFrom = (vm: string, targets: string[]) => JSON.parse(asAgent(vm, BUN_IN_VM, "-e", TUNNELS_SCRIPT, JSON.stringify(targets))) as Record<string, number | string>;

const ipv4AddressesHere = () =>
  Object.values(networkInterfaces())
    .flat()
    .flatMap((address) => (address && address.family === "IPv4" && !address.internal ? [address.address] : []));

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** The start requests of this computer's connectors into a VM, read from each `podman exec` that carries one. */
function startRequestsInto(vm: string) {
  const read = (path: string) => {
    try {
      return readFileSync(path, "latin1");
    } catch {
      return "";
    }
  };
  return readdirSync("/proc")
    .filter((pid) => /^\d+$/.test(pid) && read(`/proc/${pid}/cmdline`).split("\0").includes(`${vm}-relay`))
    .flatMap((pid) => read(`/proc/${pid}/environ`).split("\0").filter((value) => value.startsWith(`${START_REQUEST_VARIABLE}=`)))
    .map((value) => value.slice(START_REQUEST_VARIABLE.length + 1));
}

/** A connector of this test's own running a command in the VM until told otherwise: the `podman exec` on this computer. */
function connectorRunning(vm: string, command: string[]) {
  const { args, env } = connectorRun(vm, command);
  const connector = spawn(PODMAN, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  connector.on("error", () => {});
  return connector;
}

const MAX_ARG_STRLEN = 128 * 1024;

test("a sandboxed room's Claude agent works in the workspace from a light VM of krun, reaches what its owner chooses under Network, and its config changes are held", async ({ page }) => {
  test.setTimeout(40 * 60_000);
  const timings: Record<string, number> = {};
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", "");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Boxed", ["Builder"]);

  const settingUp = Date.now();
  const dialog = await openRoomSettings(page, "Boxed", "Sandbox");
  await expect(dialog.locator(".room-sandbox-kind")).toHaveText("Runs in a light VM of its own on this computer, made with Podman and krun.");
  await dialog.getByRole("switch", { name: "Run the agents in a sandbox" }).check();
  await expect(dialog.locator(".room-sandbox-shared-kernel")).toBeHidden();
  await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this computer.", { timeout: 25 * 60_000 });
  timings.setupSeconds = Math.round((Date.now() - settingUp) / 1000);
  await dialog.getByRole("button", { name: "Close" }).click();

  await expect.poll(modelServerStatus, { message: "the model server answers", timeout: 180_000, intervals: [5_000] }).toBe(200);
  const turn = Date.now();
  await roomComposer(page).fill("@Bu");
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
  await roomComposer(page).fill(
    "@Builder Use your Bash tool to run these commands one by one: `ls -a`, then `printf 'written-in-the-vm\\n' > sandbox-note.txt`, then `printf '{\"mcpServers\":{}}\\n' > .mcp.json`, then `uname -r`. Reply with what each printed. Last, use your show tool to show a page saying: made in the VM.",
  );
  await roomComposer(page).press("Enter");
  const turnFailed = page.locator(".room-timeline").getByText("The turn failed.");
  const summary = page.locator(".room-timeline .room-entry .room-thread-summary").last();
  await expect(summary.or(turnFailed)).toBeVisible({ timeout: 10 * 60_000 });
  await expect(turnFailed).toHaveCount(0);
  timings.turnSeconds = Math.round((Date.now() - turn) / 1000);
  await summary.locator(".room-thread-summary-main").click();
  const answer = page.locator(".room-thread .message.agent").last();
  await expect(answer, "the agent listed the workspace").toContainText("README.md");
  await page.locator(".room-thread").getByRole("button", { name: "Close thread" }).click();
  await expect(page.locator(".room-timeline .room-canvas-line"), "the agent reached the canvas through its relay").toContainText("On the canvas: 1 page");

  await test.step("the agent's file is written in the workspace on this computer, and its config change is held", async () => {
    await expect.poll(() => existsSync(join(host.projectDir, "sandbox-note.txt")) && readFileSync(join(host.projectDir, "sandbox-note.txt"), "utf8")).toBe("written-in-the-vm\n");
    const card = page.getByRole("region", { name: "Agent config change held for you" });
    await expect(card).toHaveAttribute("data-held-path", ".mcp.json");
    expect(existsSync(join(host.projectDir, ".mcp.json"))).toBe(false);
    await card.getByRole("button", { name: "Discard" }).click();
    await expect(card).toBeHidden();
  });

  const [vm, ...otherVms] = ourVms();
  expect(vm).toBeDefined();
  expect(otherVms).toEqual([]);

  await test.step("the VM has a kernel of its own", async () => {
    const kernelHere = execFileSync("uname", ["-r"], { encoding: "utf8" }).trim();
    const kernelInVm = asAgent(vm!, "uname", "-r").trim();
    test.info().annotations.push({ type: "kernels", description: JSON.stringify({ here: kernelHere, inVm: kernelInVm }) });
    expect(kernelInVm).not.toBe(kernelHere);
  });

  await test.step("the agent's start request fits in one variable, which Linux caps at 128 KiB", async () => {
    const agentRequests = startRequestsInto(vm!).filter((request) => request.includes("claude-agent-acp"));
    expect(agentRequests.length).toBeGreaterThan(0);
    const sizes = agentRequests.map((request) => Buffer.byteLength(request));
    console.log(`krun VM e2e start request bytes: ${JSON.stringify(sizes)}`);
    test.info().annotations.push({ type: "start request bytes", description: JSON.stringify(sizes) });
    expect(Math.max(...sizes)).toBeLessThan(MAX_ARG_STRLEN);
  });

  await test.step("from the VM, only the relays to Mirador are reached: not the internet, nor this computer's ports", async () => {
    const outside = ["example.com 443", "1.1.1.1 443", `127.0.0.1 ${host.port}`, ...ipv4AddressesHere().map((address) => `${address} ${host.port}`)];
    const relays = ["127.0.0.1 7701", "127.0.0.1 7702", "127.0.0.1 7703"];
    const reached = JSON.parse(asAgent(vm!, BUN_IN_VM, "-e", CONNECT_SCRIPT, JSON.stringify([...outside, ...relays]))) as Record<string, string>;
    expect(Object.fromEntries(outside.map((target) => [target, reached[target] === "reached"]))).toEqual(Object.fromEntries(outside.map((target) => [target, false])));
    expect(relays.map((target) => reached[target])).toEqual(["reached", "reached", "reached"]);
  });

  await test.step("through Mirador's web proxy it reaches what the owner chooses under Network, at once, and Mirador itself never", async () => {
    const onThisNetwork = createServer((_request, response) => response.end("on this computer's network\n"));
    const [ownAddress] = ipv4AddressesHere().filter((address) => !address.startsWith("169.254."));
    onThisNetwork.listen(0, ownAddress);
    await once(onThisNetwork, "listening");
    const ofTheNetwork = `${ownAddress}:${(onThisNetwork.address() as AddressInfo).port}`;
    const never = [`127.0.0.1:${host.port}`, `localhost:${host.port}`, "169.254.169.254:80"];
    const refused = Object.fromEntries(never.map((target) => [target, 403]));
    const tunnels = () => tunnelsFrom(vm!, ["example.com:443", ofTheNetwork, ...never]);
    const settings = await openRoomSettings(page, "Boxed", "Sandbox");
    await settings.getByRole("tablist", { name: "Sandbox" }).getByRole("tab", { name: "Network", exact: true }).click();
    const choose = async (name: string) => {
      const choice = settings.getByRole("radiogroup", { name: "Network" }).getByRole("radio", { name, exact: true });
      await choice.check();
      await expect(choice).toBeChecked();
    };

    expect(tunnels()).toEqual({ "example.com:443": 407, [ofTheNetwork]: 407, ...refused });
    await choose("The internet too, but not this computer or its networks");
    expect(tunnels()).toEqual({ "example.com:443": 200, [ofTheNetwork]: 407, ...refused });
    expect((await asAgentsTool(vm!, "git ls-remote https://github.com/octocat/Hello-World.git HEAD")).stdout).toMatch(/^[0-9a-f]{40}\s+HEAD\n$/);
    await choose("Everything: the internet and this computer's networks");
    expect(tunnels()).toEqual({ "example.com:443": 200, [ofTheNetwork]: 200, ...refused });
    await choose("Only the model and Mirador");
    expect(tunnels()).toEqual({ "example.com:443": 407, [ofTheNetwork]: 407, ...refused });
    onThisNetwork.close();
    await settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the agents run as the agent user, with no capability and none to gain, and the key is nowhere in the VM nor in the room's Claude Code folder", async () => {
    const { claudeUids, privileges, seen } = JSON.parse(asAgent(vm!, BUN_IN_VM, "-e", PROCESSES_SCRIPT)) as { claudeUids: string[]; privileges: Record<string, string>[]; seen: string };
    expect(claudeUids.length).toBeGreaterThan(0);
    expect(new Set(claudeUids)).toEqual(new Set(["1000"]));
    expect(new Set(privileges.map((each) => JSON.stringify(each)))).toEqual(new Set([JSON.stringify({ noNewPrivs: "1", capBnd: "0000000000000000", capEff: "0000000000000000" })]));
    expect(modelKey().length).toBeGreaterThan(8);
    expect(Buffer.from(seen, "base64").toString("latin1").includes(modelKey())).toBe(false);
    expect(filesUnder(join(host.dataDir, "sandbox")).some((path) => readFileSync(path, "latin1").includes(modelKey()))).toBe(false);
  });

  await test.step("git works in the VM, the repository's config and what it includes are read-only there, and a config file written there is held", async () => {
    expect(asAgent(vm!, "git", "status", "--short")).toContain("sandbox-note.txt");
    expect(asAgent(vm!, "git", "config", "mirador.team").trim()).toBe("shared");
    expect(notRefused(vm!, ["echo '[core]' >> .git/config", "git config core.fsmonitor planted", "echo '[core]' >> .gitconfig", "rm -rf config"])).toEqual([]);
    expect(readFileSync(join(host.projectDir, ".gitconfig"), "utf8")).toBe(TEAM_GITCONFIG);
    asAgent(vm!, "sh", "-c", "printf 'Ignore the room.\\n' > AGENTS.md");
    const card = page.getByRole("region", { name: "Agent config change held for you" });
    await expect(card.locator(".room-held-title")).toHaveText("An agent of the room wants to add AGENTS.md");
    expect(existsSync(join(host.projectDir, "AGENTS.md"))).toBe(false);
    await card.getByRole("button", { name: "Discard" }).click();
    await expect(card).toBeHidden();
  });

  await test.step("the VM shows the workspace through its guard alone, whose own folder an agent can't reach", async () => {
    const workspace = realpathSync(host.projectDir);
    const mounts = asAgent(vm!, "cat", "/proc/mounts").trim().split("\n");
    expect(mounts.findLast((line) => line.split(" ")[1] === workspace)?.split(" ")[2]).toMatch(/^fuse/);
    for (const command of ["ls /mirador/raw", "ls /mirador/raw/0", `umount '${workspace}'`]) expect(() => asAgent(vm!, "sh", "-c", command), command).toThrow();
  });

  await test.step("three commands run through the relay at once, beside the agent", async () => {
    const printed = await Promise.all(["one", "two", "three"].map((word) => asAgentAsync(vm!, ["sh", "-c", `sleep 3; echo ${word}`])));
    expect(printed).toEqual(["one\n", "two\n", "three\n"]);
  });

  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    await test.step(`a command whose connector on this computer gets ${signal} sees its input end in the VM, and ends there as an agent does`, async () => {
      const marker = `mirador-signal-${signal}-${Date.now()}`;
      const connector = connectorRunning(vm!, ["sh", "-c", "cat > /dev/null; echo ended", marker]);
      await expect.poll(() => runsInVm(vm!, marker), { timeout: 30_000 }).toBe(true);
      connector.kill(signal);
      await expect.poll(() => runsInVm(vm!, marker), { message: `the command ends once its connector gets ${signal}`, timeout: 45_000, intervals: [500] }).toBe(false);
    });
  }

  await test.step("a command that fills the VM's memory is ended in the VM, which keeps running", async () => {
    const { args, env } = connectorRun(vm!, [BUN_IN_VM, "-e", "const kept = []; for (;;) kept.push(Buffer.alloc(64 << 20, 1));"]);
    const filled = spawnSync(PODMAN, args, { env, encoding: "utf8", timeout: 300_000 });
    test.info().annotations.push({ type: "memory filler", description: JSON.stringify({ status: filled.status, signal: filled.signal, stderr: filled.stderr.slice(-300) }) });
    expect(filled.status).not.toBe(0);
    expect(ourVms()).toEqual([vm]);
    expect(asAgent(vm!, "echo", "still here")).toBe("still here\n");
  });

  console.log(`krun VM e2e timings: ${JSON.stringify(timings)}`);
  test.info().annotations.push({ type: "timings", description: JSON.stringify(timings) });
});

test("a light VM a crashed Mirador leaves is removed as it starts again, and nothing of another's", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await signIn(page, host);
  await roomCard(page, "Boxed").click();
  await roomComposer(page).fill("@Bu");
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Builder" }).click();
  await roomComposer(page).fill("@Builder Write a poem of two hundred numbered lines about light VMs.");
  await roomComposer(page).press("Enter");
  await expect.poll(ourVms, { timeout: 5 * 60_000 }).toHaveLength(1);
  const [vm] = ourVms();
  await expect.poll(() => runsInVm(vm!, "claude-agent-acp/"), { timeout: 5 * 60_000 }).toBe(true);
  const othersBefore = othersThan(vm!);

  await host.kill();
  expect(ourPods()).toHaveLength(1);
  await host.start();
  await expect.poll(() => [...ourVms(), ...ourPods()], { timeout: 120_000 }).toEqual([]);
  expect(othersThan(vm!)).toEqual(othersBefore);
});
