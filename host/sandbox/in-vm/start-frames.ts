// The frames a connector and a starter trade over TCP: a kind byte, the payload's length as a big-endian unsigned
// integer, then the payload.

/** Every kind of frame by name, with the byte that names it on the wire. */
export const FRAME = { request: 0, stdin: 1, stdinEnd: 2, signal: 3, stdout: 4, stderr: 5, exited: 6 } as const;

/** The kind byte a frame carries, one of FRAME's values. */
export type FrameKind = (typeof FRAME)[keyof typeof FRAME];

/** A frame as FrameReader hands it out: what it is, and its payload's bytes. */
export interface Frame {
  kind: FrameKind;
  payload: Uint8Array;
}

/** The most payload bytes one frame may hold; a frame claiming more is refused. */
export const MOST_FRAME_BYTES = 16 * 1024 * 1024;

/** The line a starter writes to stdout once it listens: this, then the port it listens on. */
export const STARTER_READY_LINE = "starter ready";

/** The variable of the connector's environment that holds its request, as JSON, so none of it shows on a command line. */
export const START_REQUEST_VARIABLE = "MIRADOR_START_REQUEST";

/** What a connector asks a starter to run, where, and with which environment. */
export interface StartRequest {
  workingDirectory: string;
  environment: Record<string, string>;
  command: string[];
}

/** How a started command ended: with a code of its own, or by a signal. */
export type StartEnded = { code: number } | { signal: string };

const KIND_BYTES = 1;
const LENGTH_BYTES = 4;
const HEADER_BYTES = KIND_BYTES + LENGTH_BYTES;

const KIND_VALUES = new Set<number>(Object.values(FRAME));

const joined = (first: Uint8Array, second: Uint8Array) => {
  const both = new Uint8Array(first.length + second.length);
  both.set(first);
  both.set(second, first.length);
  return both;
};

/** One frame's bytes: its kind, its payload's length as a big-endian unsigned integer, then its payload. */
export function frameOf(kind: FrameKind, payload: Uint8Array | string = new Uint8Array()): Uint8Array {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const frame = new Uint8Array(HEADER_BYTES + body.length);
  const header = new DataView(frame.buffer);
  header.setUint8(0, kind);
  header.setUint32(KIND_BYTES, body.length, false);
  frame.set(body, HEADER_BYTES);
  return frame;
}

/** Reads frames out of pushed bytes, holding an unfinished frame until the rest of it arrives. */
export class FrameReader {
  private held = new Uint8Array();

  push(bytes: Uint8Array): Frame[] {
    const held = joined(this.held, bytes);
    const frames: Frame[] = [];
    let from = 0;
    while (held.length - from >= HEADER_BYTES) {
      const header = new DataView(held.buffer, held.byteOffset + from, HEADER_BYTES);
      const kind = header.getUint8(0);
      const length = header.getUint32(KIND_BYTES, false);
      if (!KIND_VALUES.has(kind)) throw new Error(`a frame's kind byte ${kind} is not one of ${[...KIND_VALUES].join(", ")}`);
      if (length > MOST_FRAME_BYTES) throw new Error(`a frame of ${length} bytes is more than the ${MOST_FRAME_BYTES} allowed`);
      const payloadFrom = from + HEADER_BYTES;
      const payloadTo = payloadFrom + length;
      if (payloadTo > held.length) break;
      frames.push({ kind: kind as FrameKind, payload: held.slice(payloadFrom, payloadTo) });
      from = payloadTo;
    }
    this.held = held.slice(from);
    return frames;
  }
}

/** The text a payload holds, decoded as UTF-8. */
export const textOf = (payload: Uint8Array) => new TextDecoder().decode(payload);
