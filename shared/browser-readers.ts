import type { PersonMessageType } from "./person-messages.ts";
import { commitmentTo } from "./join-requests.ts";

/**
 * People without Mirador read a share in a browser, on the page Mirador serves at `/share/` of its public address. The
 * browser's identity is a key of its own, which signs the host's challenge on each connection; a browser new to a share
 * pairs by a number its reader tells the owner. Both ways a browser reaches a share, at the public address and peer to
 * peer, speak this on the share socket before Mirador's own protocol.
 */
export const SHARE_PAGE_PATH = "/share/";
/** Where the website serves the canvas shell and libraries for browsers reading peer to peer on its share page. */
export const SITE_CANVAS_ASSETS_PATH = "/canvas-assets";
export const SHARE_SOCKET_PATH = "/share/ws";

/** What the browser says on the share socket until it reads. */
export type ReaderSays =
  | { reader: { share: string; key: string } }
  | { signature: string; linkProof?: string }
  | { pair: { name: string; commitment: string } }
  | { nonce: string };

/** What the host says on the share socket until the browser reads; after `reading`, Mirador's own messages follow. */
export type HostSaysToReader = { challenge: string } | { pair: true } | { hostNonce: string } | { waiting: true } | { reading: true } | { refused: ReaderRefusal };

/**
 * `no-share`: the link's share stopped or never was. `denied`: the owner turned the browser away, or typed another
 * number. `busy`: too many browsers wait to read the share. `expired`: nobody let it in in time.
 */
export type ReaderRefusal = "no-share" | "unreadable" | "denied" | "busy" | "expired";

/** How long a browser waits for the owner to type its number. */
export const PAIRING_WAITS_MS = 10 * 60 * 1000;

const NONCE_BYTES = 32;
const SHARE_KEY_BYTES = 32;
const LINK_SECRET_BYTES = 32;
const LINK_PROOF_BYTES = 32;
/** An uncompressed P-256 public key in SubjectPublicKeyInfo. */
const READER_KEY_BYTES = 91;
/** ECDSA P-256 as WebCrypto signs: r then s, 32 bytes each. */
const SIGNATURE_BYTES = 64;
const READER_NAME_LENGTH = 60;
const NUMBER_DIGITS = 6;

const READER_KEY_ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGNING = { name: "ECDSA", hash: "SHA-256" } as const;

export const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Exactly so many bytes in unpadded base64url, and nothing else, so no two texts stand for one value. */
export const isBase64urlOf = (bytes: number, text: unknown): text is string =>
  typeof text === "string" && BASE64URL.test(text) && text.length === Math.ceil((bytes * 4) / 3) && base64url(fromBase64url(text)) === text;

export const isNonce = (text: unknown): text is string => isBase64urlOf(NONCE_BYTES, text);
export const isShareKey = (text: unknown): text is string => isBase64urlOf(SHARE_KEY_BYTES, text);
export const isLinkSecret = (text: unknown): text is string => isBase64urlOf(LINK_SECRET_BYTES, text);
export const isLinkProof = (text: unknown): text is string => isBase64urlOf(LINK_PROOF_BYTES, text);
export const isReaderKey = (text: unknown): text is string => isBase64urlOf(READER_KEY_BYTES, text);
export const isReaderSignature = (text: unknown): text is string => isBase64urlOf(SIGNATURE_BYTES, text);

export const newChallenge = () => base64url(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
export const newLinkSecret = () => base64url(crypto.getRandomValues(new Uint8Array(LINK_SECRET_BYTES)));

/** Proof that the browser holds the share's secret link parameter, bound to this connection and challenge. */
export async function linkSecretProof(shareKey: string, binding: string, challenge: string, linkSecret: string) {
  const text = ["mirador-browser-link", shareKey, binding, challenge, linkSecret].join("\n");
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** The page's own origin, when the browser reads at the public address. */
export const originBinding = (origin: string) => `origin ${origin}`;

/** Both ends of the DTLS a browser reads peer to peer over, the sidecar's fingerprint and the browser's, as uppercase hex. */
export const dtlsBinding = (sidecarFingerprint: string, browserFingerprint: string) => `dtls ${sidecarFingerprint} ${browserFingerprint}`;

/** What a browser signs: that it reads this share, on this connection, now. */
export const readerStatement = (shareKey: string, binding: string, challenge: string) => ["mirador-browser-reader", shareKey, binding, challenge].join("\n");

/**
 * The number the browser shows and the owner types. Each side's nonce is fixed before the other's is known, so neither
 * can try nonces until the numbers agree; it covers the share and the browser's key, so it lets in that browser alone.
 */
export async function browserPairingNumber(shareKey: string, readerKey: string, readerNonce: string, hostNonce: string) {
  const text = ["mirador-browser-pair", shareKey, readerKey, readerNonce, hostNonce].join("\n");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const number = new DataView(digest.buffer).getUint32(0) % 10 ** NUMBER_DIGITS;
  return String(number).padStart(NUMBER_DIGITS, "0");
}

/** What a browser's reader calls themselves: one line, not too long; null when nothing is left. */
export function readerName(text: unknown) {
  if (typeof text !== "string") return null;
  const name = text.replace(/\s+/g, " ").trim().slice(0, READER_NAME_LENGTH);
  return name || null;
}

export const shareLink = (origin: string, shareKey: string, linkSecret?: string | null) =>
  `${origin}${SHARE_PAGE_PATH}#k=${shareKey}${linkSecret ? `&s=${linkSecret}` : ""}`;

/** The share and optional link secret a link's fragment carries, or null when no valid share key is present. */
export function shareLinkInFragment(hash: string): { shareKey: string; linkSecret: string | null } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const shareKey = params.get("k");
  if (!isShareKey(shareKey)) return null;
  const secret = params.get("s");
  return { shareKey, linkSecret: isLinkSecret(secret) ? secret : null };
}

/** The share a link's fragment names, or null. */
export const shareKeyInFragment = (hash: string) => shareLinkInFragment(hash)?.shareKey ?? null;

/** A browser's own key: made once, kept by the browser, never readable by any page. */
export const newReaderKey = () => crypto.subtle.generateKey(READER_KEY_ALGORITHM, false, ["sign", "verify"]);

export const readerKeyText = async (key: CryptoKey) => base64url(new Uint8Array(await crypto.subtle.exportKey("spki", key)));

export const signReaderStatement = async (privateKey: CryptoKey, statement: string) =>
  base64url(new Uint8Array(await crypto.subtle.sign(SIGNING, privateKey, new TextEncoder().encode(statement))));

export async function readerSigned(readerKey: string, statement: string, signature: string) {
  if (!isReaderKey(readerKey) || !isReaderSignature(signature)) return false;
  try {
    const key = await crypto.subtle.importKey("spki", fromBase64url(readerKey), READER_KEY_ALGORITHM, false, ["verify"]);
    return await crypto.subtle.verify(SIGNING, key, fromBase64url(signature), new TextEncoder().encode(statement));
  } catch {
    return false;
  }
}

/** Whether a nonce is the one a browser committed to before it learned the host's. */
export const keptCommitment = async (commitment: string, nonce: string) => isNonce(nonce) && (await commitmentTo(nonce)) === commitment;

/** All a browser reading a share may send: what following it needs, and leaving. */
export const SENT_BY_BROWSER_READERS: ReadonlySet<string> = new Set([
  "ping",
  "presence",
  "room.subscribe",
  "room.unsubscribe",
  "room.leave",
  "conversation.subscribe",
  "conversation.unsubscribe",
  "conversation.load-earlier",
  "tool-raw-output.get",
  "room.shared-page.load",
  "room.started-from.load",
] satisfies PersonMessageType[]);
