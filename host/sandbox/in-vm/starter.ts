// The starter inside a sandbox's VM listens on a TCP port and, for each connection, runs the command its first frame
// asks for, carrying stdin, signals, output and the exit's code or signal between them. Given a lifeline, it connects to
// it before it is ready, and ends once that connection ends.
// usage: bun starter.ts <host> <port> [<lifeline host>:<lifeline port>]
import { mkdirSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { Subprocess } from "bun";
import { FRAME, FrameReader, frameOf, STARTER_READY_LINE, textOf, type Frame, type FrameKind, type StartEnded, type StartRequest } from "./start-frames.ts";
import { killGroup } from "./run-command.ts";

type Child = Subprocess<"pipe", "pipe", "pipe">;

/** How long what the command left running may hold its output open before its end is told: a command's end is its own process's. */
const LEFT_RUNNING_MS = 500;

/** How long the lifeline may take to listen. */
const LIFELINE_WITHIN_MS = Number(process.env.STARTER_LIFELINE_WITHIN_MS ?? 30_000);

const [host, port, lifelineSpec] = process.argv.slice(2);

if (lifelineSpec !== undefined) await holdOnLifeline(lifelineSpec);

const server = createServer((connection) => startCommandOn(connection));
server.listen(Number(port), host, () => {
  const { port: listeningPort } = server.address() as AddressInfo;
  process.stdout.write(`${STARTER_READY_LINE} ${listeningPort}\n`);
});

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const requestOf = (frame: Frame): StartRequest | null => {
  if (frame.kind !== FRAME.request) return null;
  try {
    return JSON.parse(textOf(frame.payload)) as StartRequest;
  } catch {
    return null;
  }
};

/** Its home lies in the VM's own /tmp, made by the user it is for, as `mirador-guard as` makes it for a command it drops. */
function makeHome(environment: Record<string, string>) {
  const home = environment.HOME;
  if (!home?.startsWith("/")) return;
  try {
    mkdirSync(home, { mode: 0o700 });
  } catch {}
}

const signalTo = (started: Child, name: string) => {
  try {
    process.kill(-started.pid, name);
  } catch {
    started.kill(name as NodeJS.Signals);
  }
};

/** Its endpoint split at its last colon, as an IPv6 host has colons of its own. */
function lifelineEndpoint(spec: string) {
  const colon = spec.lastIndexOf(":");
  return { host: spec.slice(0, colon), port: Number(spec.slice(colon + 1)) };
}

function connectLifelineOnce(host: string, port: number): Promise<Socket | null> {
  return new Promise((settle) => {
    const lifeline = connect({ host, port });
    lifeline.once("connect", () => settle(lifeline));
    lifeline.once("error", () => {
      lifeline.destroy();
      settle(null);
    });
  });
}

/** The lifeline's connected socket, tried every 100 ms until it connects or the time it may take to listen is up. */
async function connectLifeline(spec: string): Promise<Socket> {
  const { host: lifelineHost, port: lifelinePort } = lifelineEndpoint(spec);
  const until = Date.now() + LIFELINE_WITHIN_MS;
  for (;;) {
    const lifeline = await connectLifelineOnce(lifelineHost, lifelinePort);
    if (lifeline) return lifeline;
    if (Date.now() >= until) break;
    await Bun.sleep(100);
  }
  process.stderr.write(`starter: no lifeline at ${spec}\n`);
  return process.exit(1);
}

/** Holds a connection to the lifeline, which says nothing back, and ends this process once it ends. */
async function holdOnLifeline(spec: string) {
  const lifeline = await connectLifeline(spec);
  const end = () => {
    process.stderr.write("starter: the lifeline ended\n");
    process.exit(1);
  };
  lifeline.on("close", end);
  lifeline.on("error", end);
}

/** Serves one connection: its first frame asks for a command, and the frames after it feed and signal that command. */
function startCommandOn(connection: Socket) {
  const reader = new FrameReader();
  let requestSeen = false;
  let child: Child | undefined;
  let childEnded = false;

  const send = (kind: FrameKind, payload: Uint8Array | string = new Uint8Array()) => {
    if (!connection.destroyed && !connection.writableEnded) connection.write(frameOf(kind, payload));
  };

  const endConnection = () => {
    if (!connection.destroyed) connection.end();
  };

  const quietly = (act: () => unknown) => void Promise.resolve().then(act).catch(() => {});

  const relay = async (stream: ReadableStream<Uint8Array>, kind: FrameKind) => {
    for await (const bytes of stream) send(kind, bytes);
  };

  const tellHowItEnded = async (started: Child, output: Promise<unknown>) => {
    const code = await started.exited;
    await Promise.race([output, Bun.sleep(LEFT_RUNNING_MS)]);
    childEnded = true;
    const ended: StartEnded = started.signalCode === null ? { code } : { signal: started.signalCode as string };
    send(FRAME.exited, JSON.stringify(ended));
    endConnection();
  };

  const startCommand = (request: StartRequest) => {
    let started: Child;
    makeHome(request.environment);
    try {
      started = Bun.spawn(request.command, {
        cwd: request.workingDirectory,
        env: request.environment,
        detached: true,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (error) {
      send(FRAME.stderr, `starter: could not start ${request.command[0]}: ${messageOf(error)}\n`);
      send(FRAME.exited, JSON.stringify({ code: 127 }));
      endConnection();
      return;
    }
    child = started;
    const output = Promise.all([relay(started.stdout, FRAME.stdout), relay(started.stderr, FRAME.stderr)]).catch(() => {});
    void tellHowItEnded(started, output);
  };

  const carryToChild = (started: Child, frame: Frame) => {
    if (frame.kind === FRAME.stdin) quietly(() => started.stdin.write(frame.payload));
    else if (frame.kind === FRAME.stdinEnd) quietly(() => started.stdin.end());
    else if (frame.kind === FRAME.signal) quietly(() => signalTo(started, textOf(frame.payload)));
  };

  connection.on("data", (bytes: Uint8Array) => {
    let frames: Frame[];
    try {
      frames = reader.push(bytes);
    } catch {
      connection.destroy();
      return;
    }
    for (const frame of frames) {
      if (requestSeen) {
        if (child) carryToChild(child, frame);
        continue;
      }
      requestSeen = true;
      const request = requestOf(frame);
      if (request === null) {
        connection.destroy();
        return;
      }
      startCommand(request);
    }
  });

  connection.on("error", () => connection.destroy());
  connection.on("close", () => {
    if (child && !childEnded) killGroup(child);
  });
}
