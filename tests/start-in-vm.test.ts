import { afterEach, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartRequest } from "../host/sandbox/in-vm/start-frames.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

type Connector = Subprocess<"pipe", "pipe", "pipe">;

interface Started {
  kill(signal?: number | NodeJS.Signals): void;
  readonly exited: Promise<number>;
  readonly stderr: ReadableStream<Uint8Array>;
}

interface Reading {
  text: () => string;
  ended: Promise<string>;
}

const STARTER = join(import.meta.dir, "../host/sandbox/in-vm/starter.ts");
const START_IN_VM = join(import.meta.dir, "../host/sandbox/in-vm/start-in-vm.ts");
const PATH = "/usr/local/bin:/usr/bin:/bin";
const MOST_MS = 15_000;

const starters: Started[] = [];
const connectors: Connector[] = [];
const lifelines: { server: Server; connections: Socket[] }[] = [];

function killQuietly(child: Started) {
  try {
    child.kill("SIGKILL");
  } catch {}
}

afterEach(async () => {
  const goneConnectors = connectors.splice(0);
  for (const connector of goneConnectors) killQuietly(connector);
  await Promise.all(goneConnectors.map((connector) => connector.exited));
  await Bun.sleep(50);
  const goneStarters = starters.splice(0);
  for (const starter of goneStarters) killQuietly(starter);
  await Promise.all(goneStarters.map((starter) => starter.exited));
  const goneLifelines = lifelines.splice(0);
  for (const { server, connections } of goneLifelines) {
    for (const connection of connections) connection.destroy();
    await new Promise<void>((closed) => server.close(() => closed()));
  }
});

interface Lifeline {
  port: number;
  connections: Socket[];
  close(): Promise<void>;
}

async function lifelineServer(port = 0): Promise<Lifeline> {
  const connections: Socket[] = [];
  const server = createServer((connection) => connections.push(connection));
  await new Promise<void>((listening) => server.listen(port, "127.0.0.1", () => listening()));
  lifelines.push({ server, connections });
  const { port: listeningPort } = server.address() as AddressInfo;
  const close = () => new Promise<void>((closed) => server.close(() => closed()));
  return { port: listeningPort, connections, close };
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((listening) => probe.listen(0, "127.0.0.1", () => listening()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((closed) => probe.close(() => closed()));
  return port;
}

async function startStarter(lifeline?: string, environment: Record<string, string> = {}): Promise<{ process: Started; port: number }> {
  const lifelineArgument = lifeline === undefined ? [] : [lifeline];
  const starter = Bun.spawn([process.execPath, STARTER, "127.0.0.1", "0", ...lifelineArgument], {
    env: { ...process.env, ...environment },
    stdout: "pipe",
    stderr: "pipe",
  });
  starters.push(starter);
  const reader = starter.stdout.getReader();
  const decoder = new TextDecoder();
  let said = "";
  while (!said.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`the starter ended after saying "${said}"`);
    said += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  const ready = said.slice(0, said.indexOf("\n"));
  return { process: starter, port: Number(ready.slice(ready.lastIndexOf(" ") + 1)) };
}

function startInVm(port: number, request: StartRequest, stdinText?: string): Connector {
  const connector = Bun.spawn([process.execPath, START_IN_VM, "127.0.0.1", String(port)], {
    env: { ...process.env, MIRADOR_START_REQUEST: JSON.stringify(request) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  connectors.push(connector);
  if (stdinText !== undefined) connector.stdin.write(stdinText);
  void connector.stdin.end();
  return connector;
}

const requestFor = (command: string[], environment: Record<string, string> = { PATH }, workingDirectory: string = process.cwd()): StartRequest => ({ workingDirectory, environment, command });

function readingOf(stream: ReadableStream<Uint8Array>): Reading {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const ended = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
    }
  })().catch(() => text);
  return { text: () => text, ended };
}

async function waitUntil<T>(found: () => T | undefined, withinMs = 10_000): Promise<T> {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    const value = found();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`nothing turned up within ${withinMs} ms`);
}

const waitForText = (reading: Reading, wanted: string) => waitUntil(() => (reading.text().includes(wanted) ? wanted : undefined));

const waitForFirstLine = (reading: Reading) =>
  waitUntil(() => {
    const said = reading.text();
    return said.includes("\n") ? said.slice(0, said.indexOf("\n")) : undefined;
  });

async function outputAndCode(connector: Connector) {
  const stdout = readingOf(connector.stdout);
  const stderr = readingOf(connector.stderr);
  const code = await connector.exited;
  return { code, stdout: await stdout.ended, stderr: await stderr.ended };
}

async function goneWithin(pid: number, withinMs: number) {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await Bun.sleep(20);
  }
  return false;
}

test.skipIf(!RUNS_SANDBOXES)(
  "stdin reaches the command, whose stdout, stderr and exit code come back apart",
  async () => {
    const { port } = await startStarter();
    const connector = startInVm(port, requestFor(["sh", "-c", "cat; echo oops >&2; exit 3"]), "hello\n");
    const { code, stdout, stderr } = await outputAndCode(connector);
    expect(stdout).toBe("hello\n");
    expect(stderr).toBe("oops\n");
    expect(code).toBe(3);
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "the command gets exactly the given environment and working directory",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "start-in-vm-"));
    const request: StartRequest = { workingDirectory: folder, environment: { ONLY: "this" }, command: ["sh", "-c", "echo $ONLY; echo ${HOME:-none}; pwd"] };
    const { port } = await startStarter();
    const { code, stdout } = await outputAndCode(startInVm(port, request));
    expect(stdout).toBe("this\nnone\n" + realpathSync(folder) + "\n");
    expect(code).toBe(0);
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "a signal sent to the connector reaches the command",
  async () => {
    const { port } = await startStarter();
    const connector = startInVm(port, requestFor(["sh", "-c", "trap 'echo got-term; exit 5' TERM; echo ready; while true; do sleep 0.1; done"]));
    const stdout = readingOf(connector.stdout);
    await waitForText(stdout, "ready");
    connector.kill("SIGTERM");
    const code = await connector.exited;
    expect(await stdout.ended).toContain("got-term");
    expect(code).toBe(5);
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "the command's home is made for it where it isn't there, as only its own",
  async () => {
    const home = join(mkdtempSync(join(tmpdir(), "start-in-vm-")), "home");
    const { port } = await startStarter();
    const { code, stdout } = await outputAndCode(startInVm(port, requestFor(["sh", "-c", 'ls -ld "$HOME"'], { PATH, HOME: home })));
    expect(stdout).toStartWith("drwx------");
    expect(code).toBe(0);
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "the command is killed once the connector is gone",
  async () => {
    const { port } = await startStarter();
    const connector = startInVm(port, requestFor(["sh", "-c", "echo $$; sleep 30"]));
    const stdout = readingOf(connector.stdout);
    const pid = Number(await waitForFirstLine(stdout));
    connector.kill("SIGKILL");
    expect(await goneWithin(pid, 5_000)).toBe(true);
  },
  MOST_MS,
);

test(
  "a program that is not there ends with 127 and says so",
  async () => {
    const { port } = await startStarter();
    const { code, stderr } = await outputAndCode(startInVm(port, requestFor(["/no/such/program"])));
    expect(code).toBe(127);
    expect(stderr).toContain("could not start /no/such/program");
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "a megabyte of output arrives whole",
  async () => {
    const { port } = await startStarter();
    const command = ["sh", "-c", "head -c 1048576 /dev/zero | tr '\\000' a"];
    const { code, stdout } = await outputAndCode(startInVm(port, requestFor(command)));
    expect(stdout.length).toBe(1048576);
    expect(stdout).toBe("a".repeat(1048576));
    expect(code).toBe(0);
  },
  MOST_MS,
);

test.skipIf(!RUNS_SANDBOXES)(
  "a command ends with its own process, though what it left running in the background holds its output open",
  async () => {
    const { port } = await startStarter();
    const connector = startInVm(port, requestFor(["sh", "-c", "sleep 30 & echo $!"]));
    const { code, stdout } = await outputAndCode(connector);
    process.kill(Number(stdout.trim()), "SIGKILL");
    expect(code).toBe(0);
  },
  5_000,
);

test.skipIf(!RUNS_SANDBOXES)(
  "a command ended by a signal makes the connector exit with 128 plus its number",
  async () => {
    const { port } = await startStarter();
    const { code } = await outputAndCode(startInVm(port, requestFor(["sh", "-c", "kill -KILL $$"])));
    expect(code).toBe(137);
  },
  MOST_MS,
);

test(
  "the starter is ready only once its lifeline took it, and ends once the lifeline ends",
  async () => {
    const lifeline = await lifelineServer();
    const { process: starter } = await startStarter(`127.0.0.1:${lifeline.port}`);
    expect(lifeline.connections.length).toBe(1);
    lifeline.connections[0]!.destroy();
    const exitCode = await Promise.race([starter.exited, Bun.sleep(3_000).then(() => "still running")]);
    expect(exitCode).toBe(1);
    expect(await new Response(starter.stderr).text()).toContain("the lifeline ended");
  },
  MOST_MS,
);

test(
  "the starter waits for its lifeline to listen",
  async () => {
    const port = await freePort();
    const pending = startStarter(`127.0.0.1:${port}`);
    await Bun.sleep(300);
    const lifeline = await lifelineServer(port);
    const { port: readyPort } = await pending;
    expect(readyPort).toBeGreaterThan(0);
    expect(lifeline.connections.length).toBe(1);
  },
  MOST_MS,
);

test(
  "the starter gives up on a lifeline that never listens",
  async () => {
    const port = await freePort();
    const starter = Bun.spawn([process.execPath, STARTER, "127.0.0.1", "0", `127.0.0.1:${port}`], {
      env: { ...process.env, STARTER_LIFELINE_WITHIN_MS: "300" },
      stdout: "pipe",
      stderr: "pipe",
    });
    starters.push(starter);
    const exitCode = await Promise.race([starter.exited, Bun.sleep(3_000).then(() => "still running")]);
    expect(exitCode).toBe(1);
    expect(await new Response(starter.stderr).text()).toContain("no lifeline at 127.0.0.1:");
  },
  MOST_MS,
);
