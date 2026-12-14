import { afterEach, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { BrowserSignal, registrationStatement, type BrowserSignalTiming, type SignedShare } from "../host/p2p/browser-signal.ts";
import { answerStatement } from "../shared/peer-to-peer-readers.ts";
import { newShareKey } from "../host/share-keys.ts";
import { fakeBroker } from "./fake-signal-broker.ts";

const FAST: BrowserSignalTiming = { pingEveryMs: 25_000, silentForMs: 60_000, answerWithinMs: 300, bridgedWithinMs: 300, firstRetryMs: 20, lastRetryMs: 40 };
const NONCE = Buffer.alloc(16, 7).toString("base64url");
const FS = Array.from({ length: 32 }, () => "AB").join(":");
const FB = Array.from({ length: 32 }, () => "CD").join(":");

const signedOver = (shareKey: string, statement: string, signature: string) =>
  verify(null, Buffer.from(statement), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: shareKey }, format: "jwk" }), Buffer.from(signature, "base64url"));

async function until<T>(found: () => T | undefined | false, what: string): Promise<T> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const value = found();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`waited in vain for ${what}`);
    await Bun.sleep(10);
  }
}

let cleanUp: (() => void)[] = [];
afterEach(() => {
  cleanUp.forEach((clean) => clean());
  cleanUp = [];
});

function signaling(shares: SignedShare[], { checksAddresses = false } = {}) {
  const broker = fakeBroker({ checksAddresses });
  const offers: { id: string; sdp: string }[] = [];
  const closed: string[] = [];
  const signal = new BrowserSignal(broker.url, () => shares, { offer: (offer) => offers.push(offer), close: (id) => closed.push(id) }, () => {}, FAST);
  cleanUp.push(() => signal.stop(), broker.stop);
  return { broker, signal, offers, closed };
}

const share = (): SignedShare => newShareKey();

test("the host connects once a share is live and registers each live share's key, signed over the broker's challenge", async () => {
  const shares = [share(), share()];
  const { broker, signal } = signaling(shares);
  signal.sharesChanged();
  const said = await until(() => broker.connections[0]?.said.length === 2 && broker.connections[0].said, "two registrations");
  expect(said.map(({ register }) => register.key)).toEqual(shares.map(({ publicKey }) => publicKey));
  said.forEach(({ register }) => expect(signedOver(register.key, registrationStatement("challenge-1", register.key), register.signature)).toBe(true));
  expect(signedOver(said[0].register.key, registrationStatement("challenge-2", said[0].register.key), said[0].register.signature)).toBe(false);
});

test("a share that ends is unregistered, one that starts registered, and with none left the connection goes", async () => {
  const [first, second] = [share(), share()];
  const shares = [first];
  const { broker, signal } = signaling(shares);
  signal.sharesChanged();
  await until(() => broker.connections[0]?.said.length === 1, "the first registration");
  shares.splice(0, 1, second);
  signal.sharesChanged();
  const said = await until(() => broker.connections[0].said.length === 3 && broker.connections[0].said, "the change");
  expect(said.slice(1)).toEqual([{ unregister: { key: first.publicKey } }, { register: { key: second.publicKey, signature: expect.any(String) } }]);
  shares.splice(0);
  signal.sharesChanged();
  await until(() => broker.connections[0].socket.readyState === WebSocket.CLOSED, "the connection to close");
  await Bun.sleep(100);
  expect(broker.connections).toHaveLength(1);
});

test("a browser's offer goes to the sidecar, and its answer back to the broker signed for the share, the nonce and both fingerprints", async () => {
  const live = share();
  const { broker, signal, offers } = signaling([live]);
  signal.sharesChanged();
  const host = await until(() => broker.connections[0]?.said.length === 1 && broker.connections[0], "the registration");
  host.socket.send(JSON.stringify({ offer: { from: "browser-1", to: live.publicKey, nonce: NONCE, sdp: "v=0 offer", address: "203.0.113.9" } }));
  const [offer] = await until(() => offers.length === 1 && offers, "the offer at the sidecar");
  expect(offer.sdp).toBe("v=0 offer");
  signal.heardFromSidecar({ answered: { id: offer.id, sdp: "v=0 answer", fingerprint: FS, remoteFingerprint: FB } });
  const { answer } = await until(() => host.said[1], "the answer");
  expect([answer.to, answer.sdp]).toEqual(["browser-1", "v=0 answer"]);
  expect(signedOver(live.publicKey, answerStatement(live.publicKey, FS, FB, NONCE), answer.signature)).toBe(true);
  expect(signal.bridged(offer.id, `${FB} ${FS}`)).toBeNull();
  expect(signal.bridged(offer.id, `${FS} ${FB}`)).toEqual({ shareKey: live.publicKey, fingerprints: `${FS} ${FB}`, address: "203.0.113.9" });
  expect(signal.bridged(offer.id, `${FS} ${FB}`)).toBeNull();
});

test("offers for a key not registered, ones the sidecar can't answer, and ones past eight waiting are refused in the broker's words", async () => {
  const live = share();
  const { broker, signal, offers } = signaling([live]);
  signal.sharesChanged();
  const host = await until(() => broker.connections[0]?.said.length === 1 && broker.connections[0], "the registration");
  const offer = (from: string, to = live.publicKey) => host.socket.send(JSON.stringify({ offer: { from, to, nonce: NONCE, sdp: "v=0", address: "203.0.113.9" } }));
  offer("stranger", share().publicKey);
  offer("failing");
  await until(() => offers.length === 1, "the offer at the sidecar");
  signal.heardFromSidecar({ failed: { id: offers[0].id, why: "the offer has not one SHA-256 fingerprint" } });
  Array.from({ length: 9 }, (_, index) => offer(`crowd-${index}`));
  const refusals = await until(() => host.said.length === 4 && host.said.slice(1), "three refusals");
  expect(refusals).toEqual([{ refused: { to: "stranger", why: "unknown" } }, { refused: { to: "failing", why: "busy" } }, { refused: { to: "crowd-8", why: "busy" } }]);
});

test("an offer the sidecar doesn't answer in time is refused and closed there, and a late answer goes nowhere", async () => {
  const live = share();
  const { broker, signal, offers, closed } = signaling([live]);
  signal.sharesChanged();
  const host = await until(() => broker.connections[0]?.said.length === 1 && broker.connections[0], "the registration");
  host.socket.send(JSON.stringify({ offer: { from: "slow", to: live.publicKey, nonce: NONCE, sdp: "v=0", address: "203.0.113.9" } }));
  const [offer] = await until(() => offers.length === 1 && offers, "the offer at the sidecar");
  expect(await until(() => host.said[1], "the refusal")).toEqual({ refused: { to: "slow", why: "busy" } });
  expect(closed).toEqual([offer.id]);
  signal.heardFromSidecar({ answered: { id: offer.id, sdp: "v=0 answer", fingerprint: FS, remoteFingerprint: FB } });
  await Bun.sleep(50);
  expect(host.said).toHaveLength(2);
  expect(closed).toEqual([offer.id, offer.id]);
});

test("a connection the broker drops comes back and registers the live shares again", async () => {
  const live = share();
  const { broker, signal } = signaling([live]);
  signal.sharesChanged();
  const first = await until(() => broker.connections[0]?.said.length === 1 && broker.connections[0], "the registration");
  first.socket.close();
  const again = await until(() => broker.connections[1]?.said.length === 1 && broker.connections[1], "the registration again");
  expect(signedOver(live.publicKey, registrationStatement("challenge-2", live.publicKey), again.said[0].register.signature)).toBe(true);
});

const PROVEN = [{ address: "203.0.113.7", proof: Buffer.alloc(24, 1).toString("base64url") }];

test("a broker that checks them hears the sidecar's proven addresses after the registrations, on each connection, and whenever they change", async () => {
  const live = share();
  const { broker, signal } = signaling([live], { checksAddresses: true });
  signal.heardFromSidecar({ proven: PROVEN });
  signal.sharesChanged();
  const first = await until(() => broker.connections[0]?.said.length === 2 && broker.connections[0], "the registration and the addresses");
  expect(first.said[0].register.key).toBe(live.publicKey);
  expect(first.said[1] as unknown).toEqual({ addresses: PROVEN });
  const moved = [{ address: "203.0.113.8", proof: PROVEN[0]!.proof }];
  signal.heardFromSidecar({ proven: moved });
  await until(() => first.said.length === 3, "the new addresses");
  expect(first.said[2] as unknown).toEqual({ addresses: moved });
  first.socket.close();
  const again = await until(() => broker.connections[1]?.said.length === 2 && broker.connections[1], "both again");
  expect(again.said[1] as unknown).toEqual({ addresses: moved });
});

test("a broker from before address proofs hears none", async () => {
  const { broker, signal } = signaling([share()]);
  signal.heardFromSidecar({ proven: PROVEN });
  signal.sharesChanged();
  await until(() => broker.connections[0]?.said.length === 1, "the registration");
  signal.heardFromSidecar({ proven: PROVEN });
  await Bun.sleep(50);
  expect(broker.connections[0]!.said).toHaveLength(1);
});
