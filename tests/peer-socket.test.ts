import { afterEach, expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { newShareKey } from "../host/share-keys.ts";
import { answerStatement } from "../shared/peer-to-peer-readers.ts";
import { gathered, PeerSocket } from "../web/peer-socket.ts";

const BROWSER_FP = Array.from({ length: 32 }, () => "AA").join(":");
const SIDECAR_FP = Array.from({ length: 32 }, () => "BB").join(":");
const sdpWith = (fingerprint: string) =>
  `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ${fingerprint}\r\n`;

class FakePeerConnection extends EventTarget {
  iceGatheringState: RTCIceGatheringState = "gathering";
  iceConnectionState: RTCIceConnectionState = "checking";
  connectionState: RTCPeerConnectionState = "connecting";
  localDescription: { type: "offer"; sdp: string } | null = null;
  onconnectionstatechange: (() => void) | null = null;
  closed = false;

  createDataChannel() {
    return { binaryType: "arraybuffer", onopen: null, onmessage: null, onclose: null, send: () => {}, close: () => {} };
  }
  async createOffer() {
    return { type: "offer" as const, sdp: sdpWith(BROWSER_FP) };
  }
  async setLocalDescription(description: { type: "offer"; sdp: string }) {
    this.localDescription = description;
    this.iceGatheringState = "complete";
  }
  async setRemoteDescription() {}
  close() {
    this.closed = true;
  }
}

const originalPeerConnection = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
afterEach(() => {
  if (originalPeerConnection) Object.defineProperty(globalThis, "RTCPeerConnection", originalPeerConnection);
  else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
});

test("gathered finishes shortly after a server-reflexive candidate arrives instead of waiting out slow interfaces", async () => {
  const peer = new FakePeerConnection();
  const started = Date.now();
  const waiting = gathered(peer as unknown as RTCPeerConnection, 2_000, 40);
  setTimeout(() => {
    const event = Object.assign(new Event("icecandidate"), {
      candidate: { type: "srflx", candidate: "candidate:1 1 udp 1686052607 203.0.113.7 40000 typ srflx raddr 0.0.0.0 rport 0" },
    });
    peer.dispatchEvent(event);
  }, 15);
  await waiting;
  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(45);
  expect(elapsed).toBeLessThan(500);
});

test("PeerSocket reports noPath when ICE fails to connect before its deadline", async () => {
  const share = newShareKey();
  const privateKey = createPrivateKey({ key: Buffer.from(share.privateKey, "base64"), format: "der", type: "pkcs8" });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => (srv.upgrade(request) ? undefined : new Response("upgrade", { status: 400 })),
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ challenge: "c" }));
      },
      message(ws, raw) {
        const { offer } = JSON.parse(String(raw)) as { offer?: { to: string; nonce: string; sdp: string } };
        if (!offer) return;
        const signature = sign(null, Buffer.from(answerStatement(offer.to, SIDECAR_FP, BROWSER_FP, offer.nonce)), privateKey).toString("base64url");
        ws.send(JSON.stringify({ answer: { sdp: sdpWith(SIDECAR_FP), signature } }));
      },
    },
  });
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: FakePeerConnection });
  try {
    const socket = new PeerSocket(share.publicKey, { signal: `ws://127.0.0.1:${server.port}/signal`, iceServers: [] }, 60);
    const closed = await new Promise<{ code: number }>((resolve) => {
      socket.onclose = resolve;
    });
    expect(closed.code).toBe(1006);
    expect(socket.noPath).toBe(true);
    expect(socket.unreachable).toBe(false);
  } finally {
    void server.stop(true);
  }
});
