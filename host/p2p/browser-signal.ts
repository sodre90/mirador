import { createPrivateKey, sign } from "node:crypto";
import { isShareKey } from "../../shared/browser-readers.ts";
import { answerStatement } from "../../shared/peer-to-peer-readers.ts";
import type { ProvenAddress, SidecarOnBrowser } from "./sidecar.ts";

/** A live share browsers may read peer to peer: its public key, which the broker routes their offers by, and the private half that signs for it. */
export interface SignedShare {
  publicKey: string;
  privateKey: string;
}

/** A browser the sidecar answered: the share it offered to read, the DTLS fingerprints signed over, and where the broker saw it. */
export interface AnsweredBrowser {
  shareKey: string;
  fingerprints: string;
  address: string;
}

export interface BrowserSignalTiming {
  pingEveryMs: number;
  /** The broker closes a host silent for 60 s; a host that heard nothing back in this long takes its connection for lost. */
  silentForMs: number;
  /** An offer the sidecar hasn't answered in this long is refused; the broker tells its browser the host is offline after 10 s. */
  answerWithinMs: number;
  /** The sidecar gives a browser 15 s to connect, after which its data channel never opens. */
  bridgedWithinMs: number;
  firstRetryMs: number;
  lastRetryMs: number;
}

const TIMING: BrowserSignalTiming = { pingEveryMs: 25_000, silentForMs: 60_000, answerWithinMs: 9_000, bridgedWithinMs: 20_000, firstRetryMs: 1_000, lastRetryMs: 30_000 };
/** The broker takes as many offers waiting for one host. */
const MOST_OFFERS_WAITING = 8;
const OFFER_NONCE = /^[A-Za-z0-9_-]{22}$/;
const MOST_SDP_CHARACTERS = 16 * 1024;

interface WaitingOffer {
  from: string;
  shareKey: string;
  nonce: string;
  address: string;
  timer: ReturnType<typeof setTimeout>;
}

type BrokerSays = { challenge: string; checksAddresses: boolean } | { offer: { from: string; to: string; nonce: string; sdp: string; address: string } };

function brokerSays(raw: string): BrokerSays | null {
  try {
    const said: unknown = JSON.parse(raw);
    if (typeof said !== "object" || said === null) return null;
    if ("challenge" in said && typeof said.challenge === "string") return { challenge: said.challenge, checksAddresses: "addresses" in said && said.addresses === true };
    const offer = "offer" in said ? (said.offer as Record<string, unknown> | null) : null;
    const fields = offer && [offer.from, offer.to, offer.nonce, offer.sdp, offer.address];
    return fields?.every((field) => typeof field === "string") ? { offer: offer as { from: string; to: string; nonce: string; sdp: string; address: string } } : null;
  } catch {
    return null;
  }
}

const signedBy = (privateKey: string, statement: string) => sign(null, Buffer.from(statement), createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" })).toString("base64url");

/** What the host signs with a share's key over the broker's challenge, so the broker routes that share's offers to it alone. */
export const registrationStatement = (challenge: string, shareKey: string) => `mirador-signal\n${challenge}\n${shareKey}`;

/**
 * The host's connection to the broker's signaling, held while browsers may read a share peer to peer: it registers
 * each live share's key, signed over the broker's challenge, hands the offers browsers send to the sidecar, and signs
 * the sidecar's answers with the share's key. A browser whose data channel then opens is known by its id and
 * fingerprints when it reaches the host's share socket. The connection pings every 25 s and comes back, slower each
 * time, while there are shares to register. A broker that checks them hears where the internet sees the sidecar, as
 * its own STUN answers proved, so its relay may send there.
 */
export class BrowserSignal {
  private socket: WebSocket | null = null;
  private challenge: string | null = null;
  private brokerChecksAddresses = false;
  private proven: ProvenAddress[] = [];
  private readonly registered = new Map<string, string>();
  private readonly waiting = new Map<string, WaitingOffer>();
  private readonly answered = new Map<string, AnsweredBrowser & { timer: ReturnType<typeof setTimeout> }>();
  private retryAfter: number;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pinging: ReturnType<typeof setInterval> | null = null;
  private lastHeard = 0;
  private openedAt = 0;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly liveShares: () => SignedShare[],
    private readonly sidecar: { offer(offer: { id: string; sdp: string }): void; close(id: string): void },
    private readonly log: (line: string) => void = (line) => console.log(`browsers: ${line}`),
    private readonly timing: BrowserSignalTiming = TIMING,
  ) {
    this.retryAfter = timing.firstRetryMs;
  }

  /** Registers the shares that went live and unregisters the ones that ended; connects for the first and lets go after the last. */
  sharesChanged() {
    if (this.stopped) return;
    const shares = this.liveShares();
    if (shares.length === 0) return this.disconnect();
    if (!this.socket && !this.retryTimer) return this.connect();
    if (this.challenge === null) return;
    const live = new Map(shares.map(({ publicKey, privateKey }) => [publicKey, privateKey]));
    [...this.registered.keys()].filter((key) => !live.has(key)).forEach((key) => this.unregister(key));
    shares.filter(({ publicKey }) => !this.registered.has(publicKey)).forEach((share) => this.register(share));
  }

  /** What the sidecar said of an offer: its answer goes back signed, its failure as the browser being refused; or where it is, kept for each connection. */
  heardFromSidecar(said: SidecarOnBrowser) {
    if ("proven" in said) {
      this.proven = said.proven;
      return this.tellAddresses();
    }
    if ("answered" in said) return this.answer(said.answered);
    const { id } = "failed" in said ? said.failed : said.closed;
    const waiting = this.waiting.get(id);
    if (waiting) {
      if ("failed" in said) this.log(`the sidecar could not answer a browser: ${said.failed.why}`);
      this.dropWaiting(id);
      this.tell({ refused: { to: waiting.from, why: "busy" } });
    }
    this.dropAnswered(id);
  }

  /** The browser the sidecar bridged, when it is one it answered with these fingerprints; known once only. */
  bridged(id: string, fingerprints: string): AnsweredBrowser | null {
    const answered = this.answered.get(id);
    if (!answered || answered.fingerprints !== fingerprints) return null;
    this.dropAnswered(id);
    const { shareKey, address } = answered;
    return { shareKey, fingerprints, address };
  }

  stop() {
    this.stopped = true;
    this.disconnect();
  }

  private connect() {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    this.lastHeard = Date.now();
    this.openedAt = this.lastHeard;
    const heard = () => (this.lastHeard = Date.now());
    socket.addEventListener("open", () => {
      heard();
      this.pinging = setInterval(() => this.ping(socket), this.timing.pingEveryMs);
    });
    socket.addEventListener("pong", heard);
    socket.addEventListener("message", (event) => {
      heard();
      if (this.socket === socket) this.heard(String(event.data));
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) this.connectionLost();
    });
  }

  private ping(socket: WebSocket) {
    if (Date.now() - this.lastHeard > this.timing.silentForMs) return socket.close();
    (socket as unknown as import("bun").WebSocket).ping();
  }

  private heard(raw: string) {
    const said = brokerSays(raw);
    if (!said) return;
    if ("challenge" in said) {
      this.challenge = said.challenge;
      this.brokerChecksAddresses = said.checksAddresses;
      this.registered.clear();
      this.liveShares().forEach((share) => this.register(share));
      this.tellAddresses();
    } else this.offered(said.offer);
  }

  private offered({ from, to, nonce, sdp, address }: { from: string; to: string; nonce: string; sdp: string; address: string }) {
    if (!OFFER_NONCE.test(nonce) || sdp.length > MOST_SDP_CHARACTERS || address.length > 64) return this.tell({ refused: { to: from, why: "busy" } });
    if (!isShareKey(to) || !this.registered.has(to)) return this.tell({ refused: { to: from, why: "unknown" } });
    if (this.waiting.size >= MOST_OFFERS_WAITING) return this.tell({ refused: { to: from, why: "busy" } });
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      this.dropWaiting(id);
      this.sidecar.close(id);
      this.tell({ refused: { to: from, why: "busy" } });
    }, this.timing.answerWithinMs);
    this.waiting.set(id, { from, shareKey: to, nonce, address, timer });
    this.sidecar.offer({ id, sdp });
  }

  private answer({ id, sdp, fingerprint, remoteFingerprint }: { id: string; sdp: string; fingerprint: string; remoteFingerprint: string }) {
    const waiting = this.waiting.get(id);
    const privateKey = waiting && this.registered.get(waiting.shareKey);
    if (!waiting || !privateKey) return this.sidecar.close(id);
    this.dropWaiting(id);
    const signature = signedBy(privateKey, answerStatement(waiting.shareKey, fingerprint, remoteFingerprint, waiting.nonce));
    this.tell({ answer: { to: waiting.from, sdp, signature } });
    const timer = setTimeout(() => this.dropAnswered(id), this.timing.bridgedWithinMs);
    this.answered.set(id, { shareKey: waiting.shareKey, fingerprints: `${fingerprint} ${remoteFingerprint}`, address: waiting.address, timer });
  }

  private register({ publicKey, privateKey }: SignedShare) {
    if (this.challenge === null) return;
    this.registered.set(publicKey, privateKey);
    this.tell({ register: { key: publicKey, signature: signedBy(privateKey, registrationStatement(this.challenge, publicKey)) } });
  }

  private tellAddresses() {
    if (this.challenge !== null && this.brokerChecksAddresses && this.proven.length > 0) this.tell({ addresses: this.proven });
  }

  private unregister(key: string) {
    this.registered.delete(key);
    this.tell({ unregister: { key } });
  }

  private tell(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private dropWaiting(id: string) {
    clearTimeout(this.waiting.get(id)?.timer);
    this.waiting.delete(id);
  }

  private dropAnswered(id: string) {
    clearTimeout(this.answered.get(id)?.timer);
    this.answered.delete(id);
  }

  /** The broker tells the browsers whose offers waited that the host is offline, so they are forgotten here too. */
  private forgetConnection() {
    if (this.pinging) clearInterval(this.pinging);
    this.pinging = null;
    this.challenge = null;
    this.brokerChecksAddresses = false;
    this.registered.clear();
    [...this.waiting.keys()].forEach((id) => {
      this.dropWaiting(id);
      this.sidecar.close(id);
    });
  }

  private connectionLost() {
    const lasted = Date.now() - this.openedAt;
    this.socket = null;
    this.forgetConnection();
    if (this.stopped || this.liveShares().length === 0) return;
    if (lasted > this.timing.silentForMs) this.retryAfter = this.timing.firstRetryMs;
    const delay = this.retryAfter * (0.5 + Math.random() / 2);
    this.retryAfter = Math.min(this.retryAfter * 2, this.timing.lastRetryMs);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.sharesChanged();
    }, delay);
  }

  private disconnect() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.forgetConnection();
    socket?.close();
  }
}
