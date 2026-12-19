import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { DeviceService, inviteKey } from "../host/devices.ts";
import { hostAddressIn, isTunnelKey, joinerAddress, newDeviceAddress, newKeyPair, tunnelIdentity } from "../host/p2p/identity.ts";
import { browserAddresses, BUILT_IN_BROKER, BUILT_IN_BROWSERS, localCandidates, MOST_ADMITTED_PER_INVITE, MOST_ANSWERS_TO_A_KEY_OVER_A_MINUTE, MOST_KEYS_OVER_OF_A_KIND, PeerToPeer, peerToPeerSettings, peerToPeerUnlessBuiltInFails, type PeerToPeerSettings, type SidecarDownloadRetry, type TunnelEnd } from "../host/p2p/service.ts";
import { Sidecar, type SidecarOnBrowser } from "../host/p2p/sidecar.ts";
import type { PeerToPeerStatus } from "../shared/protocol.ts";
import { PROBLEM_HEADER, problemInHeader } from "../shared/host-problems.ts";
import { downloadedSidecar, installSidecar, SIDECAR_RELEASE } from "../host/p2p/sidecar-download.ts";
import { Store } from "../host/store.ts";
import { computerName } from "../host/machine-name.ts";
import { newShareKey } from "../host/share-keys.ts";
import type { SignedShare } from "../host/p2p/browser-signal.ts";
import { fakeBroker } from "./fake-signal-broker.ts";

const brokerKey = newKeyPair().publicKey;
const noBuiltIn = { sidecar: null, broker: null };
/** The fake sidecar is a shell script, and the identity's files are kept by Unix permissions; peer to peer is Unix-only on the host anyway. */
const unixOnlyTest = test.skipIf(process.platform === "win32");
const DAY = 24 * 60 * 60_000;
let folder: string;
let commandsFile: string;
let argumentsFile: string;
let p2p: PeerToPeer | null = null;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "p2p-"));
  commandsFile = join(folder, "commands");
  argumentsFile = join(folder, "arguments");
  writeFileSync(commandsFile, "");
});

afterEach(() => {
  p2p?.stop();
  p2p = null;
  rmSync(folder, { recursive: true, force: true });
});

/**
 * Stands in for mirador-p2p: it writes down its arguments and the commands it reads, as the real one acts on them, and
 * prints `tells` on stdout as the real one tells the host about the broker, which by default answers at once.
 */
function fakeSidecar(tells = `{"broker":"reached"}`) {
  const binary = join(folder, "fake-sidecar");
  writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argumentsFile}.tmp' && mv '${argumentsFile}.tmp' '${argumentsFile}'\nprintf '%s\\n' '${tells}'\ncat >> '${commandsFile}'\n`);
  chmodSync(binary, 0o755);
  return binary;
}

/** `fakeSidecar()`, but on `port` it says what mirador-p2p says when something else has that port, and exits. */
function sidecarFindingTaken(port: number) {
  const everywhereElse = fakeSidecar();
  const binary = join(folder, "sidecar-finding-port-taken");
  const portTaken = `Error: Os { code: 48, kind: AddrInUse, message: "Address already in use" }`;
  writeFileSync(binary, `#!/bin/sh\ncase " $* " in *" --udp=0.0.0.0:${port} "*) echo '${portTaken}' >&2; exit 1;; esac\nexec '${everywhereElse}' "$@"\n`);
  chmodSync(binary, 0o755);
  return binary;
}

async function commandsRead(count: number) {
  const deadline = Date.now() + 12_000;
  for (;;) {
    const raw = readFileSync(commandsFile, "utf8");
    const lastNewline = raw.lastIndexOf("\n");
    const lines = lastNewline === -1 ? [] : raw.slice(0, lastNewline).split("\n").filter(Boolean);
    if (lines.length >= count || Date.now() > deadline) return lines.map((line) => JSON.parse(line) as Record<string, { key: string; socket?: string; address?: string; socket_only?: true }>);
    await Bun.sleep(20);
  }
}

/** What the socket a key is pinned to answers at `path`, as a request through the tunnel would reach it. */
const askedThrough = (socket: string | undefined, path: string, init: RequestInit = {}) => fetch(`http://[fd12::1]:4600${path}`, { ...init, unix: socket });

/** Started as the host starts again, on the same store and folder, at the time `now` says. */
function startedAgain(store: Store, now: () => number = Date.now) {
  const listening = new Map<string, TunnelEnd>();
  p2p = new PeerToPeer({ binary: fakeSidecar(), broker: { address: "203.0.113.7:47800", key: brokerKey } }, join(folder, "p2p"), store, now, 50);
  p2p.start((socket, end) => {
    listening.set(socket, end);
    return { stop: () => listening.delete(socket) };
  });
  return { p2p, listening };
}

/** Waits, as a busy machine starts the sidecar late, until peer to peer stands at `status` or twelve seconds have passed. */
async function peerToPeerReaches(p2p: PeerToPeer, status: PeerToPeerStatus) {
  const deadline = Date.now() + 12_000;
  while (p2p.peerToPeerStatus() !== status && Date.now() < deadline) await Bun.sleep(20);
}

function host(more: Partial<PeerToPeerSettings> = {}, now: () => number = Date.now, sidecarDownloadRetry?: SidecarDownloadRetry) {
  const store = new Store(":memory:");
  const devices = new DeviceService(store, now);
  const listening = new Map<string, TunnelEnd>();
  const settings = { binary: more.binary ?? fakeSidecar(), broker: { address: "203.0.113.7:47800", key: brokerKey }, ...more };
  const statuses: string[] = [];
  p2p = new PeerToPeer(settings, join(folder, "p2p"), store, now, 50, sidecarDownloadRetry);
  const started = p2p;
  started.start(
    (socket, end) => {
      listening.set(socket, end);
      return { stop: () => listening.delete(socket) };
    },
    () => statuses.push(started.peerToPeerStatus()),
  );
  return { p2p: started, store, devices, listening, settings, statuses };
}

test("peer to peer is off unless the environment names the sidecar and the broker together", () => {
  expect(peerToPeerSettings({}, noBuiltIn)).toBeNull();
  expect(() => peerToPeerSettings({ MIRADOR_P2P_BINARY: "/bin/mirador-p2p" }, noBuiltIn)).toThrow(/together/);
  expect(() => peerToPeerSettings({ MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "203.0.113.7:47800", MIRADOR_P2P_BROKER_KEY: "nope" }, noBuiltIn)).toThrow(/not a key/);
  expect(peerToPeerSettings({ MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "203.0.113.7:47800", MIRADOR_P2P_BROKER_KEY: brokerKey }, noBuiltIn)).toEqual({
    binary: "/bin/mirador-p2p",
    broker: { address: "203.0.113.7:47800", key: brokerKey },
  });
});

test("browsers read peer to peer through the signaling and the page the environment names together", () => {
  const named = { MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "203.0.113.7:47800", MIRADOR_P2P_BROKER_KEY: brokerKey };
  expect(() => peerToPeerSettings({ ...named, MIRADOR_P2P_SIGNAL: "ws://127.0.0.1:9/signal" }, noBuiltIn)).toThrow(/together/);
  const browsers = { MIRADOR_P2P_SIGNAL: "ws://127.0.0.1:9/signal", MIRADOR_P2P_SHARE_ORIGIN: "http://127.0.0.1:8", MIRADOR_P2P_BROWSER_IPS: "127.0.0.1, ::1" };
  expect(peerToPeerSettings({ ...named, ...browsers }, noBuiltIn)).toMatchObject({
    browsers: { signal: "ws://127.0.0.1:9/signal", pageOrigin: "http://127.0.0.1:8" },
    browserAddresses: ["127.0.0.1", "::1"],
  });
  expect(peerToPeerSettings(named, noBuiltIn)).not.toHaveProperty("browsers");
});

unixOnlyTest("with browsers reading, the sidecar takes them at the named addresses, starts once a share is live, and gets their offers for the share socket", async () => {
  const broker = fakeBroker();
  const shares: SignedShare[] = [];
  const served: string[] = [];
  const { p2p } = host({ browsers: { signal: broker.url, pageOrigin: "http://127.0.0.1:8" }, browserAddresses: ["127.0.0.1"] });
  try {
    p2p.startBrowsers((socket) => {
      served.push(socket);
      return { stop: () => {} };
    }, () => shares);
    await Bun.sleep(100);
    expect([existsSync(argumentsFile), broker.connections.length]).toEqual([false, 0]);
    shares.push(newShareKey());
    p2p.sharesChanged();
    const deadline = Date.now() + 12_000;
    while ((broker.connections[0]?.said.length !== 1 || !existsSync(argumentsFile)) && Date.now() < deadline) await Bun.sleep(20);
    expect(readFileSync(argumentsFile, "utf8").split("\n")).toContain("--browser-ip=127.0.0.1");
    expect(p2p.browserPageOrigin()).toBe("http://127.0.0.1:8");
    const nonce = Buffer.alloc(16, 3).toString("base64url");
    broker.connections[0].socket.send(JSON.stringify({ offer: { from: "b", to: shares[0].publicKey, nonce, sdp: "v=0", address: "203.0.113.9" } }));
    const [offer] = await commandsRead(1);
    expect(offer).toMatchObject({ browser_offer: { sdp: "v=0", socket: served[0] } });
    expect(served[0].startsWith(join(folder, "p2p", "s"))).toBe(true);
  } finally {
    broker.stop();
  }
});

test("browsers are offered this machine's network, Tailscale and global IPv6 addresses, never those of Docker's or virtual machines' bridges", () => {
  const on = (address: string, family: "IPv4" | "IPv6" = "IPv4", internal = false) => ({ address, family, internal, netmask: "", mac: "", cidr: null }) as NetworkInterfaceInfo;
  const dockerNetworks = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`br-${index}f2c9a1b7d3e`, [on(`172.${18 + index}.0.1`)]]));
  const interfaces = {
    lo0: [on("127.0.0.1", "IPv4", true), on("::1", "IPv6", true)],
    ...dockerNetworks,
    docker0: [on("172.17.0.1")],
    docker_gwbridge: [on("172.18.0.1")],
    veth3c1d2e4: [on("169.254.10.10"), on("fe80::1c2d:3eff:fe4f:5a6b", "IPv6")],
    podman0: [on("10.88.0.1")],
    virbr0: [on("192.168.122.1")],
    vboxnet0: [on("192.168.56.1")],
    vmnet8: [on("172.16.25.1")],
    bridge100: [on("192.168.64.1")],
    br0: [on("192.168.1.20")],
    en0: [
      on("fe80::4a1:2bff:fe3c:4d5e", "IPv6"),
      on("192.168.1.21"),
      on("2001:db8::21", "IPv6"),
      on("2001:db8:0:0:1111:2222:3333:4444", "IPv6"),
      on("2001:db8:0:0:5555:6666:7777:8888", "IPv6"),
      on("fd00::21", "IPv6"),
    ],
    utun4: [on("100.101.102.103"), on("fd7a:115c:a1e0::1", "IPv6")],
    tailscale0: [on("100.64.0.7")],
  };
  expect(browserAddresses(interfaces)).toEqual(["192.168.1.20", "192.168.1.21", "2001:db8::21", "100.101.102.103", "100.64.0.7"]);
  expect(localCandidates(51820, interfaces)).toEqual(["192.168.1.20:51820", "192.168.1.21:51820", "100.101.102.103:51820", "100.64.0.7:51820"]);

  const manyReal = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`eth${index}`, [on(`10.0.${index}.2`)]]));
  expect(localCandidates(51820, manyReal)).toHaveLength(8);
});

unixOnlyTest("a host that names no signaling takes no browsers, and its sidecar listens for none", async () => {
  const { p2p, devices } = host();
  p2p.startBrowsers(() => {
    throw new Error("no share socket without browsers");
  }, () => [newShareKey()]);
  expect([p2p.browsersRead(), p2p.browserPageOrigin()]).toEqual([false, null]);
  const { code, expiresAt } = devices.invite();
  await p2p.invite(code, expiresAt);
  expect(readFileSync(argumentsFile, "utf8")).not.toContain("--browser-ip");
});

test("with nothing named, peer to peer goes through the built-in broker with a downloaded sidecar, unless it is turned off", () => {
  const sidecar = { path: "/data/p2p/bin/mirador-p2p", download: { url: "https://example.test/mirador-p2p", sha256: "0".repeat(64) } };
  const builtIn = { sidecar, broker: BUILT_IN_BROKER };
  expect(peerToPeerSettings({}, builtIn)).toEqual({ binary: sidecar.path, download: sidecar.download, broker: BUILT_IN_BROKER });
  expect(isTunnelKey(BUILT_IN_BROKER.key)).toBe(true);
  expect(peerToPeerSettings({ MIRADOR_P2P: "off" }, builtIn)).toBeNull();
  expect(peerToPeerSettings({}, { sidecar: null, broker: BUILT_IN_BROKER })).toBeNull();
  const named = { MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "203.0.113.7:47800", MIRADOR_P2P_BROKER_KEY: brokerKey };
  expect(peerToPeerSettings({ MIRADOR_P2P: "off", ...named }, builtIn)?.broker.address).toBe("203.0.113.7:47800");
});

test("browsers read peer to peer through the built-in broker's signaling and the website's page, never through a broker the environment names unless it names their signaling too", () => {
  const sidecar = { path: "/data/p2p/bin/mirador-p2p", download: { url: "https://example.test/mirador-p2p", sha256: "0".repeat(64) } };
  const builtIn = { sidecar, broker: BUILT_IN_BROKER, browsers: BUILT_IN_BROWSERS };
  expect(peerToPeerSettings({}, builtIn)?.browsers).toEqual({ signal: "wss://p2p.getmirador.app/signal", pageOrigin: "https://share.getmirador.app" });
  const named = { MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "127.0.0.1:47800", MIRADOR_P2P_BROKER_KEY: brokerKey };
  expect(peerToPeerSettings(named, builtIn)).not.toHaveProperty("browsers");
  const local = { signal: "ws://127.0.0.1:9/signal", pageOrigin: "http://127.0.0.1:8" };
  expect(peerToPeerSettings({ ...named, MIRADOR_P2P_SIGNAL: local.signal, MIRADOR_P2P_SHARE_ORIGIN: local.pageOrigin }, builtIn)?.browsers).toEqual(local);
});

test("built-in peer to peer that can't be set up leaves the host without it, while the environment's own fails out loud", () => {
  const tooLong = () => {
    throw new Error("Peer to peer needs a shorter data folder");
  };
  expect(peerToPeerUnlessBuiltInFails({}, tooLong)).toBeNull();
  expect(() => peerToPeerUnlessBuiltInFails({ MIRADOR_P2P_BINARY: "/bin/mirador-p2p" }, tooLong)).toThrow(/shorter data folder/);
  expect(peerToPeerUnlessBuiltInFails({}, () => "made")).toBe("made");
});

test("the environment may hand devices another broker address and announce more places to reach the sidecar at", () => {
  const environment = { MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "127.0.0.1:47800", MIRADOR_P2P_BROKER_KEY: brokerKey };
  expect(peerToPeerSettings({ ...environment, MIRADOR_P2P_DEVICE_BROKER: "", MIRADOR_P2P_CANDIDATES: " , " }, noBuiltIn)).toEqual({
    binary: "/bin/mirador-p2p",
    broker: { address: "127.0.0.1:47800", key: brokerKey },
  });
  expect(peerToPeerSettings({ ...environment, MIRADOR_P2P_DEVICE_BROKER: "10.0.2.2:47800", MIRADOR_P2P_CANDIDATES: "203.0.113.7:41641, 10.0.2.2:41641" }, noBuiltIn)).toEqual({
    binary: "/bin/mirador-p2p",
    broker: { address: "127.0.0.1:47800", key: brokerKey },
    deviceBroker: "10.0.2.2:47800",
    candidates: ["203.0.113.7:41641", "10.0.2.2:41641"],
  });
});

unixOnlyTest("the sidecar uses the host's broker and announces the extra places, while devices get the broker address meant for them", async () => {
  const { p2p, devices, store } = host({ broker: { address: "127.0.0.1:47800", key: brokerKey }, deviceBroker: "10.0.2.2:47800", candidates: ["10.0.2.2:41641"] });
  expect((await p2p.invite("ABCDEFGHJK", Date.now() + 60_000))!.broker).toEqual({ address: "10.0.2.2:47800", key: brokerKey });
  expect(p2p.register(devices.admit("Phone", store.ownerId()).device.id, newKeyPair().publicKey).broker).toEqual({ address: "10.0.2.2:47800", key: brokerKey });
  await commandsRead(2);
  const sidecarArguments = readFileSync(argumentsFile, "utf8").split("\n");
  expect(sidecarArguments).toContain("--broker=127.0.0.1:47800");
  expect(sidecarArguments.at(-2)).toBe("--candidate=10.0.2.2:41641");
});

unixOnlyTest("devices reach the canvas server through the tunnel at a port of its own, which their tunnel places name", async () => {
  const { p2p, devices, store } = host({ canvasAssetsPort: 24601 });
  expect((await p2p.invite("ABCDEFGHJK", Date.now() + 60_000))!.canvasPort).toBe(4601);
  expect(p2p.register(devices.admit("Phone", store.ownerId()).device.id, newKeyPair().publicKey).canvasPort).toBe(4601);
  await commandsRead(2);
  expect(readFileSync(argumentsFile, "utf8").split("\n")).toContain("--forward=4601=127.0.0.1:24601");
});

unixOnlyTest("the host's tunnel identity is made once, kept from other accounts, and the same after a restart", () => {
  const identity = tunnelIdentity(join(folder, "identity"));
  expect(statSync(join(folder, "identity")).mode & 0o777).toBe(0o700);
  expect(statSync(identity.keyFile).mode & 0o777).toBe(0o600);
  expect(isTunnelKey(readFileSync(identity.keyFile, "utf8"))).toBe(true);
  expect(isTunnelKey(identity.publicKey)).toBe(true);
  expect(identity.prefix).toMatch(/^fd[0-9a-f]{2}(:[0-9a-f]{1,4}){2}$/);
  expect(tunnelIdentity(join(folder, "identity"))).toEqual(identity);
});

unixOnlyTest("an invite names the machine as Settings name it, and by its computer's name before", async () => {
  const { p2p, store } = host();
  expect((await p2p.invite("ABCDEFGHJK", Date.now() + 60_000))!.name).toBe(computerName());
  store.setMachineNameSetting("Studio Mac");
  expect((await p2p.invite("BCDEFGHJKL", Date.now() + 60_000))!.name).toBe("Studio Mac");
  await commandsRead(2);
});

test("devices get addresses of their own in the host's tunnel network", () => {
  const prefix = "fd12:3456:789a";
  const addresses = Array.from({ length: 50 }, () => newDeviceAddress(prefix));
  expect(new Set(addresses).size).toBe(50);
  addresses.forEach((address) => {
    expect(address.startsWith(`${prefix}:1:`)).toBe(true);
    expect(address).not.toBe(hostAddressIn(prefix));
  });
});

unixOnlyTest("a device that sends its key is let in on a socket of its own, and keeps its address when its key changes", async () => {
  const { p2p, devices, listening, store } = host();
  const { device } = devices.admit("Phone", store.ownerId());
  const firstKey = newKeyPair().publicKey;
  const tunnel = p2p.register(device.id, firstKey);
  expect(tunnel).toMatchObject({ hostKey: p2p.places().hostKey, port: 4600, broker: { address: "203.0.113.7:47800", key: brokerKey } });
  const socket = [...listening].find(([, end]) => "deviceId" in end && end.deviceId === device.id)?.[0];
  expect(socket).toBeDefined();
  expect((await commandsRead(1)).at(-1)).toEqual({ pin: { key: firstKey, address: tunnel.deviceAddress, socket: socket! } });

  const secondKey = newKeyPair().publicKey;
  expect(p2p.register(device.id, secondKey).deviceAddress).toBe(tunnel.deviceAddress);
  expect((await commandsRead(3)).slice(1)).toEqual([{ unpin: { key: firstKey } }, { pin: { key: secondKey, address: tunnel.deviceAddress, socket: socket! } }]);
});

test("a key is refused when it is not one, or when another device already uses it", () => {
  const { p2p, devices, store } = host();
  const key = newKeyPair().publicKey;
  p2p.register(devices.admit("Phone", store.ownerId()).device.id, key);
  expect(() => p2p.register(devices.admit("Laptop", store.ownerId()).device.id, key)).toThrow(/Another device/);
  expect(() => p2p.register(devices.admit("Tablet", store.ownerId()).device.id, "not a key")).toThrow(/not a key/);
  expect(p2p.refusedKey(newKeyPair().publicKey)).toBeNull();
});

unixOnlyTest("a revoked device's key reaches its own socket no more, only one that answers whatever it asks that it is unauthorized, as its token is at the address", async () => {
  const { p2p, devices, listening, store } = host();
  const { device } = devices.admit("Phone", store.ownerId());
  const key = newKeyPair().publicKey;
  const { deviceAddress } = p2p.register(device.id, key);
  const deviceSocket = [...listening].find(([, end]) => "deviceId" in end)![0];
  p2p.forget(device.id);
  devices.revoke(device.id);
  expect([...listening.values()].some((end) => "deviceId" in end)).toBe(false);
  const over = (await commandsRead(3))[2]!.pin!;
  expect((await commandsRead(3))[1]).toEqual({ unpin: { key } });
  expect(over.socket_only).toBe(true);
  expect(over).toMatchObject({ key, address: deviceAddress });
  expect(over.socket).not.toBe(deviceSocket);
  for (const [path, init] of [["/ws", {}], ["/api/rooms", { method: "POST", body: "{}" }], ["/join", { method: "POST", body: "{}" }]] as const) {
    const answer = await askedThrough(over.socket, path, init);
    expect([answer.status, await answer.text(), answer.headers.get(PROBLEM_HEADER)]).toEqual([401, "unauthorized", null]);
  }
  expect(p2p.refusedKey(key)?.status).toBe(409);
  expect(() => p2p.register(devices.admit("Laptop", store.ownerId()).device.id, key)).toThrow(/Another device/);
});

unixOnlyTest("an invite's one-time key reaches only a joining socket of the invite's own, and from shortly after the invite is used only that the invite is over", async () => {
  const { p2p, devices, listening } = host();
  const { code, expiresAt } = devices.invite();
  const tunnel = (await p2p.invite(code, expiresAt))!;
  const other = devices.invite();
  await p2p.invite(other.code, other.expiresAt);
  const joinSockets = [...listening].filter(([, end]) => "inviteKey" in end);
  expect(joinSockets.map(([, end]) => end)).toEqual([{ inviteKey: inviteKey(code) }, { inviteKey: inviteKey(other.code) }]);
  const joinSocket = joinSockets[0]![0];
  expect(joinSockets[1]![0]).not.toBe(joinSocket);
  const [pinned] = await commandsRead(1);
  expect(pinned.pin).toMatchObject({ address: tunnel.joinAddress, socket: joinSocket });
  expect(isTunnelKey(tunnel.joinKey)).toBe(true);
  expect(tunnel.name).toBe(hostname().replace(/\.local$/, ""));
  expect(p2p.refusedKey(pinned.pin.key)).not.toBeNull();
  p2p.inviteUsed(code.toLowerCase());
  const over = (await commandsRead(4))[3]!.pin!;
  expect(over).toMatchObject({ key: pinned.pin.key, address: tunnel.joinAddress });
  expect(listening.has(joinSocket)).toBe(false);
  expect(listening.has(joinSockets[1]![0])).toBe(true);
  for (const path of ["/join-challenges", "/join", "/"]) {
    const answer = await askedThrough(over.socket, path, { method: "POST", body: JSON.stringify({ code }) });
    expect(answer.status).toBe(403);
    expect(problemInHeader(answer.headers.get(PROBLEM_HEADER))).toEqual({ code: "invite-code-wrong" });
    expect(await answer.text()).toBe("This invite code is wrong, used or expired. Ask for a new one.");
  }
});

unixOnlyTest("a withdrawn invite's one-time key reaches its joining socket no more from the moment it is withdrawn, only that the invite is over", async () => {
  const { p2p, listening } = host();
  const code = "ROOM-ABCD-EFGH-JKLM";
  await p2p.invite(code, Date.now() + 60_000);
  const [pinned] = await commandsRead(1);
  p2p.inviteWithdrawn(inviteKey(code));
  const over = (await commandsRead(3))[2]!.pin!;
  expect(over).toMatchObject({ key: pinned.pin.key, address: pinned.pin.address });
  expect(over.socket).not.toBe(pinned.pin.socket);
  expect([...listening.values()].some((end) => "inviteKey" in end)).toBe(false);
  expect(() => p2p.inviteWithdrawn(inviteKey(code))).not.toThrow();
  expect((await askedThrough(over.socket, "/join-challenges", { method: "POST" })).status).toBe(403);
});

unixOnlyTest("each key that is over is answered so many times a minute on a socket of its own, apart from joining, so one asking often keeps no other from learning it is over", async () => {
  const clock = { now: Date.now() };
  const { p2p, devices, store } = host({}, () => clock.now);
  const [phone, laptop] = ["Phone", "Laptop"].map((name) => devices.admit(name, store.ownerId()).device.id);
  p2p.register(phone!, newKeyPair().publicKey);
  p2p.register(laptop!, newKeyPair().publicKey);
  p2p.forget(phone!);
  p2p.forget(laptop!);
  const pins = await commandsRead(6);
  const [phoneOver, laptopOver] = [pins[3]!.pin!.socket, pins[5]!.pin!.socket];
  expect(phoneOver).not.toBe(laptopOver);
  await p2p.invite("ROOM-ABCD-EFGH-JKLM", clock.now + 60_000);
  p2p.inviteWithdrawn(inviteKey("ROOM-ABCD-EFGH-JKLM"));
  const inviteOver = (await commandsRead(9))[8]!.pin!.socket;
  const statuses = (socket: string | undefined, times: number) => Promise.all(Array.from({ length: times }, () => askedThrough(socket, "/ws").then(({ status }) => status)));

  expect(new Set(await statuses(phoneOver, MOST_ANSWERS_TO_A_KEY_OVER_A_MINUTE))).toEqual(new Set([401]));
  expect((await askedThrough(phoneOver, "/ws")).status).toBe(429);
  expect((await askedThrough(laptopOver, "/ws")).status).toBe(401);
  expect(new Set(await statuses(inviteOver, MOST_ANSWERS_TO_A_KEY_OVER_A_MINUTE))).toEqual(new Set([403]));
  const waiting = await askedThrough(inviteOver, "/join", { method: "POST" });
  expect([waiting.status, problemInHeader(waiting.headers.get(PROBLEM_HEADER))]).toEqual([429, { code: "join-too-often" }]);
  clock.now += 61_000;
  expect((await askedThrough(phoneOver, "/ws")).status).toBe(401);
});

unixOnlyTest("a key that is over, pushed out by newer ones of its kind, reaches nothing from then on, and its socket closes", async () => {
  const { p2p, devices, store } = host();
  const deviceIds = Array.from({ length: MOST_KEYS_OVER_OF_A_KIND + 1 }, (_, index) => devices.admit(`Device ${index}`, store.ownerId()).device.id);
  const keys = deviceIds.map((deviceId) => {
    const key = newKeyPair().publicKey;
    p2p.register(deviceId, key);
    return key;
  });
  deviceIds.forEach((deviceId) => p2p.forget(deviceId));
  const commands = await commandsRead(keys.length + 2 * keys.length + 1);
  const firstOver = commands.find(({ pin }) => pin?.key === keys[0] && pin.socket_only)!.pin!.socket!;
  expect(commands.at(-3)).toEqual({ unpin: { key: keys[0]! } });
  expect(existsSync(firstOver)).toBe(false);
  expect(store.isKeyOver(keys[0]!)).toBe(false);
  const lastOver = commands.at(-1)!.pin!;
  expect(lastOver).toMatchObject({ key: keys.at(-1), socket_only: true });
  expect((await askedThrough(lastOver.socket, "/ws")).status).toBe(401);
});

unixOnlyTest("an invite's one-time key reaches only that the invite is over once it expires", async () => {
  const { p2p, devices } = host();
  const { code } = devices.invite();
  await p2p.invite(code, Date.now() + 50);
  const [pinned] = await commandsRead(1);
  const over = (await commandsRead(3))[2]!.pin!;
  expect(over).toMatchObject({ key: pinned.pin.key, address: pinned.pin.address });
  expect((await askedThrough(over.socket, "/join", { method: "POST" })).status).toBe(403);
});

unixOnlyTest("a waiting invite's one-time key is let in again after a restart on a joining socket of its own, and one whose invite expired meanwhile is over", async () => {
  const first = host();
  const waitingCode = "ABCD-EFGH-JKLM";
  const expiringCode = "BCDE-FGHJ-KLMN";
  first.store.addInvite(inviteKey(waitingCode), Date.now() + 60_000);
  first.store.addInvite(inviteKey(expiringCode), Date.now() + 1_000);
  const waiting = (await first.p2p.invite(waitingCode, Date.now() + 60_000))!;
  const expiring = (await first.p2p.invite(expiringCode, Date.now() + 1_000))!;
  const keyAt = new Map((await commandsRead(2)).map(({ pin }) => [pin!.address, pin!.key]));
  first.p2p.stop();
  writeFileSync(commandsFile, "");

  const { listening } = startedAgain(first.store, () => Date.now() + 2_000);
  const pins = (await commandsRead(2)).map(({ pin }) => pin);
  const joinSocket = [...listening].find(([, end]) => "inviteKey" in end && end.inviteKey === inviteKey(waitingCode))?.[0];
  expect([...listening.values()].filter((end) => "inviteKey" in end)).toEqual([{ inviteKey: inviteKey(waitingCode) }]);
  expect(pins).toContainEqual({ key: keyAt.get(waiting.joinAddress)!, address: waiting.joinAddress, socket: joinSocket, socket_only: true });
  const over = pins.find((pin) => pin?.address === expiring.joinAddress);
  expect(over?.key).toBe(keyAt.get(expiring.joinAddress)!);
  expect(over?.socket).not.toBe(joinSocket);
  expect((await askedThrough(over?.socket, "/join-challenges", { method: "POST" })).status).toBe(403);
  expect(first.store.waitingInviteJoinKeys(Date.now() + 2_000).map(({ codeKey }) => codeKey)).toEqual([inviteKey(waitingCode)]);
});

unixOnlyTest("an invite keeps its one-time key in the store by its public half alone, never the private one its link carries", async () => {
  const { p2p, devices, store } = host();
  const { code, expiresAt } = devices.invite();
  const tunnel = (await p2p.invite(code, expiresAt))!;
  const [pinned] = await commandsRead(1);
  expect(store.waitingInviteJoinKeys(Date.now())).toEqual([{ codeKey: inviteKey(code), key: pinned!.pin!.key, address: tunnel.joinAddress, expiresAt, admits: false }]);
  expect(JSON.stringify(store.waitingInviteJoinKeys(Date.now()))).not.toContain(tunnel.joinKey);
});

unixOnlyTest("a key that is over is told so again after a restart, until its time is up, and then not at all", async () => {
  const clock = { now: Date.now() };
  const first = host({}, () => clock.now);
  const { device } = first.devices.admit("Phone", first.store.ownerId());
  const key = newKeyPair().publicKey;
  first.p2p.register(device.id, key);
  first.p2p.forget(device.id);
  first.devices.revoke(device.id);
  await commandsRead(2);
  first.p2p.stop();
  writeFileSync(commandsFile, "");

  clock.now += 29 * DAY;
  startedAgain(first.store, () => clock.now);
  const [pinnedAgain] = await commandsRead(1);
  expect(pinnedAgain!.pin).toMatchObject({ key });
  expect((await askedThrough(pinnedAgain!.pin!.socket, "/ws")).status).toBe(401);
  p2p!.stop();
  writeFileSync(commandsFile, "");

  clock.now += 2 * DAY;
  startedAgain(first.store, () => clock.now);
  await Bun.sleep(200);
  expect(readFileSync(commandsFile, "utf8")).toBe("");
  expect(first.store.keysOver()).toEqual([]);
  expect(p2p!.refusedKey(key)).toBeNull();
});

test("a sidecar that can't start is tried again later, and the host keeps running", async () => {
  const logged: string[] = [];
  const sidecar = new Sidecar(() => [join(folder, "missing-sidecar")], (line) => logged.push(line));
  sidecar.start();
  sidecar.pin({ key: newKeyPair().publicKey, address: "fd12:3456:789a:1::2", socket: join(folder, "a.sock") });
  sidecar.stop();
  expect(logged[0]).toStartWith("the sidecar did not start");
  expect(logged[1]).toBe("starting the sidecar again in 1 s");
});

unixOnlyTest("the sidecar is told of browsers' offers and says what came of each, with SHA-256 fingerprints as uppercase hex alone, and where it is, proven", async () => {
  const fingerprint = Array.from({ length: 32 }, () => "AB").join(":");
  const tells = [
    { browser_answer: { id: "b1", sdp: "v=0 answer", fingerprint, remote_fingerprint: fingerprint } },
    { browser_answer: { id: "b2", sdp: "v=0 answer", fingerprint: `sha-256 ${fingerprint}`, remote_fingerprint: fingerprint } },
    { browser_failed: { id: "b3", why: "busy" } },
    { browser_closed: { id: "b1" } },
    { browser_addresses: { addresses: [{ address: "203.0.113.7", proof: "AAAA_-" }] } },
    { browser_addresses: { addresses: [{ address: "203.0.113.7", proof: "not base64url!" }] } },
  ];
  const said: SidecarOnBrowser[] = [];
  const logged: string[] = [];
  const sidecar = new Sidecar(() => [fakeSidecar(tells.map((line) => JSON.stringify(line)).join("\n"))], (line) => logged.push(line), undefined, undefined, undefined, (heard) => said.push(heard));
  sidecar.start();
  sidecar.browserOffer({ id: "b1", sdp: "v=0 offer", socket: join(folder, "browsers.sock") });
  sidecar.browserClose("b1");
  expect(await commandsRead(2)).toEqual([{ browser_offer: { id: "b1", sdp: "v=0 offer", socket: join(folder, "browsers.sock") } }, { browser_close: { id: "b1" } }] as never);
  const deadline = Date.now() + 12_000;
  while (said.length < 4 && Date.now() < deadline) await Bun.sleep(20);
  await Bun.sleep(50);
  sidecar.stop();
  expect(said).toEqual([
    { answered: { id: "b1", sdp: "v=0 answer", fingerprint, remoteFingerprint: fingerprint } },
    { failed: { id: "b3", why: "busy" } },
    { closed: { id: "b1" } },
    { proven: [{ address: "203.0.113.7", proof: "AAAA_-" }] },
  ]);
  expect(logged.some((line) => line.includes('"b2"'))).toBe(true);
});

unixOnlyTest("a sidecar whose UDP port something else took moves to another port, keeps it, and is reached there", async () => {
  const taken = tunnelIdentity(join(folder, "p2p")).udpPort;
  const { p2p, devices } = host({ binary: sidecarFindingTaken(taken) });
  const { code, expiresAt } = devices.invite();

  expect(await p2p.invite(code, expiresAt)).not.toBeNull();
  const moved = tunnelIdentity(join(folder, "p2p")).udpPort;
  expect(moved).not.toBe(taken);
  const startedWith = readFileSync(argumentsFile, "utf8").split("\n");
  expect(startedWith).toContain(`--udp=0.0.0.0:${moved}`);
  expect(startedWith.filter((argument) => argument.startsWith("--candidate=")).every((candidate) => candidate.endsWith(`:${moved}`))).toBe(true);
});

unixOnlyTest("paired devices are let in again when the host starts", async () => {
  const first = host();
  const { device } = first.devices.admit("Phone", first.store.ownerId());
  const key = newKeyPair().publicKey;
  const { deviceAddress } = first.p2p.register(device.id, key);
  first.p2p.stop();
  writeFileSync(commandsFile, "");
  const listening = new Map<string, TunnelEnd>();
  p2p = new PeerToPeer({ binary: fakeSidecar(), broker: { address: "203.0.113.7:47800", key: brokerKey } }, join(folder, "p2p"), first.store);
  p2p.start((socket, end) => {
    listening.set(socket, end);
    return { stop: () => listening.delete(socket) };
  });
  expect((await commandsRead(1))[0]).toMatchObject({ pin: { key, address: deviceAddress } });
  expect([...listening.values()]).toContainEqual({ deviceId: device.id });
  expect(existsSync(join(folder, "p2p", "key"))).toBe(true);
});

unixOnlyTest("a host with no device to reach starts no sidecar, until something needs it", async () => {
  const { p2p, devices } = host();
  await Bun.sleep(100);
  expect(existsSync(argumentsFile), "nothing started the sidecar").toBe(false);
  const { code, expiresAt } = devices.invite();
  expect(await p2p.invite(code, expiresAt)).not.toBeNull();
  await commandsRead(1);
  expect(existsSync(argumentsFile)).toBe(true);
});

test("without the environment, the host uses the built-in broker and a sidecar it downloads, once both exist", () => {
  const broker = { address: "p2p.example.com:47800", key: brokerKey };
  const sidecar = downloadedSidecar(folder, "darwin-arm64", "ab".repeat(32))!;
  expect(sidecar.download.url).toBe(`https://github.com/getmirador/mirador/releases/download/${SIDECAR_RELEASE}/mirador-p2p-darwin-arm64`);
  expect(sidecar.path).toBe(join(folder, "p2p", "bin", `${"ab".repeat(6)}-mirador-p2p-darwin-arm64`));
  expect(peerToPeerSettings({}, { sidecar, broker })).toEqual({ binary: sidecar.path, download: sidecar.download, broker });
  expect(peerToPeerSettings({}, { sidecar, broker: null }), "no broker yet").toBeNull();
  expect(peerToPeerSettings({}, { sidecar: null, broker }), "none published for this machine").toBeNull();
  expect(downloadedSidecar(folder, "freebsd-x64", undefined)).toBeNull();
  const environment = { MIRADOR_P2P_BINARY: "/bin/mirador-p2p", MIRADOR_P2P_BROKER: "203.0.113.7:47800", MIRADOR_P2P_BROKER_KEY: brokerKey };
  expect(peerToPeerSettings(environment, { sidecar, broker })).toEqual({ binary: "/bin/mirador-p2p", broker: { address: "203.0.113.7:47800", key: brokerKey } });
});

/** Serves `body` at /sidecar, counting the requests, as the release's download does. */
function sidecarServer(body: string) {
  const served = { count: 0 };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => (new URL(request.url).pathname === "/sidecar" ? (served.count++, new Response(body)) : new Response("Not Found", { status: 404 })),
  });
  return { url: `http://127.0.0.1:${server.port}/sidecar`, served, stop: () => server.stop(true) };
}
const sha256Of = (text: string) => createHash("sha256").update(text).digest("hex");

unixOnlyTest("the sidecar is downloaded once, checked against its SHA-256, and replaces the ones earlier versions downloaded", async () => {
  const script = "#!/bin/sh\necho downloaded\n";
  const server = sidecarServer(script);
  try {
    const bin = join(folder, "bin");
    const path = join(bin, "new-sidecar");
    await installSidecar(join(bin, "old-sidecar"), { url: server.url, sha256: sha256Of(script) });
    await installSidecar(path, { url: server.url, sha256: sha256Of(script) });
    await installSidecar(path, { url: server.url, sha256: sha256Of(script) });
    expect(server.served.count, "the one already there is kept").toBe(2);
    expect(readdirSync(bin)).toEqual(["new-sidecar"]);
    expect(statSync(path).mode & 0o777).toBe(0o755);
    expect(spawnSync(path, { encoding: "utf8" }).stdout).toBe("downloaded\n");
    await expect(installSidecar(join(bin, "other"), { url: server.url, sha256: "0".repeat(64) })).rejects.toThrow(/not the expected one/);
    expect(readdirSync(bin), "a file that isn't the expected one is never kept").toEqual(["new-sidecar"]);
  } finally {
    server.stop();
  }
});

unixOnlyTest("when the sidecar can't be downloaded, an invite offers no tunnel, and the next one tries again", async () => {
  const script = `#!/bin/sh\nprintf '%s\\n' "$@" > '${argumentsFile}.tmp' && mv '${argumentsFile}.tmp' '${argumentsFile}'\necho '{"broker":"reached"}'\ncat >> '${commandsFile}'\n`;
  const server = sidecarServer(script);
  try {
    const sha256 = sha256Of(script);
    const { p2p, devices, settings } = host({ binary: join(folder, "bin", "sidecar"), download: { url: `${server.url}-missing`, sha256 } });
    const first = devices.invite();
    expect(await p2p.invite(first.code, first.expiresAt)).toBeNull();
    settings.download = { url: server.url, sha256 };
    const second = devices.invite();
    expect(await p2p.invite(second.code, second.expiresAt)).not.toBeNull();
    expect((await commandsRead(1))[0]).toHaveProperty("pin");
  } finally {
    server.stop();
  }
});

unixOnlyTest("an invite offers the tunnel once the broker answers the sidecar, and says where peer to peer stands", async () => {
  const { p2p, devices, statuses } = host();
  expect(p2p.peerToPeerStatus()).toBe("waiting");
  const { code, expiresAt } = devices.invite();
  expect(await p2p.invite(code, expiresAt)).not.toBeNull();
  expect(statuses).toEqual(["connecting", "ready"]);
});

unixOnlyTest("while the broker doesn't answer, an invite offers no tunnel, as devices would find no way in", async () => {
  const { p2p, devices } = host({ binary: fakeSidecar("starting") });
  const { code, expiresAt } = devices.invite();
  expect(await p2p.invite(code, expiresAt, 200)).toBeNull();
  expect(p2p.peerToPeerStatus()).toBe("connecting");
});

unixOnlyTest("a broker that stops answering makes peer to peer unreachable, and invites go without the tunnel", async () => {
  const { p2p, devices, statuses } = host({ binary: fakeSidecar(`{"broker":"reached"}\n{"broker":"lost"}`) });
  const first = devices.invite();
  await p2p.invite(first.code, first.expiresAt, 200);
  await peerToPeerReaches(p2p, "broker-unreachable");
  expect(statuses).toEqual(["connecting", "ready", "broker-unreachable"]);
  const second = devices.invite();
  expect(await p2p.invite(second.code, second.expiresAt, 200)).toBeNull();
}, 15_000);

unixOnlyTest("a sidecar that couldn't be downloaded says so", async () => {
  const { p2p, devices } = host({ binary: join(folder, "bin", "sidecar"), download: { url: "http://127.0.0.1:9/sidecar", sha256: "0".repeat(64) } });
  const { code, expiresAt } = devices.invite();
  expect(await p2p.invite(code, expiresAt)).toBeNull();
  expect(p2p.peerToPeerStatus()).toBe("sidecar-unavailable");
});

/** A sidecar released for download: it writes down its arguments and commands as `fakeSidecar` does. */
const releasedSidecar = () => `#!/bin/sh\nprintf '%s\\n' "$@" > '${argumentsFile}.tmp' && mv '${argumentsFile}.tmp' '${argumentsFile}'\necho '{"broker":"reached"}'\ncat >> '${commandsFile}'\n`;

/** The share keys the host registered with the broker, once it has registered any or a few seconds have passed. */
async function registeredWith(broker: ReturnType<typeof fakeBroker>) {
  const keys = () => broker.connections.flatMap(({ said }) => said.flatMap(({ register }) => (register ? [register.key] : [])));
  const deadline = Date.now() + 3000;
  while (keys().length === 0 && Date.now() < deadline) await Bun.sleep(20);
  return keys();
}

const readingBrowsers = (broker: ReturnType<typeof fakeBroker>) => ({ browsers: { signal: broker.url, pageOrigin: "http://127.0.0.1:8" }, browserAddresses: ["127.0.0.1"] });

unixOnlyTest("live shares are registered with the broker whenever the sidecar starts, also when an invite starts it after its download failed", async () => {
  const script = releasedSidecar();
  const server = sidecarServer(script);
  const broker = fakeBroker();
  try {
    const sha256 = sha256Of(script);
    const shares = [newShareKey()];
    const { p2p, devices, settings } = host({ binary: join(folder, "bin", "sidecar"), download: { url: `${server.url}-missing`, sha256 }, ...readingBrowsers(broker) });
    p2p.startBrowsers(() => ({ stop: () => {} }), () => shares);
    await peerToPeerReaches(p2p, "sidecar-unavailable");
    expect(broker.connections).toHaveLength(0);
    settings.download = { url: server.url, sha256 };
    const { code, expiresAt } = devices.invite();
    expect(await p2p.invite(code, expiresAt)).not.toBeNull();
    expect(await registeredWith(broker)).toEqual([shares[0].publicKey]);
  } finally {
    broker.stop();
    server.stop();
  }
});

unixOnlyTest("while shares are live, a sidecar whose download failed is tried again by itself, slower each time, and registers them once it runs", async () => {
  const script = releasedSidecar();
  const failedAt: number[] = [];
  let released = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (released ? new Response(script) : (failedAt.push(Date.now()), new Response("Not Found", { status: 404 }))) });
  const broker = fakeBroker();
  const failures = async (count: number) => {
    const deadline = Date.now() + 3000;
    while (failedAt.length < count && Date.now() < deadline) await Bun.sleep(10);
    return failedAt.length;
  };
  try {
    const retry = { firstMs: 100, lastMs: 400 };
    const shares = [newShareKey()];
    const { p2p } = host({ binary: join(folder, "bin", "sidecar"), download: { url: `http://127.0.0.1:${server.port}/sidecar`, sha256: sha256Of(script) }, ...readingBrowsers(broker) }, Date.now, retry);
    p2p.startBrowsers(() => ({ stop: () => {} }), () => shares);
    expect(await failures(4)).toBe(4);
    const waited = failedAt.slice(1).map((at, index) => at - failedAt[index]);
    expect(waited.map((ms, index) => ms >= retry.firstMs * 2 ** index - 5), `waited ${waited.join(", ")} ms`).toEqual([true, true, true]);

    shares.length = 0;
    p2p.sharesChanged();
    await Bun.sleep(retry.lastMs * 2);
    expect(failedAt, "with no share live, nothing needs the sidecar").toHaveLength(4);

    shares.push(newShareKey());
    p2p.sharesChanged();
    expect(await failures(5)).toBe(5);
    released = true;
    expect(await registeredWith(broker)).toEqual([shares[0].publicKey]);
  } finally {
    broker.stop();
    server.stop(true);
  }
});

unixOnlyTest("paired devices also retry a failed sidecar download by themselves without any live share or new invite", async () => {
  const script = releasedSidecar();
  let attempts = 0;
  let released = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (released ? new Response(script) : (attempts += 1, new Response("Not Found", { status: 404 }))) });
  try {
    const store = new Store(":memory:");
    const devices = new DeviceService(store);
    const { device } = devices.admit("Phone", store.ownerId());
    store.setDeviceTunnel(device.id, { key: newKeyPair().publicKey, address: newDeviceAddress(tunnelIdentity(folder).prefix) });
    const settings: PeerToPeerSettings = {
      binary: join(folder, "bin", "sidecar"),
      broker: { address: "127.0.0.1:1", key: brokerKey },
      download: { url: `http://127.0.0.1:${server.port}/sidecar`, sha256: sha256Of(script) },
    };
    p2p = new PeerToPeer(settings, folder, store, Date.now, undefined, { firstMs: 80, lastMs: 300 });
    p2p.start(() => ({ stop: () => {} }));
    await peerToPeerReaches(p2p, "sidecar-unavailable");
    const deadline = Date.now() + 2000;
    while (attempts < 2 && Date.now() < deadline) await Bun.sleep(20);
    expect(attempts).toBeGreaterThanOrEqual(2);
    released = true;
    await peerToPeerReaches(p2p, "ready");
    expect(existsSync(argumentsFile)).toBe(true);
  } finally {
    server.stop(true);
  }
});

unixOnlyTest("a sidecar that exits immediately on startup reports broker-unreachable without waiting for timeout", async () => {
  const binary = join(folder, "crashing-sidecar");
  writeFileSync(binary, `#!/bin/sh\nexit 1\n`);
  chmodSync(binary, 0o755);
  const { p2p, devices, statuses } = host({ binary });
  const { code, expiresAt } = devices.invite();
  await p2p.invite(code, expiresAt, 200);
  await peerToPeerReaches(p2p, "broker-unreachable");
  expect(statuses).toEqual(["connecting", "broker-unreachable"]);
  expect(p2p.peerToPeerStatus()).toBe("broker-unreachable");
}, 15_000);

test("joinerAddress derives the same address in the host's /64 regardless of IPv6 spelling, unique per key and never the host", () => {
  const first = newKeyPair().publicKey;
  const second = newKeyPair().publicKey;
  const derived = joinerAddress("fd12:3456:789a:1::1", first);
  expect(derived).toBe(joinerAddress("fd12:3456:789a:1:0:0:0:1", first));
  expect(derived.startsWith("fd12:3456:789a:1:")).toBe(true);
  expect(derived).not.toBe("fd12:3456:789a:1:0:0:0:1");
  expect(joinerAddress("fd12:3456:789a:1::1", second)).not.toBe(derived);
});

/** A fake sidecar whose stdout lines can be pushed from the test by appending to `eventsFile`, exiting when stdin closes. */
function interactiveFakeSidecar(eventsFile: string) {
  writeFileSync(eventsFile, `{"broker":"reached"}\n`);
  const binary = join(folder, "interactive-sidecar");
  writeFileSync(
    binary,
    `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argumentsFile)}, process.argv.slice(2).join("\\n") + "\\n");
let offset = 0;
const flush = () => {
  const data = readFileSync(${JSON.stringify(eventsFile)}, "utf8");
  if (data.length > offset) {
    process.stdout.write(data.slice(offset));
    offset = data.length;
  }
};
flush();
const timer = setInterval(flush, 10);
for await (const chunk of Bun.stdin.stream()) appendFileSync(${JSON.stringify(commandsFile)}, Buffer.from(chunk));
clearInterval(timer);
`,
  );
  chmodSync(binary, 0o755);
  return {
    binary,
    tell: (message: object) => writeFileSync(eventsFile, `${JSON.stringify(message)}\n`, { flag: "a" }),
  };
}

unixOnlyTest("room invites admit each joiner's own key to the invite's socket at its derived address, reject collisions and device keys, and clean up when withdrawn or over", async () => {
  const eventsFile = join(folder, "events");
  const fake = interactiveFakeSidecar(eventsFile);
  const { p2p, devices, listening, store } = host({ binary: fake.binary });

  const deviceInvite = devices.invite();
  const deviceTunnel = (await p2p.invite(deviceInvite.code, deviceInvite.expiresAt))!;
  expect(deviceTunnel.admits).toBeUndefined();

  const roomCode = "ROOM-ABCD-EFGH-JKLM";
  const roomTunnel = (await p2p.invite(roomCode, Date.now() + 60_000))!;
  expect(roomTunnel.admits).toBe(true);

  const pairedKey = newKeyPair().publicKey;
  p2p.register(devices.admit("Phone", store.ownerId()).device.id, pairedKey);

  const initial = await commandsRead(3);
  const deviceInvitePin = initial[0]!.pin!;
  const roomInvitePin = initial[1]!.pin!;
  expect(deviceInvitePin).not.toHaveProperty("admits");
  expect(roomInvitePin).toMatchObject({ admits: true });
  const roomSocket = [...listening].find(([, end]) => "inviteKey" in end && end.inviteKey === inviteKey(roomCode))![0];
  expect(roomInvitePin.socket).toBe(roomSocket);

  // Admissions through a non-admitting device invite, or naming a paired device / invite / host key, are ignored.
  const eveKey = newKeyPair().publicKey;
  const finnKey = newKeyPair().publicKey;
  fake.tell({ admitted: { invite: deviceInvitePin.key, key: newKeyPair().publicKey } });
  fake.tell({ admitted: { invite: roomInvitePin.key, key: pairedKey } });
  fake.tell({ admitted: { invite: roomInvitePin.key, key: roomInvitePin.key } });
  fake.tell({ admitted: { invite: roomInvitePin.key, key: p2p.publicKey } });
  fake.tell({ admitted: { invite: roomInvitePin.key, key: eveKey } });
  fake.tell({ admitted: { invite: roomInvitePin.key, key: finnKey } });

  const afterAdmit = await commandsRead(5);
  expect(afterAdmit[3]).toEqual({
    pin: { key: eveKey, address: joinerAddress(roomTunnel.hostAddress, eveKey), socket: roomSocket, socket_only: true },
  });
  expect(afterAdmit[4]).toEqual({
    pin: { key: finnKey, address: joinerAddress(roomTunnel.hostAddress, finnKey), socket: roomSocket, socket_only: true },
  });
  expect(p2p.refusedKey(eveKey)?.status).toBe(409);

  // Withdrawing the room invite unpins every admitted key and moves the invite's own key to key-over with admits: true.
  p2p.inviteWithdrawn(inviteKey(roomCode));
  const afterWithdraw = await commandsRead(9);
  const unpinned = afterWithdraw.slice(5, 8).map((command) => command.unpin?.key);
  expect(unpinned).toEqual([eveKey, finnKey, roomInvitePin.key]);
  const keyOverPin = afterWithdraw[8]!.pin!;
  expect(keyOverPin).toMatchObject({ key: roomInvitePin.key, socket_only: true, admits: true });

  // A late joiner pasting the withdrawn link is admitted to the key-over socket and told the invite is over.
  const lateKey = newKeyPair().publicKey;
  fake.tell({ admitted: { invite: roomInvitePin.key, key: lateKey } });
  const afterLate = await commandsRead(10);
  expect(afterLate[9]).toEqual({
    pin: { key: lateKey, address: joinerAddress(roomTunnel.hostAddress, lateKey), socket: keyOverPin.socket, socket_only: true },
  });
  const answer = await askedThrough(keyOverPin.socket, "/join-challenges", { method: "POST" });
  expect(answer.status).toBe(403);
  expect(problemInHeader(answer.headers.get(PROBLEM_HEADER))).toEqual({ code: "invite-code-wrong" });
});

unixOnlyTest("a room invite caps its admitted joiner keys and evicts the oldest first", async () => {
  const eventsFile = join(folder, "events-cap");
  const fake = interactiveFakeSidecar(eventsFile);
  const { p2p } = host({ binary: fake.binary });
  const roomCode = "ROOM-BCDE-FGHJ-KLMN";
  await p2p.invite(roomCode, Date.now() + 60_000);
  const [invitePin] = await commandsRead(1);
  const keys = Array.from({ length: MOST_ADMITTED_PER_INVITE + 1 }, () => newKeyPair().publicKey);
  keys.forEach((key) => fake.tell({ admitted: { invite: invitePin!.pin!.key, key } }));
  const commands = await commandsRead(1 + MOST_ADMITTED_PER_INVITE + 2);
  expect(commands.at(-2)).toEqual({ unpin: { key: keys[0]! } });
  expect(commands.at(-1)!.pin).toMatchObject({ key: keys.at(-1), socket_only: true });
});
