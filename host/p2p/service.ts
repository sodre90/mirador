import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { PeerToPeerStatus } from "../../shared/protocol.ts";
import type { DeviceTunnel, InviteTunnel, TunnelPlaces } from "../../shared/tunnel.ts";
import { inviteKey, isRoomInviteCode } from "../devices.ts";
import { SenderLimit } from "../join-requests.ts";
import { problemResponse } from "../problem-response.ts";
import type { KeyOverKind, PublicTunnelKey, Store } from "../store.ts";
import { canonicalTunnelAddress, hostAddressIn, isTunnelKey, joinerAddress, newDeviceAddress, newKeyPair, tunnelIdentity, tunnelIdentityOnAnotherPort, type TunnelIdentity } from "./identity.ts";
import { BrowserSignal, type AnsweredBrowser, type SignedShare } from "./browser-signal.ts";
import { Sidecar, type AdmittedJoiner } from "./sidecar.ts";
import { installSidecar, type DownloadedSidecar, type SidecarDownload } from "./sidecar-download.ts";

/** Inside the tunnel, devices reach the host's web server at this port of its tunnel address. */
export const TUNNEL_PORT = 4600;
/** And its canvas server at this one, which serves every paired device alike, as it does on the network. */
export const CANVAS_TUNNEL_PORT = 4601;
/**
 * A used invite's one-time key is let in a little longer, so the reply to the join that used it gets back through the
 * tunnel; it reaches nothing but joining, with a code that no longer works.
 */
const JOIN_KEY_KEPT_AFTER_USE_MS = 10_000;
/**
 * How long a key that is over still hears so. A device's long enough for a Mirador that was off meanwhile to come back
 * and learn it; an invite's only while someone may still try a link they were sent, as links get passed around.
 */
const KEY_OVER_FOR_MS: Record<KeyOverKind, number> = { device: 30 * 24 * 60 * 60_000, invite: 24 * 60 * 60_000 };
/** At most this many of each kind at once, the newest kept, so invites never push out removed devices' keys: each is a pin of the sidecar and a row of the store. */
export const MOST_KEYS_OVER_OF_A_KIND = 50;
/** Most admitted joiner keys kept at once for one waiting room invite, oldest evicted first. */
export const MOST_ADMITTED_PER_INVITE = 32;
/** Most admitted joiner keys kept at once for one ended invite, so late paste-ins still learn it is over. */
export const MOST_ADMITTED_PER_KEY_OVER = 16;
const ADMITTED_KEY_LIFETIME_MS = 5 * 60_000;
const ADMITTED_KEY_OVER_LIFETIME_MS = 2 * 60_000;
/** How often the keys over whose time ran out are let go. */
const KEYS_OVER_LET_GO_EVERY_MS = 60 * 60_000;

/**
 * All a key that is over reaches, the same for every request, path and socket asked for: what its holder gets at this
 * host's address once it is over. A revoked device's token is unauthorized there, and a used, expired or withdrawn
 * invite's code wrong, which tells a person's Mirador it is out, or that its invite is, rather than nothing answering.
 */
const ANSWER_TO_KEY_OVER: Record<KeyOverKind, () => Response> = {
  device: () => new Response("unauthorized", { status: 401 }),
  invite: () => problemResponse({ code: "invite-code-wrong" }, 403),
};
/** Answers a minute to each key that is over, on a socket of its own, so one asking often makes no other wait; a budget apart from joining's. */
export const MOST_ANSWERS_TO_A_KEY_OVER_A_MINUTE = 120;
const ANSWER_TO_KEY_OVER_TOO_OFTEN: Record<KeyOverKind, () => Response> = {
  device: () => new Response("too many requests", { status: 429 }),
  invite: () => problemResponse({ code: "join-too-often" }, 429),
};
/** An invite waits this long for a sidecar that just started to hear from the broker, before it goes without the tunnel. */
export const INVITE_WAITS_FOR_BROKER_MS = 5_000;
/** A started sidecar the broker hasn't answered in this long can't be found through it: a firewall, or no network. */
const BROKER_UNREACHABLE_AFTER_MS = 15_000;
/** Longer paths don't fit in a Unix socket's address on macOS (104 bytes) and Linux (108). */
export const LONGEST_SOCKET_PATH = 100;

/** How long after a failed download of the sidecar it is tried again while shares are live, twice as long each time up to `lastMs`. */
export interface SidecarDownloadRetry {
  firstMs: number;
  lastMs: number;
}
const SIDECAR_DOWNLOAD_RETRY: SidecarDownloadRetry = { firstMs: 15_000, lastMs: 15 * 60_000 };

export interface PeerToPeerSettings {
  binary: string;
  /** Where to fetch the binary from the first time it is needed, when the environment does not name one. */
  download?: SidecarDownload;
  broker: { address: string; key: string };
  /** Where devices reach the broker, when it is not where this host does: a broker on this machine, say. */
  deviceBroker?: string;
  /** Addresses devices may reach the sidecar at besides this machine's own, such as a port forwarded on the router. */
  candidates?: string[];
  /** The canvas server on this machine's loopback, which devices reach through the tunnel at CANVAS_TUNNEL_PORT. */
  canvasAssetsPort?: number;
  /** Where browsers read shares peer to peer: the broker's signaling and the page they read on. */
  browsers?: BrowsersReadThrough;
  /** The addresses the sidecar takes browsers at, in place of this machine's own: 127.0.0.1 in tests. */
  browserAddresses?: string[];
}

export interface BrowsersReadThrough {
  signal: string;
  /** The origin whose /share/ page reads a share peer to peer. */
  pageOrigin: string;
}

type Broker = PeerToPeerSettings["broker"];

/** The broker hosts use when the environment names none. Devices keep its name from their invites, so it moves with DNS, never by renaming. */
export const BUILT_IN_BROKER: Broker = { address: "p2p.getmirador.app:47800", key: "PsrAwnWrWi1LsRJnRUE8vcZNAAwXdgPu9Vfq60bipRA=" };

/**
 * Where browsers read a share peer to peer with the built-in broker: its signaling, and the website's share page on an
 * origin of its own, so the keys its readers keep share no origin with the rest of the site. The broker's Caddy serves
 * that origin from the website (getmirador/mirador-ops).
 */
export const BUILT_IN_BROWSERS: BrowsersReadThrough = { signal: "wss://p2p.getmirador.app/signal", pageOrigin: "https://share.getmirador.app" };

export interface BuiltInPeerToPeer {
  sidecar: DownloadedSidecar | null;
  broker: Broker | null;
  /** Only with the built-in broker: with one the environment names, browsers read through the signaling it names too, or not at all. */
  browsers?: BrowsersReadThrough;
}

/**
 * The environment's sidecar and broker win, and naming only some of them is a mistake worth saying. Without them, the
 * host connects peer to peer through the built-in broker, with a sidecar it downloads the first time it needs one,
 * unless MIRADOR_P2P=off keeps it from reaching out at all, as the hosts of tests are kept.
 */
export function peerToPeerSettings(environment: Record<string, string | undefined>, builtIn: BuiltInPeerToPeer): PeerToPeerSettings | null {
  const { MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: address, MIRADOR_P2P_BROKER_KEY: key } = environment;
  if (!binary && !address && !key) {
    const { sidecar, broker, browsers } = builtIn;
    return environment.MIRADOR_P2P !== "off" && sidecar && broker ? { binary: sidecar.path, download: sidecar.download, broker, ...(browsers && { browsers }) } : null;
  }
  if (!binary || !address || !key) throw new Error("Peer to peer needs MIRADOR_P2P_BINARY, MIRADOR_P2P_BROKER and MIRADOR_P2P_BROKER_KEY together.");
  if (!isTunnelKey(key)) throw new Error("MIRADOR_P2P_BROKER_KEY is not a key: it is 32 bytes in base64.");
  const deviceBroker = environment.MIRADOR_P2P_DEVICE_BROKER || undefined;
  const candidates = listIn(environment.MIRADOR_P2P_CANDIDATES);
  return { binary, broker: { address, key }, ...(deviceBroker && { deviceBroker }), ...(candidates.length && { candidates }), ...browsersIn(environment) };
}

const listIn = (value: string | undefined) => value?.split(",").map((each) => each.trim()).filter(Boolean) ?? [];

/** Browsers read peer to peer through the signaling and page the environment names; tests name both on this machine. */
function browsersIn(environment: Record<string, string | undefined>): Pick<PeerToPeerSettings, "browsers" | "browserAddresses"> {
  const { MIRADOR_P2P_SIGNAL: signal, MIRADOR_P2P_SHARE_ORIGIN: pageOrigin } = environment;
  if (!signal && !pageOrigin) return {};
  if (!signal || !pageOrigin) throw new Error("Browsers read peer to peer with MIRADOR_P2P_SIGNAL and MIRADOR_P2P_SHARE_ORIGIN together.");
  const browserAddresses = listIn(environment.MIRADOR_P2P_BROWSER_IPS);
  return { browsers: { signal, pageOrigin }, ...(browserAddresses.length && { browserAddresses }) };
}

/**
 * Peer to peer the environment names is a setting worth failing on; the built-in one nobody asked for never keeps the
 * host from starting, which goes without it and says why.
 */
export function peerToPeerUnlessBuiltInFails<Made>(environment: Record<string, string | undefined>, make: () => Made): Made | null {
  try {
    return make();
  } catch (error) {
    if (environment.MIRADOR_P2P_BINARY) throw error;
    console.error(`Peer to peer is off: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Who a tunnel listener's connections come from: a paired device, or whoever holds the one-time key of the invite whose
 * code `inviteKey` keeps, as each invite's key reaches a socket of its own.
 */
export type TunnelEnd = { deviceId: string } | { inviteKey: string };

/** A server listening on a Unix socket for one end of the tunnel. */
export interface TunnelListener {
  stop(): void;
}

export type ServeTunnel = (socket: string, end: TunnelEnd) => TunnelListener;

/** Refused because of what the device sent, so the request answers with a 4xx status. */
export class TunnelRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface AdmittedKey {
  key: string;
  address: string;
  expires: ReturnType<typeof setTimeout>;
}

interface JoinKey {
  pinned: PublicTunnelKey;
  socket: string;
  admits: boolean;
  listener: TunnelListener;
  expires: ReturnType<typeof setTimeout>;
  admitted: Map<string, AdmittedKey>;
}

interface KeyOverEntry {
  kind: KeyOverKind;
  address: string;
  socket: string;
  listener: TunnelListener;
  admitted: Map<string, AdmittedKey>;
}

/** Most local addresses passed to the sidecar, for browsers or device candidates. */
const MOST_LOCAL_ADDRESSES = 8;

/**
 * Bridges to Docker's and Podman's containers and to virtual machines, which neither browsers nor paired devices
 * elsewhere reach this machine through. Only Docker's br- goes: on Linux, a bridge such as br0 often carries the
 * machine's address on its network.
 */
const VIRTUAL_BRIDGE = /^(docker(?:\d|_gwbridge)|br-|veth|podman\d|virbr\d|vboxnet\d|vmnet\d|bridge\d)/;

const realAddressesIn = (interfaces: ReturnType<typeof networkInterfaces>) =>
  Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_BRIDGE.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((address) => !address.internal);

/** The first 64 bits of an IPv6 address, expanded, so rotated temporary addresses on one interface share a key. */
function ipv6Prefix64(address: string) {
  const [head, tail] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = tail !== undefined ? Math.max(0, 8 - left.length - right.length) : 0;
  return [...left, ...Array<string>(missing).fill("0"), ...right]
    .slice(0, 4)
    .map((group) => group.padStart(4, "0"))
    .join(":");
}

/**
 * This machine's addresses a browser may reach: IPv4 ones off loopback, and one global IPv6 address per interface and
 * /64 prefix (leaving out rotated and deprecated temporary duplicates that would crowd out real interfaces), on any
 * interface but a virtual bridge. The sidecar conceals them behind ephemeral `.local` mDNS names in its answers.
 */
export function browserAddresses(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()) {
  const seenPrefixes = new Set<string>();
  return Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_BRIDGE.test(name))
    .flatMap(([name, addresses]) => (addresses ?? []).map((info) => ({ name, info })))
    .filter(({ info }) => !info.internal)
    .filter(({ name, info }) => {
      if (info.family === "IPv4") return true;
      if (/^f[cde]/i.test(info.address)) return false;
      const prefix = `${name}/${ipv6Prefix64(info.address)}`;
      if (seenPrefixes.has(prefix)) return false;
      seenPrefixes.add(prefix);
      return true;
    })
    .map(({ info }) => info.address)
    .slice(0, MOST_LOCAL_ADDRESSES);
}

/** Addresses on this machine's networks, where a device on the same network may reach the sidecar directly. */
export function localCandidates(udpPort: number, interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()) {
  return realAddressesIn(interfaces)
    .filter((address) => address.family === "IPv4")
    .map(({ address }) => `${address}:${udpPort}`)
    .slice(0, MOST_LOCAL_ADDRESSES);
}

/**
 * Devices reach this host peer to peer through the sidecar: each paired device's tunnel connections arrive on a Unix
 * socket of its own, so the socket says which device it is, and an invite's one-time key reaches only a socket of that
 * invite's own, which serves joining with that invite alone. Paired devices' keys also reach the canvas server, which
 * serves no one's data; invite keys, admitted joiners and keys that are over are pinned `socket_only`.
 *
 * A key that is over, a revoked device's or an ended invite's, is let in a while longer, to a socket of its own that
 * answers nothing but that it is over, so the Mirador holding it learns so instead of hearing nothing; at most
 * MOST_KEYS_OVER_OF_A_KIND of each kind, for KEY_OVER_FOR_MS each, kept in the store across restarts.
 */
export class PeerToPeer {
  private identity: TunnelIdentity;
  private readonly socketFolder: string;
  private readonly sidecar: Sidecar;
  private readonly listeners = new Map<string, TunnelListener>();
  private readonly joinKeys = new Map<string, JoinKey>();
  /** By the key that is over. */
  private readonly keysOver = new Map<string, KeyOverEntry>();
  private readonly answersToKeysOver: SenderLimit;
  private keysOverLettingGo: ReturnType<typeof setInterval> | null = null;
  private serve: ServeTunnel | null = null;
  private sidecarStarted: Promise<boolean> | null = null;
  private status: PeerToPeerStatus = "waiting";
  private statusChanged: () => void = () => {};
  private readonly brokerAnswered = new Set<() => void>();
  private unreachableTimer: ReturnType<typeof setTimeout> | null = null;
  private browserSignal: BrowserSignal | null = null;
  private browsersListener: TunnelListener | null = null;
  private liveShares: () => SignedShare[] = () => [];
  private downloadRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextDownloadRetryMs: number;

  constructor(
    private readonly settings: PeerToPeerSettings,
    folder: string,
    private readonly store: Store,
    private readonly now: () => number = Date.now,
    private readonly joinKeyKeptAfterUseMs = JOIN_KEY_KEPT_AFTER_USE_MS,
    private readonly downloadRetry = SIDECAR_DOWNLOAD_RETRY,
  ) {
    this.nextDownloadRetryMs = downloadRetry.firstMs;
    this.identity = tunnelIdentity(folder);
    this.answersToKeysOver = new SenderLimit(now, MOST_ANSWERS_TO_A_KEY_OVER_A_MINUTE);
    this.socketFolder = join(folder, "s");
    const longestSocket = this.socketFor("device", "any");
    if (Buffer.byteLength(longestSocket) > LONGEST_SOCKET_PATH) throw new Error(`Peer to peer needs a shorter data folder: ${longestSocket} is too long for a Unix socket.`);
    this.sidecar = new Sidecar(
      () => this.sidecarCommand(),
      undefined,
      (reached) => this.brokerContact(reached),
      (joiner) => this.admitJoiner(joiner),
      () => this.moveToAnotherUdpPort(folder),
      (said) => this.browserSignal?.heardFromSidecar(said),
    );
  }

  private sidecarCommand() {
    const { keyFile, prefix, udpPort } = this.identity;
    const { binary, broker, canvasAssetsPort, candidates = [] } = this.settings;
    return [
      binary,
      "sidecar",
      `--udp=0.0.0.0:${udpPort}`,
      `--key-file=${keyFile}`,
      `--address=${hostAddressIn(prefix)}`,
      `--port=${TUNNEL_PORT}`,
      `--broker=${broker.address}`,
      `--broker-key=${broker.key}`,
      ...(canvasAssetsPort ? [`--forward=${CANVAS_TUNNEL_PORT}=127.0.0.1:${canvasAssetsPort}`] : []),
      ...[...localCandidates(udpPort), ...candidates].map((candidate) => `--candidate=${candidate}`),
      ...(this.browsersRead() ? (this.settings.browserAddresses ?? browserAddresses()).map((address) => `--browser-ip=${address}`) : []),
    ];
  }

  /**
   * Whether browsers can read shares peer to peer here: the bridge from the sidecar to the host's share socket is a
   * Unix socket, which the sidecar reaches on macOS and Linux alone.
   */
  browsersRead() {
    return this.settings.browsers !== undefined && process.platform !== "win32";
  }

  /** The origin of the page browsers read a share on peer to peer, when they can here. */
  browserPageOrigin() {
    return this.browsersRead() ? this.settings.browsers!.pageOrigin : null;
  }

  /**
   * Browsers' offers come through the broker for the shares `liveShares` gives, and their data channels reach the share
   * socket `serve` listens on, which only the sidecar can reach, in the 0700 socket folder. Call it after `start`.
   */
  startBrowsers(serve: (socket: string) => TunnelListener, liveShares: () => SignedShare[]) {
    if (!this.browsersRead()) return;
    const socket = this.socketFor("browsers", "share");
    rmSync(socket, { force: true });
    this.browsersListener = serve(socket);
    this.liveShares = liveShares;
    const sidecar = this.sidecar;
    this.browserSignal = new BrowserSignal(this.settings.browsers!.signal, liveShares, {
      offer: ({ id, sdp }) => sidecar.browserOffer({ id, sdp, socket }),
      close: (id) => sidecar.browserClose(id),
    });
    this.sharesChanged();
  }

  /** Registers the live shares with the broker once the sidecar runs, and lets go of the ended ones at once. */
  sharesChanged() {
    const signal = this.browserSignal;
    if (!signal) return;
    if (this.liveShares().length === 0) return signal.sharesChanged();
    void this.sidecarRunning().then((running) => running && signal.sharesChanged());
  }

  /** The browser whose data channel the sidecar bridged, when it is one it answered with these DTLS fingerprints. */
  browserBridged(id: string, fingerprints: string): AnsweredBrowser | null {
    return this.browserSignal?.bridged(id, fingerprints) ?? null;
  }

  private moveToAnotherUdpPort(folder: string) {
    const taken = this.identity.udpPort;
    this.identity = tunnelIdentityOnAnotherPort(folder);
    console.log(`p2p: UDP port ${taken} is taken, so the sidecar moves to ${this.identity.udpPort}`);
  }

  /**
   * Opens a listener for every paired device and every waiting invite's one-time key, pins the keys that are over to
   * theirs, and starts the sidecar once there is a key to let in. An invite that expired while the host was off has its
   * key over from now.
   */
  start(serve: ServeTunnel, statusChanged: () => void = () => {}) {
    this.serve = serve;
    this.statusChanged = statusChanged;
    mkdirSync(this.socketFolder, { recursive: true, mode: 0o700 });
    this.letKeysOverGo();
    const tunnels = this.store.deviceTunnels();
    tunnels.forEach(({ deviceId, key, address }) => this.letIn(deviceId, key, address));
    const waitingJoinKeys = this.store.waitingInviteJoinKeys(this.now());
    waitingJoinKeys.forEach(({ codeKey, key, address, expiresAt, admits }) => this.pinJoinKey(codeKey, { key, address }, expiresAt, admits));
    this.store.takeExpiredInviteJoinKeys(this.now()).forEach((expired) => this.rememberKeyOver(expired, "invite"));
    const letIn = new Set([...tunnels, ...waitingJoinKeys].map(({ key }) => key));
    const keysOver = this.store.keysOver().filter(({ key }) => !letIn.has(key));
    keysOver.forEach(({ key, address, kind }) => this.pinKeyOver({ key, address }, kind));
    this.keysOverLettingGo = setInterval(() => this.letKeysOverGo(), KEYS_OVER_LET_GO_EVERY_MS);
    if (tunnels.length + waitingJoinKeys.length + keysOver.length > 0) void this.sidecarRunning();
  }

  /**
   * Starts the sidecar the first time something needs it, downloading it first when it comes from a release, and
   * registers the live shares once it runs. A download that failed is tried again by whatever needs the sidecar next,
   * and later by itself while paired devices, invites or shares still need it.
   */
  sidecarRunning(): Promise<boolean> {
    this.sidecarStarted ??= this.startSidecar();
    return this.sidecarStarted;
  }

  private needsSidecar() {
    return this.listeners.size > 0 || this.joinKeys.size > 0 || this.keysOver.size > 0 || this.liveShares().length > 0;
  }

  private async startSidecar() {
    try {
      if (this.settings.download) await installSidecar(this.settings.binary, this.settings.download);
    } catch (error) {
      console.error(`p2p: ${error instanceof Error ? error.message : String(error)}`);
      this.sidecarStarted = null;
      this.setStatus("sidecar-unavailable");
      this.downloadAgainLater();
      return false;
    }
    this.nextDownloadRetryMs = this.downloadRetry.firstMs;
    this.setStatus("connecting");
    this.waitForTheBroker();
    this.sidecar.start();
    this.browserSignal?.sharesChanged();
    return true;
  }

  private downloadAgainLater() {
    if (this.downloadRetryTimer || !this.needsSidecar()) return;
    this.downloadRetryTimer = setTimeout(() => {
      this.downloadRetryTimer = null;
      if (!this.needsSidecar()) return;
      void this.sidecarRunning();
    }, this.nextDownloadRetryMs);
    this.nextDownloadRetryMs = Math.min(this.nextDownloadRetryMs * 2, this.downloadRetry.lastMs);
  }

  peerToPeerStatus(): PeerToPeerStatus {
    return this.status;
  }

  private brokerContact(reached: boolean) {
    if (reached) {
      if (this.unreachableTimer) clearTimeout(this.unreachableTimer);
      this.unreachableTimer = null;
      this.setStatus("ready");
      this.brokerAnswered.forEach((answered) => answered());
      this.brokerAnswered.clear();
    } else if (this.status === "ready" || this.status === "connecting") {
      if (this.unreachableTimer) clearTimeout(this.unreachableTimer);
      this.unreachableTimer = null;
      this.setStatus("broker-unreachable");
    }
  }

  /** Until the broker first answers, the sidecar says nothing, so not hearing from it in a while is what tells. */
  private waitForTheBroker() {
    if (this.unreachableTimer) clearTimeout(this.unreachableTimer);
    this.unreachableTimer = setTimeout(() => {
      this.unreachableTimer = null;
      if (this.status === "connecting") this.setStatus("broker-unreachable");
    }, BROKER_UNREACHABLE_AFTER_MS);
  }

  private setStatus(status: PeerToPeerStatus) {
    if (status === this.status) return;
    this.status = status;
    this.statusChanged();
  }

  /** Whether the broker answers, waiting up to `withinMs` for a sidecar that is still connecting. */
  private async brokerReached(withinMs: number) {
    if (this.status === "ready") return true;
    if (this.status !== "connecting") return false;
    return new Promise<boolean>((resolve) => {
      const answered = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.brokerAnswered.delete(answered);
        resolve(false);
      }, withinMs);
      this.brokerAnswered.add(answered);
    });
  }

  stop() {
    if (this.unreachableTimer) clearTimeout(this.unreachableTimer);
    if (this.downloadRetryTimer) clearTimeout(this.downloadRetryTimer);
    if (this.keysOverLettingGo) clearInterval(this.keysOverLettingGo);
    this.browserSignal?.stop();
    this.browsersListener?.stop();
    this.sidecar.stop();
    this.listeners.forEach((listener) => listener.stop());
    this.listeners.clear();
    this.joinKeys.forEach(({ expires, listener, admitted }) => {
      clearTimeout(expires);
      admitted.forEach(({ expires: admittedExpires }) => clearTimeout(admittedExpires));
      listener.stop();
    });
    this.joinKeys.clear();
    this.keysOver.forEach(({ listener, admitted }) => {
      admitted.forEach(({ expires: admittedExpires }) => clearTimeout(admittedExpires));
      listener.stop();
    });
    this.keysOver.clear();
  }

  /** This host's own key in the tunnel, which every device and joiner's handshake checks it holds. */
  get publicKey() {
    return this.identity.publicKey;
  }

  places(): TunnelPlaces {
    return {
      hostKey: this.identity.publicKey,
      hostAddress: hostAddressIn(this.identity.prefix),
      port: TUNNEL_PORT,
      ...(this.settings.canvasAssetsPort && { canvasPort: CANVAS_TUNNEL_PORT }),
      broker: { ...this.settings.broker, address: this.settings.deviceBroker ?? this.settings.broker.address },
    };
  }

  /** Why `key` can't be a device's tunnel key, or null when it can: a key that is over stays over. */
  refusedKey(key: unknown): TunnelRefused | null {
    if (!isTunnelKey(key)) return new TunnelRefused(400, "The tunnel key is not a key: it is 32 bytes in base64.");
    if (this.isJoiningKey(key) || this.store.isKeyOver(key) || this.store.deviceTunnels().some((tunnel) => tunnel.key === key)) return new TunnelRefused(409, "Another device already uses this tunnel key.");
    return null;
  }

  /** Lets the device in with `key` from now on, in place of any key it had; it keeps its address. */
  register(deviceId: string, key: unknown): DeviceTunnel {
    if (!isTunnelKey(key)) throw new TunnelRefused(400, "The tunnel key is not a key: it is 32 bytes in base64.");
    const holder = this.store.deviceTunnels().find((tunnel) => tunnel.key === key);
    if ((holder && holder.deviceId !== deviceId) || this.isJoiningKey(key) || this.store.isKeyOver(key)) throw new TunnelRefused(409, "Another device already uses this tunnel key.");
    const current = this.store.deviceTunnel(deviceId);
    if (!current) throw new TunnelRefused(404, "This device is not paired with this Mirador.");
    const address = current.address ?? newDeviceAddress(this.identity.prefix);
    if (current.key !== key) {
      if (current.key) this.sidecar.unpin(current.key);
      this.store.setDeviceTunnel(deviceId, { key, address });
      this.letIn(deviceId, key, address);
    }
    void this.sidecarRunning();
    return { ...this.places(), deviceAddress: address };
  }

  /** Lets a device in no more, and closes what it had open; unless `keyOver` is false, its key is over from now. Call it before the device is deleted. */
  forget(deviceId: string, { keyOver = true }: { keyOver?: boolean } = {}) {
    const { key, address } = this.store.deviceTunnel(deviceId) ?? {};
    if (key && address) {
      if (keyOver) this.keyOver({ key, address }, "device");
      else this.sidecar.unpin(key);
    }
    this.listeners.get(deviceId)?.stop();
    this.listeners.delete(deviceId);
  }

  /**
   * A one-time key for the invite with `code`, which reaches only a joining socket of the invite's own (pinned
   * `socket_only`), and only until the invite expires; null when the sidecar can't run or the broker doesn't answer, as devices
   * would then find no way in, so the invite offers no tunnel that goes nowhere. A room invite's key also admits each
   * joiner's own key on a session of its own, so several people pasting one link at once never collide.
   */
  async invite(code: string, expiresAt: number, waitForBrokerMs = INVITE_WAITS_FOR_BROKER_MS): Promise<InviteTunnel | null> {
    if (!this.serve || !(await this.sidecarRunning()) || !(await this.brokerReached(waitForBrokerMs))) return null;
    const { privateKey, publicKey } = newKeyPair();
    const joinKey = { key: publicKey, address: newDeviceAddress(this.identity.prefix) };
    const forInvite = inviteKey(code);
    const admits = isRoomInviteCode(code);
    this.store.setInviteJoinKey(forInvite, joinKey);
    this.pinJoinKey(forInvite, joinKey, expiresAt, admits);
    return { ...this.places(), joinKey: privateKey, joinAddress: joinKey.address, name: this.store.machineName(), ...(admits && { admits: true }) };
  }

  /** The one-time key is over from now, also after a restart, though its joining socket keeps it a little longer for the reply. */
  inviteUsed(code: string) {
    const forInvite = inviteKey(code);
    const joinKey = this.joinKeys.get(forInvite);
    if (!joinKey) return;
    this.rememberKeyOver(joinKey.pinned, "invite");
    clearTimeout(joinKey.expires);
    joinKey.expires = setTimeout(() => this.letJoinKeyGo(forInvite), this.joinKeyKeptAfterUseMs);
  }

  /** At once, for an invite withdrawn or gone with its room: `forInvite` is its code as `inviteKey` keeps it. */
  inviteWithdrawn(forInvite: string) {
    this.letJoinKeyGo(forInvite);
  }

  private pinJoinKey(forInvite: string, pinned: PublicTunnelKey, expiresAt: number, admits: boolean) {
    const socket = this.socketFor("invite", forInvite);
    const listener = this.listen(socket, { inviteKey: forInvite });
    const expires = setTimeout(() => this.letJoinKeyGo(forInvite), Math.max(0, expiresAt - this.now()));
    this.joinKeys.set(forInvite, { pinned, socket, admits, listener, expires, admitted: new Map() });
    this.sidecar.pin({ ...pinned, socket, socket_only: true, ...(admits && { admits: true }) });
  }

  /** Its joining socket closes, any joiner keys admitted through it are unpinned, and the invite's key is over. */
  private letJoinKeyGo(forInvite: string) {
    const joinKey = this.joinKeys.get(forInvite);
    if (!joinKey) return;
    this.joinKeys.delete(forInvite);
    clearTimeout(joinKey.expires);
    this.unpinAllAdmitted(joinKey.admitted);
    joinKey.listener.stop();
    this.keyOver(joinKey.pinned, "invite");
  }

  /**
   * Pins a joiner's own key that the sidecar reported from an admission introduction, to that invite's joining socket
   * (or key-over socket once the invite ended), at the address both ends derive from the key.
   */
  private admitJoiner({ invite, key }: AdmittedJoiner) {
    if (!isTunnelKey(invite) || !isTunnelKey(key) || key === this.identity.publicKey) return;
    const target = this.admittingTarget(invite);
    if (!target || target.admitted.has(key) || this.isKeyInUse(key)) return;
    const address = joinerAddress(hostAddressIn(this.identity.prefix), key);
    if (this.isAddressInUse(address)) return;
    while (target.admitted.size >= target.most) {
      const oldest = target.admitted.values().next().value;
      if (!oldest) break;
      this.unpinAdmitted(target.admitted, oldest.key);
    }
    const expires = setTimeout(() => this.unpinAdmitted(target.admitted, key), target.lifetimeMs);
    target.admitted.set(key, { key, address, expires });
    this.sidecar.pin({ key, address, socket: target.socket, socket_only: true });
  }

  private admittingTarget(invite: string) {
    for (const joinKey of this.joinKeys.values()) {
      if (joinKey.pinned.key === invite && joinKey.admits) {
        return { socket: joinKey.socket, admitted: joinKey.admitted, most: MOST_ADMITTED_PER_INVITE, lifetimeMs: ADMITTED_KEY_LIFETIME_MS };
      }
    }
    const over = this.keysOver.get(invite);
    if (over && over.kind === "invite") {
      return { socket: over.socket, admitted: over.admitted, most: MOST_ADMITTED_PER_KEY_OVER, lifetimeMs: ADMITTED_KEY_OVER_LIFETIME_MS };
    }
    return null;
  }

  private unpinAdmitted(admitted: Map<string, AdmittedKey>, key: string) {
    const entry = admitted.get(key);
    if (!entry) return;
    admitted.delete(key);
    clearTimeout(entry.expires);
    this.sidecar.unpin(key);
  }

  private unpinAllAdmitted(admitted: Map<string, AdmittedKey>) {
    admitted.forEach(({ key, expires }) => {
      clearTimeout(expires);
      this.sidecar.unpin(key);
    });
    admitted.clear();
  }

  private isJoiningKey(key: string) {
    for (const joinKey of this.joinKeys.values()) {
      if (joinKey.pinned.key === key || joinKey.admitted.has(key)) return true;
    }
    for (const over of this.keysOver.values()) {
      if (over.admitted.has(key)) return true;
    }
    return false;
  }

  private isKeyInUse(key: string) {
    return this.isJoiningKey(key) || this.keysOver.has(key) || this.store.isKeyOver(key) || this.store.deviceTunnels().some((tunnel) => tunnel.key === key);
  }

  private isAddressInUse(address: string) {
    const target = canonicalTunnelAddress(address);
    if (target === canonicalTunnelAddress(hostAddressIn(this.identity.prefix))) return true;
    if (this.store.deviceTunnels().some((tunnel) => canonicalTunnelAddress(tunnel.address) === target)) return true;
    for (const joinKey of this.joinKeys.values()) {
      if (canonicalTunnelAddress(joinKey.pinned.address) === target) return true;
      for (const admitted of joinKey.admitted.values()) {
        if (canonicalTunnelAddress(admitted.address) === target) return true;
      }
    }
    for (const over of this.keysOver.values()) {
      if (canonicalTunnelAddress(over.address) === target) return true;
      for (const admitted of over.admitted.values()) {
        if (canonicalTunnelAddress(admitted.address) === target) return true;
      }
    }
    return false;
  }

  /**
   * Pinned again to the socket that tells it it is over, in place of where it led, which closes what it had open.
   * Unpinned first: a sidecar that doesn't know a pin to a socket alone ignores that pin, and must not keep the old one.
   */
  private keyOver(over: PublicTunnelKey, kind: KeyOverKind) {
    this.rememberKeyOver(over, kind);
    this.sidecar.unpin(over.key);
    this.pinKeyOver(over, kind);
  }

  private pinKeyOver(over: PublicTunnelKey, kind: KeyOverKind) {
    const socket = this.keyOverSocket(over, kind);
    this.sidecar.pin({ ...over, socket, socket_only: true, ...(kind === "invite" && { admits: true }) });
  }

  /** In the store, so it is over after a restart too; the oldest of its kind past MOST_KEYS_OVER_OF_A_KIND go at once. */
  private rememberKeyOver(over: PublicTunnelKey, kind: KeyOverKind) {
    this.store.addKeyOver({ ...over, kind, until: this.now() + KEY_OVER_FOR_MS[kind] }, MOST_KEYS_OVER_OF_A_KIND).forEach((key) => this.letKeyOverGo(key));
  }

  private letKeysOverGo() {
    this.store.takeKeysOverEndedBy(this.now()).forEach((key) => this.letKeyOverGo(key));
  }

  /** Reaches nothing from now on, and its socket closes. */
  private letKeyOverGo(key: string) {
    this.sidecar.unpin(key);
    const entry = this.keysOver.get(key);
    if (!entry) return;
    this.unpinAllAdmitted(entry.admitted);
    entry.listener.stop();
    this.keysOver.delete(key);
  }

  /** Where the key that is over reaches, listened on before it is pinned there, as the sidecar may connect at once. */
  private keyOverSocket({ key, address }: PublicTunnelKey, kind: KeyOverKind) {
    const existing = this.keysOver.get(key);
    if (existing) return existing.socket;
    const socket = this.socketFor("over", key);
    rmSync(socket, { force: true });
    const server = Bun.serve({ unix: socket, fetch: () => this.answerToKeyOver(key, kind) });
    this.keysOver.set(key, {
      kind,
      address,
      socket,
      listener: {
        stop: () => {
          void server.stop(true);
          rmSync(socket, { force: true });
        },
      },
      admitted: new Map(),
    });
    return socket;
  }

  private answerToKeyOver(key: string, kind: KeyOverKind) {
    return (this.answersToKeysOver.allows(key) ? ANSWER_TO_KEY_OVER : ANSWER_TO_KEY_OVER_TOO_OFTEN)[kind]();
  }

  private letIn(deviceId: string, key: string, address: string) {
    const socket = this.socketFor("device", deviceId);
    if (!this.listeners.has(deviceId) && this.serve) this.listeners.set(deviceId, this.listen(socket, { deviceId }));
    this.sidecar.pin({ key, address, socket });
  }

  /** A socket left by a host that did not stop cleanly would keep the new listener from starting. */
  private listen(socket: string, end: TunnelEnd) {
    rmSync(socket, { force: true });
    return this.serve!(socket, end);
  }

  /** Every socket's name is as long, a device's, an invite's and those of keys that are over alike, and none can be another's. */
  private socketFor(kind: "device" | "invite" | "over" | "browsers", id: string) {
    const name = kind === "device" ? id : `${kind} ${id}`;
    return join(this.socketFolder, `${createHash("sha256").update(name).digest("hex").slice(0, 12)}.sock`);
  }
}
