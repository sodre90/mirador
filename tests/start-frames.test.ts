import { expect, test } from "bun:test";
import { FRAME, FrameReader, frameOf, MOST_FRAME_BYTES, type FrameKind } from "../host/sandbox/in-vm/start-frames.ts";

const EVERY_KIND: FrameKind[] = Object.values(FRAME);

const framesToSend = EVERY_KIND.map((kind) => {
  const text = `kind ${kind} carries this`;
  return { kind, payload: new TextEncoder().encode(text), wire: frameOf(kind, text) };
});

const expectedFrames = framesToSend.map(({ kind, payload }) => ({ kind, payload }));

const joined = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

test("frames of every kind come out as they went in, whole, together or byte by byte", () => {
  const pushedWhole = framesToSend.map(({ wire }) => new FrameReader().push(wire));
  expect(pushedWhole).toEqual(framesToSend.map(({ kind, payload }) => [{ kind, payload }]));

  const allAtOnce = joined(framesToSend.map(({ wire }) => wire));
  expect(new FrameReader().push(allAtOnce)).toEqual(expectedFrames);

  const reader = new FrameReader();
  const oneByteAtATime = [...allAtOnce].flatMap((byte) => reader.push(Uint8Array.of(byte)));
  expect(oneByteAtATime).toEqual(expectedFrames);
});

test("FrameReader throws for a length over MOST_FRAME_BYTES and for an unknown kind byte", () => {
  const tooLong = new Uint8Array(5);
  const header = new DataView(tooLong.buffer);
  header.setUint8(0, FRAME.stdout);
  header.setUint32(1, MOST_FRAME_BYTES + 1);
  expect(() => new FrameReader().push(tooLong)).toThrow();

  const unknownKind = frameOf(FRAME.stdout, "is this one known?");
  unknownKind[0] = 9;
  expect(() => new FrameReader().push(unknownKind)).toThrow();
});
