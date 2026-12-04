import { base64url } from "./browser-readers.ts";

/**
 * A browser reads a share peer to peer over one WebRTC data channel to the owner's sidecar, which carries the share
 * socket's messages. Its offer and the sidecar's answer go through the broker's signaling, keyed by the share's key;
 * the host signs the answer with the share's private key, over both ends' DTLS fingerprints and the browser's nonce, so
 * the browser connects to the host holding the share's key alone.
 */

/** What the host signs with the share's key over its answer, which the browser checks before it connects. */
export const answerStatement = (shareKey: string, sidecarFingerprint: string, browserFingerprint: string, nonce: string) =>
  ["mirador-browser-answer", shareKey, sidecarFingerprint, browserFingerprint, nonce].join("\n");

const SHA_256_FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

/**
 * The SHA-256 fingerprint of an offer or answer of one data channel and one fingerprint, as uppercase hex, which both
 * ends sign over; null for anything else, so no two parsers can read different fingerprints from one description.
 */
export function onlyFingerprint(sdp: string): string | null {
  const lines = sdp.split(/\r?\n/);
  const sections = lines.filter((line) => line.startsWith("m="));
  const fingerprints = lines.filter((line) => line.startsWith("a=fingerprint:"));
  if (sections.length !== 1 || !sections[0].startsWith("m=application ") || fingerprints.length !== 1) return null;
  const [algorithm, hex] = fingerprints[0].slice("a=fingerprint:".length).trim().split(/\s+/);
  const fingerprint = hex?.toUpperCase() ?? "";
  return algorithm?.toLowerCase() === "sha-256" && SHA_256_FINGERPRINT.test(fingerprint) ? fingerprint : null;
}

const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));

/** Whether the share's key signed the answer: WebCrypto's Ed25519, over the raw public key the link names. */
export async function answerSigned(shareKey: string, sidecarFingerprint: string, browserFingerprint: string, nonce: string, signature: unknown) {
  if (typeof signature !== "string") return false;
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(shareKey), { name: "Ed25519" }, false, ["verify"]);
    const statement = new TextEncoder().encode(answerStatement(shareKey, sidecarFingerprint, browserFingerprint, nonce));
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64url(signature), statement);
  } catch {
    return false;
  }
}

export const newOfferNonce = () => base64url(crypto.getRandomValues(new Uint8Array(16)));

/** Each message goes as pieces of at most 64 KiB over the data channel, the first byte 1 on the last and 0 before it. */
export const MOST_PIECE_BYTES = 64 * 1024;
/** What the page takes in one message: a long history is large. */
export const MOST_MESSAGE_BYTES = 256 * 1024 * 1024;
const MORE = 0;
const LAST = 1;
/** The host's last word: it closed the socket with the code in the next two bytes, big-endian. */
const CLOSED = 2;

export function pieces(text: string): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const chunk = MOST_PIECE_BYTES - 1;
  const count = Math.max(1, Math.ceil(bytes.length / chunk));
  return Array.from({ length: count }, (_, index) => {
    const part = bytes.subarray(index * chunk, (index + 1) * chunk);
    const piece = new Uint8Array(part.length + 1);
    piece[0] = index === count - 1 ? LAST : MORE;
    piece.set(part, 1);
    return piece;
  });
}

/** What a piece made whole: a message, the code the host closed with, or nothing yet. */
export type Reassembled = { message: string } | { closedWith: number } | null;

/** The host's pieces put back together, refusing a message past MOST_MESSAGE_BYTES or a piece without its mark. */
export class Reassembly {
  private parts: Uint8Array[] = [];
  private size = 0;

  push(piece: Uint8Array): Reassembled {
    const [mark] = piece;
    if (mark === CLOSED && piece.length === 3) return { closedWith: (piece[1] << 8) | piece[2] };
    if (mark !== MORE && mark !== LAST) throw new Error("A piece came without its mark.");
    this.size += piece.length - 1;
    if (this.size > MOST_MESSAGE_BYTES) throw new Error("A message came larger than the page takes.");
    this.parts.push(piece.subarray(1));
    if (mark === MORE) return null;
    const whole = new Uint8Array(this.size);
    this.parts.reduce((at, part) => (whole.set(part, at), at + part.length), 0);
    this.parts = [];
    this.size = 0;
    return { message: new TextDecoder().decode(whole) };
  }
}
