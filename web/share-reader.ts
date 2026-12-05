import {
  browserPairingNumber,
  isLinkSecret,
  linkSecretProof,
  newReaderKey,
  readerKeyText,
  readerStatement,
  SHARE_PAGE_PATH,
  shareLinkInFragment,
  signReaderStatement,
  type HostSaysToReader,
  type ReaderRefusal,
  type ReaderSays,
} from "../shared/browser-readers.ts";
import { commitmentTo, newNonce } from "../shared/join-requests.ts";

/** The page Mirador serves at its public address for people without Mirador to read a share at. */
export const readsAShare = globalThis.location?.pathname === SHARE_PAGE_PATH;

/**
 * `naming`: new to the share, the browser asks its reader's name before it asks to read. `waiting`: the owner is to type
 * the number it shows. `ended`: it read, until the share stopped or the owner stopped it reading. `unreachable`: read
 * peer to peer, the owner's Mirador doesn't answer for the share now, so the page tries again. `no-path`: read peer to
 * peer, the owner's Mirador answered but WebRTC found no way between the two networks; the page tries again. `no-link`:
 * the page was opened without a share's link.
 */
export type ReaderPhase =
  | { at: "connecting" }
  | { at: "naming" }
  | { at: "asking" }
  | { at: "waiting"; number: string }
  | { at: "reading" }
  | { at: "refused"; why: ReaderRefusal }
  | { at: "ended" }
  | { at: "unreachable" }
  | { at: "no-path" }
  | { at: "no-link" };

const KEY_DATABASE = "mirador-share-reader";
const KEY_STORE = "keys";
const SHARE_KEY_SAVED = "mirador-share-key";
const LINK_SECRET_PREFIX = "mirador-share-secret:";

function keyDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(KEY_DATABASE, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(KEY_STORE);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const readerKeyFor = (shareKey: string) => `reader:${shareKey}`;

/**
 * This browser's own key for reading the share, made the first time it reads it and kept, its private half unreadable
 * by any page. Each share gets a key of its own: every owner's shares are read on one origin, and owners must not tell
 * that their readers are the same browser.
 */
export async function readerKeys(shareKey: string): Promise<CryptoKeyPair> {
  const database = await keyDatabase();
  const kept = (await done(database.transaction(KEY_STORE).objectStore(KEY_STORE).get(readerKeyFor(shareKey)))) as CryptoKeyPair | undefined;
  if (kept) return kept;
  const made = await newReaderKey();
  await done(database.transaction(KEY_STORE, "readwrite").objectStore(KEY_STORE).put(made, readerKeyFor(shareKey)));
  return made;
}

function savedLinkSecret(shareKey: string) {
  try {
    const stored = sessionStorage.getItem(`${LINK_SECRET_PREFIX}${shareKey}`);
    return isLinkSecret(stored) ? stored : null;
  } catch {
    return null;
  }
}

function rememberLinkSecret(shareKey: string, linkSecret: string | null) {
  try {
    if (linkSecret) sessionStorage.setItem(`${LINK_SECRET_PREFIX}${shareKey}`, linkSecret);
    else sessionStorage.removeItem(`${LINK_SECRET_PREFIX}${shareKey}`);
  } catch {}
}

/**
 * The link's share and optional access secret, kept across reloads after the page moves on from its fragment. The tab
 * keeps them, not the browser, so a tab goes on reading its own share whichever another tab opened since.
 */
export function linkedShare(): { shareKey: string; linkSecret: string | null } | null {
  const inLink = shareLinkInFragment(location.hash);
  if (inLink) {
    sessionStorage.setItem(SHARE_KEY_SAVED, inLink.shareKey);
    rememberLinkSecret(inLink.shareKey, inLink.linkSecret);
    return inLink;
  }
  const savedKey = shareLinkInFragment(`#k=${sessionStorage.getItem(SHARE_KEY_SAVED) ?? ""}`)?.shareKey ?? null;
  return savedKey ? { shareKey: savedKey, linkSecret: savedLinkSecret(savedKey) } : null;
}

/**
 * The browser's side of the share socket before it reads: it names the share and its key, signs the host's challenge
 * (with proof of the link's secret when one was given), and, new to the share, pairs by the number it shows; then the
 * host's own messages follow.
 */
class ShareReader {
  phase: ReaderPhase = { at: "connecting" };
  /** Whether what the host says now is Mirador's own protocol. */
  reads = false;
  readonly shareKey: string | null;
  private readonly linkSecret: string | null;
  private readonly listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private binding = "";
  private keys: CryptoKeyPair | null = null;
  private readerKey = "";
  private nonce = "";

  constructor() {
    const linked = readsAShare ? linkedShare() : null;
    this.shareKey = linked?.shareKey ?? null;
    this.linkSecret = linked?.linkSecret ?? null;
    if (readsAShare && !this.shareKey) this.phase = { at: "no-link" };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  current = () => this.phase;

  /** `binding` ties the reader key's signature to this connection: the page's origin, or both ends of its DTLS. */
  async begin(socket: WebSocket, binding: string) {
    this.socket = socket;
    this.binding = binding;
    this.reads = false;
    if (!this.shareKey) return socket.close();
    this.keys ??= await readerKeys(this.shareKey);
    this.readerKey ||= await readerKeyText(this.keys.publicKey);
    this.say({ reader: { share: this.shareKey, key: this.readerKey } });
  }

  /** Takes the turn to reading at once, so the host's messages after it are Mirador's own. */
  heard(said: HostSaysToReader) {
    if ("reading" in said) {
      this.reads = true;
      return this.moveTo({ at: "reading" });
    }
    if ("refused" in said) return this.moveTo({ at: "refused", why: said.refused });
    if ("pair" in said) return this.moveTo({ at: "naming" });
    if ("challenge" in said) return void this.sign(said.challenge);
    if ("hostNonce" in said) return void this.reveal(said.hostNonce);
  }

  askToRead(name: string) {
    this.nonce = newNonce();
    this.moveTo({ at: "asking" });
    void commitmentTo(this.nonce).then((commitment) => this.say({ pair: { name, commitment } }));
  }

  ended() {
    this.reads = false;
    this.moveTo({ at: "ended" });
  }

  unreachable() {
    this.reads = false;
    this.moveTo({ at: "unreachable" });
  }

  noPath() {
    this.reads = false;
    this.moveTo({ at: "no-path" });
  }

  get refused() {
    return this.phase.at === "refused" || this.phase.at === "ended" || this.phase.at === "no-link";
  }

  private async sign(challenge: string) {
    const statement = readerStatement(this.shareKey!, this.binding, challenge);
    const signature = await signReaderStatement(this.keys!.privateKey, statement);
    const linkProof = this.linkSecret ? await linkSecretProof(this.shareKey!, this.binding, challenge, this.linkSecret) : undefined;
    this.say({ signature, ...(linkProof && { linkProof }) });
  }

  private async reveal(hostNonce: string) {
    this.say({ nonce: this.nonce });
    this.moveTo({ at: "waiting", number: await browserPairingNumber(this.shareKey!, this.readerKey, this.nonce, hostNonce) });
  }

  private say(said: ReaderSays) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(said));
  }

  private moveTo(phase: ReaderPhase) {
    this.phase = phase;
    this.listeners.forEach((listener) => listener());
  }
}

export const shareReader = new ShareReader();
