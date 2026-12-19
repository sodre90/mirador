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
  static configurations: RTCConfiguration[] = [];
  iceGatheringState: RTCIceGatheringState = "gathering";
  iceConnectionState: RTCIceConnectionState = "checking";
  connectionState: RTCPeerConnectionState = "connecting";
  localDescription: { type: "offer"; sdp: string } | null = null;
  onconnectionstatechange: (() => void) | null = null;
  closed = false;

  constructor(configuration: RTCConfiguration = {}) {
    super();
    FakePeerConnection.configurations.push(configuration);
  }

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
  FakePeerConnection.configurations = [];
  if (originalPeerConnection) Object.defineProperty(globalThis, "RTCPeerConnection", originalPeerConnection);
  else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
});

test("gathered finishes shortly after a server-reflexive candidate arrives instead of waiting out slow interfaces", async () => {
  const peer = new FakePeerConnection();
  const started = Date.now();
  const waiting = gathered(peer as unknown as RTCPeerConnection, 5_000, 40);
  setTimeout(() => {
    const event = Object.assign(new Event("icecandidate"), {
      candidate: { type: "srflx", candidate: "candidate:1 1 udp 1686052607 203.0.113.7 40000 typ srflx raddr 0.0.0.0 rport 0" },
    });
    peer.dispatchEvent(event);
  }, 15);
  await waiting;
  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(45);
  expect(elapsed).toBeLessThan(2_000);
});

test("gathered waits for the relay's candidate when the broker gave a relay, not just STUN's", async () => {
  const peer = new FakePeerConnection();
  const candidate = (type: string) =>
    peer.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: { type, candidate: `candidate:1 1 udp 1 203.0.113.7 40000 typ ${type} raddr 0.0.0.0 rport 0` } }));
  const started = Date.now();
  const waiting = gathered(peer as unknown as RTCPeerConnection, 5_000, 40, "relay");
  setTimeout(() => candidate("srflx"), 10);
  setTimeout(() => candidate("relay"), 150);
  await waiting;
  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(185);
  expect(elapsed).toBeLessThan(2_000);
});

const RELAY: RTCIceServer = { urls: ["turn:203.0.113.10:3478?transport=udp"], username: "1:203.0.113.1:abc", credential: "secret" };

/** A broker's signaling: answers each offer signed with the share's key, and a hello as `hello` says, "late" only once the offer came. */
function broker(share: ReturnType<typeof newShareKey>, hello: "relay" | "close" | "late") {
  const privateKey = createPrivateKey({ key: Buffer.from(share.privateKey, "base64"), format: "der", type: "pkcs8" });
  const heard: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => (srv.upgrade(request) ? undefined : new Response("upgrade", { status: 400 })),
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ challenge: "c", addresses: true }));
      },
      message(ws, raw) {
        const said = JSON.parse(String(raw)) as { hello?: { to: string }; offer?: { to: string; nonce: string; sdp: string } };
        heard.push(Object.keys(said)[0]!);
        if (said.hello && hello === "relay") ws.send(JSON.stringify({ relay: { ice_servers: [RELAY] } }));
        if (said.hello && hello === "close") ws.close();
        const offer = said.offer;
        if (!offer) return;
        if (hello === "late") ws.send(JSON.stringify({ relay: { ice_servers: [RELAY] } }));
        const signature = sign(null, Buffer.from(answerStatement(offer.to, SIDECAR_FP, BROWSER_FP, offer.nonce)), privateKey).toString("base64url");
        ws.send(JSON.stringify({ answer: { sdp: sdpWith(SIDECAR_FP), signature } }));
      },
    },
  });
  return { server, heard, signal: `ws://127.0.0.1:${server.port}/signal` };
}

async function closedSocket(share: ReturnType<typeof newShareKey>, signal: string) {
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: FakePeerConnection });
  const socket = new PeerSocket(share.publicKey, { signal, iceServers: ["stun:203.0.113.10:47800"] }, 60);
  const closed = await new Promise<{ code: number }>((resolve) => {
    socket.onclose = resolve;
  });
  return { socket, closed };
}

test("PeerSocket reports noPath when ICE fails to connect before its deadline", async () => {
  const share = newShareKey();
  const { server, signal } = broker(share, "relay");
  try {
    const { socket, closed } = await closedSocket(share, signal);
    expect(closed.code).toBe(1006);
    expect(socket.noPath).toBe(true);
    expect(socket.unreachable).toBe(false);
  } finally {
    void server.stop(true);
  }
});

test("PeerSocket names the share first and gathers with the relay the broker gave, then offers on the same connection", async () => {
  const share = newShareKey();
  const { server, heard, signal } = broker(share, "relay");
  try {
    const { socket } = await closedSocket(share, signal);
    expect(FakePeerConnection.configurations[0]).toEqual({ iceServers: [{ urls: "stun:203.0.113.10:47800" }, RELAY] });
    expect(heard).toEqual(["hello", "offer"]);
    expect(socket.noPath).toBe(true);
  } finally {
    void server.stop(true);
  }
});

test("PeerSocket offers over a new connection, with no relay, to a broker from before relays that closes on the hello", async () => {
  const share = newShareKey();
  const { server, heard, signal } = broker(share, "close");
  try {
    const { socket } = await closedSocket(share, signal);
    expect(FakePeerConnection.configurations[0]?.iceServers).toEqual([{ urls: "stun:203.0.113.10:47800" }]);
    expect(heard).toEqual(["hello", "offer"]);
    expect(socket.noPath).toBe(true);
    expect(socket.unreachable).toBe(false);
  } finally {
    void server.stop(true);
  }
});

test("PeerSocket passes over a relay the broker said too late and takes the answer after it", async () => {
  const share = newShareKey();
  const { server, signal } = broker(share, "late");
  try {
    const { socket } = await closedSocket(share, signal);
    expect(socket.noPath).toBe(true);
    expect(socket.unreachable).toBe(false);
  } finally {
    void server.stop(true);
  }
}, 15_000);
