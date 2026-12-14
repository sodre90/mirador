import { dtlsBinding } from "../shared/browser-readers.ts";
import { answerSigned, newOfferNonce, onlyFingerprint, pieces, Reassembly } from "../shared/peer-to-peer-readers.ts";

/** Where the website's share page reads peer to peer: the broker's signaling, and the STUN servers that tell the browser where the internet sees it. */
export interface PeerToPeerReading {
  signal: string;
  iceServers: string[];
}

/** Named by the website's share page in a meta tag, which its policy lets no script write; Mirador's own share page at its address names none, and reads over a WebSocket. */
function readingNamedOnThePage(): PeerToPeerReading | null {
  const named = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="mirador-share"]')?.content;
  try {
    return named ? (JSON.parse(named) as PeerToPeerReading) : null;
  } catch {
    return null;
  }
}

export const peerToPeerReading = readingNamedOnThePage();

/** The browser sends its offer once it has gathered its candidates, or after this long with those it has. */
const GATHERING_WAITS_MS = 3_000;
/** Once the candidate awaited arrives (the relay's when the broker gave one, else STUN's), send the offer after this grace rather than waiting out slow interfaces. */
const GATHERING_GRACE_MS = 300;
const SIGNALING_WAITS_MS = 15_000;
/** The broker asks its other machines where the share's host is for up to 2 s, and checks once a second. */
const RELAY_WAITS_MS = 5_000;
/** The sidecar gives an unconnected browser 15 s; stopping here lets the page report no-path and retry instead of waiting 30+ s. */
const CONNECTING_WAITS_MS = 16_000;
/** The close code of a connection that could not be made, as a WebSocket's. */
const ABNORMAL_CLOSURE = 1006;
/** Past these, a connection that fails failed on top of a path ICE found, as in DTLS, not for want of one. */
const ICE_FOUND_A_PATH: RTCIceConnectionState[] = ["connected", "completed"];

/** The broker said the host is offline, doesn't answer for the share, or is busy: the reader is told, and the page tries again. */
export class ShareUnreachable extends Error {}

interface Answer {
  sdp: string;
  signature: unknown;
}

interface Offer {
  to: string;
  nonce: string;
  sdp: string;
}

interface BrokerSays {
  challenge?: string;
  relay?: { ice_servers: RTCIceServer[] };
  answer?: Answer;
  refused?: { why: string };
}

/** A connection to the broker's signaling, read one message at a time. */
class BrokerSocket {
  private readonly socket: WebSocket;
  private readonly unread: BrokerSays[] = [];
  private reader: ((said: BrokerSays | null) => void) | null = null;
  open = true;

  constructor(signal: string) {
    this.socket = new WebSocket(signal);
    this.socket.onmessage = (event) => this.heard(JSON.parse(String(event.data)) as BrokerSays);
    this.socket.onclose = () => {
      this.open = false;
      this.heard(null);
    };
  }

  /** What the broker says next, or null once it closed or `waitsMs` passed. */
  next(waitsMs: number) {
    if (this.unread.length) return Promise.resolve(this.unread.shift()!);
    if (!this.open) return Promise.resolve(null);
    return new Promise<BrokerSays | null>((resolve) => {
      const timer = setTimeout(() => this.read(null), waitsMs);
      this.reader = (said) => {
        clearTimeout(timer);
        this.reader = null;
        resolve(said);
      };
    });
  }

  say(message: unknown) {
    this.socket.send(JSON.stringify(message));
  }

  close() {
    this.socket.close();
  }

  private read(said: BrokerSays | null) {
    this.reader?.(said);
  }

  private heard(said: BrokerSays | null) {
    if (this.reader) this.read(said);
    else if (said) this.unread.push(said);
  }
}

async function challenged(signal: string) {
  const broker = new BrokerSocket(signal);
  if (!(await broker.next(SIGNALING_WAITS_MS))?.challenge) {
    broker.close();
    throw new ShareUnreachable("signaling closed");
  }
  return broker;
}

/** The browser's one offer, and the host's answer to it, which ends the connection; a relay said too late to use is passed over. */
async function answeredOver(broker: BrokerSocket, offer: Offer): Promise<Answer> {
  broker.say({ offer });
  const deadline = Date.now() + SIGNALING_WAITS_MS;
  let said: BrokerSays | null;
  do said = await broker.next(Math.max(0, deadline - Date.now()));
  while (said && !said.answer && !said.refused);
  broker.close();
  if (said?.answer) return said.answer;
  throw new ShareUnreachable(said?.refused?.why ?? (said ? "refused" : "no answer"));
}

/** The broker's signaling for one reading: the relay it lets the browser use, then the host's answer to its offer. */
interface Introduction {
  relay: RTCIceServer[];
  answered(offer: Offer): Promise<Answer>;
  close(): void;
}

/** Names the share to the broker, which says what relay reaches its host; a broker from before relays closes the connection on that, and the offer then goes over a new one. */
async function introduced(signal: string, shareKey: string): Promise<Introduction> {
  const broker = await challenged(signal);
  broker.say({ hello: { to: shareKey } });
  const said = await broker.next(RELAY_WAITS_MS);
  if (broker.open || said) {
    return { relay: said?.relay?.ice_servers ?? [], answered: (offer) => answeredOver(broker, offer), close: () => broker.close() };
  }
  return { relay: [], answered: async (offer) => answeredOver(await challenged(signal), offer), close: () => {} };
}

/** Waits for the candidate awaited, the relay's or STUN's, and a short grace after it, or for gathering to end, or `waitsMs`. */
export function gathered(peer: RTCPeerConnection, waitsMs = GATHERING_WAITS_MS, graceMs = GATHERING_GRACE_MS, awaited: "srflx" | "relay" = "srflx") {
  return new Promise<void>((resolve) => {
    if (peer.iceGatheringState === "complete") return resolve();
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      peer.removeEventListener("icegatheringstatechange", onState);
      peer.removeEventListener("icecandidate", onCandidate);
      resolve();
    };
    const onState = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) return finish();
      if (!graceTimer && (event.candidate.type === awaited || new RegExp(` typ ${awaited}\\b`).test(event.candidate.candidate))) {
        graceTimer = setTimeout(finish, graceMs);
      }
    };
    const timer = setTimeout(finish, waitsMs);
    peer.addEventListener("icegatheringstatechange", onState);
    peer.addEventListener("icecandidate", onCandidate);
  });
}

/**
 * The part of a WebSocket the page's connection uses, carried over a WebRTC data channel to the owner's sidecar, which
 * bridges it to the host's share socket. The host's answer is checked against the share's key before the browser
 * connects; `binding`, both ends' DTLS fingerprints, is what the reader's key signs the host's challenge over.
 */
export class PeerSocket {
  readyState: number = WebSocket.CONNECTING;
  binding = "";
  /** Set when the broker or the host couldn't be reached, as against the connection ending after it was made. */
  unreachable = false;
  /** Set when the host answered but WebRTC found no path between the two networks, as behind two strict NATs the broker's relay couldn't bridge either. */
  noPath = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  private peer: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private readonly reassembly = new Reassembly();
  private closedWith: number | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(shareKey: string, reading: PeerToPeerReading, private readonly connectTimeoutMs = CONNECTING_WAITS_MS) {
    void this.connect(shareKey, reading).catch((problem) => {
      this.unreachable = problem instanceof ShareUnreachable;
      this.closed(ABNORMAL_CLOSURE);
    });
  }

  send(text: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    pieces(text).forEach((piece) => this.channel!.send(piece as Uint8Array<ArrayBuffer>));
  }

  close() {
    this.closed(1000);
  }

  private async connect(shareKey: string, { signal, iceServers }: PeerToPeerReading) {
    const introduction = await introduced(signal, shareKey);
    if (this.readyState === WebSocket.CLOSED) return introduction.close();
    const { relay } = introduction;
    const peer = new RTCPeerConnection({ iceServers: [...iceServers.map((urls) => ({ urls })), ...relay] });
    this.peer = peer;
    const channel = peer.createDataChannel("share");
    channel.binaryType = "arraybuffer";
    this.channel = channel;
    channel.onopen = () => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.clearConnectTimer();
      this.readyState = WebSocket.OPEN;
      this.onopen?.();
    };
    channel.onmessage = (event) => this.heard(new Uint8Array(event.data as ArrayBuffer));
    channel.onclose = () => this.closed(this.closedWith ?? ABNORMAL_CLOSURE);
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed" && this.readyState === WebSocket.CONNECTING && !ICE_FOUND_A_PATH.includes(peer.iceConnectionState)) this.noPath = true;
      if (peer.connectionState === "failed" || peer.connectionState === "closed") this.closed(this.closedWith ?? ABNORMAL_CLOSURE);
    };
    await peer.setLocalDescription(await peer.createOffer());
    await gathered(peer, GATHERING_WAITS_MS, GATHERING_GRACE_MS, relay.length ? "relay" : "srflx");
    const offer = peer.localDescription!.sdp;
    const browserFingerprint = onlyFingerprint(offer);
    if (!browserFingerprint) {
      introduction.close();
      throw new Error("This browser's offer is not one data channel with one SHA-256 fingerprint.");
    }
    const nonce = newOfferNonce();
    const { sdp, signature } = await introduction.answered({ to: shareKey, nonce, sdp: offer });
    const sidecarFingerprint = onlyFingerprint(String(sdp));
    if (!sidecarFingerprint || !(await answerSigned(shareKey, sidecarFingerprint, browserFingerprint, nonce, signature))) throw new Error("The answer is not signed by the share's key.");
    if (this.readyState === WebSocket.CLOSED) return;
    this.binding = dtlsBinding(sidecarFingerprint, browserFingerprint);
    await peer.setRemoteDescription({ type: "answer", sdp });
    if (this.readyState !== WebSocket.CONNECTING) return;
    this.connectTimer = setTimeout(() => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      if (!ICE_FOUND_A_PATH.includes(peer.iceConnectionState)) this.noPath = true;
      this.closed(this.closedWith ?? ABNORMAL_CLOSURE);
    }, this.connectTimeoutMs);
  }

  private clearConnectTimer() {
    if (!this.connectTimer) return;
    clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private heard(piece: Uint8Array) {
    try {
      const made = this.reassembly.push(piece);
      if (made && "message" in made) this.onmessage?.({ data: made.message });
      else if (made) {
        this.closedWith = made.closedWith;
        this.closed(made.closedWith);
      }
    } catch {
      this.closed(ABNORMAL_CLOSURE);
    }
  }

  private closed(code: number) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.clearConnectTimer();
    this.readyState = WebSocket.CLOSED;
    this.channel?.close();
    this.peer?.close();
    this.onclose?.({ code });
  }
}
