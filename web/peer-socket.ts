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
/** Once STUN returns a server-reflexive candidate, send the offer after this grace rather than waiting out slow interfaces. */
const GATHERING_GRACE_AFTER_SRFLX_MS = 300;
const SIGNALING_WAITS_MS = 15_000;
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

/** The browser's one offer through the broker's signaling, and the host's answer to it. */
function answered(signal: string, offer: { to: string; nonce: string; sdp: string }) {
  return new Promise<Answer>((resolve, reject) => {
    const socket = new WebSocket(signal);
    const timer = setTimeout(() => {
      socket.close();
      reject(new ShareUnreachable("no answer"));
    }, SIGNALING_WAITS_MS);
    const settle = (settled: () => void) => {
      clearTimeout(timer);
      settled();
      socket.close();
    };
    socket.onmessage = (event) => {
      const said = JSON.parse(String(event.data)) as { challenge?: string; answer?: Answer; refused?: { why: string } };
      if (said.challenge) socket.send(JSON.stringify({ offer }));
      else if (said.answer) settle(() => resolve(said.answer!));
      else settle(() => reject(new ShareUnreachable(said.refused?.why ?? "refused")));
    };
    socket.onclose = () => settle(() => reject(new ShareUnreachable("signaling closed")));
  });
}

export function gathered(peer: RTCPeerConnection, waitsMs = GATHERING_WAITS_MS, graceAfterSrflxMs = GATHERING_GRACE_AFTER_SRFLX_MS) {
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
      if (!graceTimer && (event.candidate.type === "srflx" || / typ srflx\b/.test(event.candidate.candidate))) {
        graceTimer = setTimeout(finish, graceAfterSrflxMs);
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
  /** Set when the host answered but WebRTC found no path between the two networks, as behind two strict NATs with no relay. */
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
    const peer = new RTCPeerConnection({ iceServers: iceServers.map((urls) => ({ urls })) });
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
    await gathered(peer);
    const offer = peer.localDescription!.sdp;
    const browserFingerprint = onlyFingerprint(offer);
    if (!browserFingerprint) throw new Error("This browser's offer is not one data channel with one SHA-256 fingerprint.");
    const nonce = newOfferNonce();
    const { sdp, signature } = await answered(signal, { to: shareKey, nonce, sdp: offer });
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
