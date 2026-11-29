// The connector stands in for a command the starter runs inside a sandbox's VM: its stdin, stdout, stderr, signals
// and exit code are the command's, all carried as frames over TCP. usage: bun start-in-vm.ts <host> <port>
import { connect } from "node:net";
import { constants } from "node:os";
import { FRAME, FrameReader, frameOf, START_REQUEST_VARIABLE, textOf, type Frame, type StartEnded } from "./start-frames.ts";

const NO_REQUEST_LINE = `start-in-vm: no request in ${START_REQUEST_VARIABLE}\n`;
const CONNECTION_ENDED_LINE = "start-in-vm: the connection to the VM's starter ended\n";
const SIGNALS_TO_FORWARD: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP"];

const [host, port] = process.argv.slice(2);
const requestJson = process.env[START_REQUEST_VARIABLE] ?? "";

const parses = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

if (requestJson === "" || !parses(requestJson)) {
  process.stderr.write(NO_REQUEST_LINE);
  process.exit(2);
}

const socket = connect(Number(port), host);
const reader = new FrameReader();
const writes: Promise<void>[] = [];
let endedSeen = false;

const written = (stream: NodeJS.WriteStream, bytes: Uint8Array) => new Promise<void>((done) => stream.write(bytes, () => done()));

const signalNumber = (name: string) => (constants.signals as Record<string, number | undefined>)[name];

const exitCodeOf = (ended: StartEnded) => ("code" in ended ? ended.code : 128 + (signalNumber(ended.signal) ?? 0));

const exitAs = async (ended: StartEnded) => {
  await Promise.all(writes);
  process.exit(exitCodeOf(ended));
};

const carry = (frame: Frame) => {
  if (frame.kind === FRAME.stdout) writes.push(written(process.stdout, frame.payload));
  else if (frame.kind === FRAME.stderr) writes.push(written(process.stderr, frame.payload));
  else if (frame.kind === FRAME.exited) {
    endedSeen = true;
    void exitAs(JSON.parse(textOf(frame.payload)) as StartEnded);
  }
};

socket.on("data", (bytes: Uint8Array) => {
  let frames: Frame[];
  try {
    frames = reader.push(bytes);
  } catch {
    socket.destroy();
    return;
  }
  for (const frame of frames) carry(frame);
});
socket.on("error", () => socket.destroy());
socket.on("close", () => {
  if (endedSeen) return;
  process.stderr.write(CONNECTION_ENDED_LINE);
  process.exit(255);
});

socket.write(frameOf(FRAME.request, requestJson));
process.stdin.on("data", (bytes: Uint8Array) => socket.write(frameOf(FRAME.stdin, bytes)));
process.stdin.on("end", () => socket.write(frameOf(FRAME.stdinEnd)));
for (const signal of SIGNALS_TO_FORWARD) process.on(signal, () => socket.write(frameOf(FRAME.signal, signal)));
