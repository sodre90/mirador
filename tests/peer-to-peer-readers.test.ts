import { describe, expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { newShareKey } from "../host/share-keys.ts";
import { answerSigned, answerStatement, MOST_PIECE_BYTES, newOfferNonce, onlyFingerprint, pieces, Reassembly } from "../shared/peer-to-peer-readers.ts";

const FS = Array.from({ length: 32 }, () => "AB").join(":");
const FB = Array.from({ length: 32 }, () => "cd").join(":");
const description = (body: string) => `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n${body}`;
const DATA = `m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ${FB}\r\n`;

describe("a description's fingerprint", () => {
  test("is read, as uppercase hex, from one data channel with one SHA-256 fingerprint", () => {
    expect(onlyFingerprint(description(DATA))).toBe(FB.toUpperCase());
    expect(onlyFingerprint(description(DATA).replace(/\r\n/g, "\n"))).toBe(FB.toUpperCase());
  });

  test("is refused for media, two sections, two fingerprints, or another hash", () => {
    expect(onlyFingerprint(description(DATA.replace("m=application", "m=audio")))).toBeNull();
    expect(onlyFingerprint(description(DATA + DATA))).toBeNull();
    expect(onlyFingerprint(description(`${DATA}a=fingerprint:sha-256 ${FS}\r\n`))).toBeNull();
    expect(onlyFingerprint(description(DATA.replace("sha-256", "sha-1")))).toBeNull();
    expect(onlyFingerprint(description(DATA.replace(FB, "AB:CD")))).toBeNull();
  });
});

describe("the host's answer", () => {
  test("verifies in the browser when the share's key signed it over both fingerprints and the nonce, and only then", async () => {
    const share = newShareKey();
    const nonce = newOfferNonce();
    const privateKey = createPrivateKey({ key: Buffer.from(share.privateKey, "base64"), format: "der", type: "pkcs8" });
    const signature = sign(null, Buffer.from(answerStatement(share.publicKey, FS, FB, nonce)), privateKey).toString("base64url");
    expect(await answerSigned(share.publicKey, FS, FB, nonce, signature)).toBe(true);
    expect(await answerSigned(share.publicKey, FB, FS, nonce, signature)).toBe(false);
    expect(await answerSigned(share.publicKey, FS, FB, newOfferNonce(), signature)).toBe(false);
    expect(await answerSigned(newShareKey().publicKey, FS, FB, nonce, signature)).toBe(false);
    expect(await answerSigned(share.publicKey, FS, FB, nonce, "not a signature")).toBe(false);
    expect(await answerSigned(share.publicKey, FS, FB, nonce, undefined)).toBe(false);
  });
});

describe("pieces over the data channel", () => {
  test("carry a message of any size whole, each at most 64 KiB and marked last at the end", () => {
    const long = "é".repeat(100_000);
    const sent = pieces(long);
    expect(sent.length).toBe(4);
    expect(sent.every((piece) => piece.length <= MOST_PIECE_BYTES)).toBe(true);
    expect(sent.map((piece) => piece[0])).toEqual([0, 0, 0, 1]);
    const reassembly = new Reassembly();
    expect(sent.map((piece) => reassembly.push(piece))).toEqual([null, null, null, { message: long }]);
    expect(pieces("")).toEqual([new Uint8Array([1])]);
    expect(new Reassembly().push(new Uint8Array([1]))).toEqual({ message: "" });
  });

  test("end with the code the host closed with, and a piece without its mark is refused", () => {
    expect(new Reassembly().push(new Uint8Array([2, 0x0f, 0xa3]))).toEqual({ closedWith: 4003 });
    expect(() => new Reassembly().push(new Uint8Array([7, 1]))).toThrow();
    expect(() => new Reassembly().push(new Uint8Array([]))).toThrow();
  });
});
