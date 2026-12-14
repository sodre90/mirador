import type { Subprocess } from "bun";

/** A device the sidecar lets in, and the Unix socket its tunnel connections go to. */
export interface SidecarPin {
  key: string;
  address: string;
  socket: string;
  /** The key reaches its socket and none of what every other key shares, such as the canvas server. */
  socket_only?: true;
  /** Introductions sealed with this key may name another key, which the sidecar reports on stdout for the host to pin. */
  admits?: true;
}

/** A joiner's own key admitted through an invite's key, reported by the sidecar on stdout. */
export interface AdmittedJoiner {
  invite: string;
  key: string;
}

/** A browser's offer for the sidecar to answer, whose data channel it bridges to the host's share `socket` once open. */
export interface BrowserOffer {
  id: string;
  sdp: string;
  socket: string;
}

/** Where the internet sees one of the sidecar's sockets, with the broker's proof of it from its STUN answer. */
export interface ProvenAddress {
  address: string;
  proof: string;
}

/**
 * What the sidecar says of a browser's offer: its answer, with its own DTLS fingerprint and the one the browser's offer
 * named, both as uppercase hex; that it couldn't answer; or that the connection is over, or never came up. Or, apart
 * from any offer, where the internet sees it, proven.
 */
export type SidecarOnBrowser =
  | { answered: { id: string; sdp: string; fingerprint: string; remoteFingerprint: string } }
  | { failed: { id: string; why: string } }
  | { closed: { id: string } }
  | { proven: ProvenAddress[] };

/** A sidecar has a socket or two of each family; the broker checks no more than eight. */
const MOST_PROVEN_ADDRESSES = 8;
const PROOF = /^[A-Za-z0-9_-]{1,64}$/;

const SHA_256_FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const stringsIn = <Name extends string>(value: unknown, ...names: Name[]): value is Record<Name, string> => isRecord(value) && names.every((name) => typeof value[name] === "string");

function onBrowser(told: Record<string, unknown>): SidecarOnBrowser | null {
  const { browser_answer: answer, browser_failed: failed, browser_closed: closed } = told;
  if (stringsIn(answer, "id", "sdp", "fingerprint", "remote_fingerprint")) {
    const { id, sdp, fingerprint, remote_fingerprint: remoteFingerprint } = answer;
    return SHA_256_FINGERPRINT.test(fingerprint) && SHA_256_FINGERPRINT.test(remoteFingerprint) ? { answered: { id, sdp, fingerprint, remoteFingerprint } } : null;
  }
  if (stringsIn(failed, "id", "why")) return { failed: { id: failed.id, why: failed.why } };
  if (stringsIn(closed, "id")) return { closed: { id: closed.id } };
  const proven = isRecord(told.browser_addresses) ? told.browser_addresses.addresses : null;
  if (Array.isArray(proven) && proven.length <= MOST_PROVEN_ADDRESSES && proven.every((told) => stringsIn(told, "address", "proof") && told.address.length <= 64 && PROOF.test(told.proof))) {
    return { proven: proven.map(({ address, proof }: ProvenAddress) => ({ address, proof })) };
  }
  return null;
}

function parsedLine(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isAdmittedJoiner(value: unknown): value is AdmittedJoiner {
  return typeof value === "object" && value !== null && typeof (value as AdmittedJoiner).invite === "string" && typeof (value as AdmittedJoiner).key === "string";
}

const FIRST_RESTART_AFTER_MS = 1000;
const LAST_RESTART_AFTER_MS = 30_000;
/** A sidecar that ran this long had settled, so its next crash restarts it quickly again. */
const SETTLED_AFTER_MS = 60_000;
/** How mirador-p2p's error names a port something else took: Rust's io::ErrorKind, the same on every system. */
const PORT_TAKEN = "AddrInUse";

/**
 * Runs `mirador-p2p sidecar` and tells it which devices to let in, one JSON line each on its stdin. It stops when its
 * stdin closes, so it never outlives the host. When it exits on its own, it starts again, slower each time, and is
 * told every pin again.
 */
export class Sidecar {
  private process: Subprocess<"pipe", "pipe", "pipe"> | null = null;
  private readonly pins = new Map<string, SidecarPin>();
  private restartAfter = FIRST_RESTART_AFTER_MS;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(
    /** Asked again at each start, so a start after `portTaken` runs on another port. */
    private readonly command: () => string[],
    private readonly log: (line: string) => void = (line) => console.log(`p2p: ${line}`),
    /** Called each time the sidecar says the broker started or stopped answering, and with false when it exits. */
    private readonly brokerContact: (reached: boolean) => void = () => {},
    /** Called when an introduction sealed with an admitting invite key names a joiner's own key. */
    private readonly admitted: (joiner: AdmittedJoiner) => void = () => {},
    /** Called when the sidecar exited as something else had its port, before it starts again. */
    private readonly portTaken: () => void = () => {},
    /** Called with what the sidecar says of each browser's offer and connection. */
    private readonly browsers: (said: SidecarOnBrowser) => void = () => {},
  ) {}

  start() {
    const startedAt = Date.now();
    let process: Subprocess<"pipe", "pipe", "pipe">;
    try {
      process = Bun.spawn(this.command(), { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...Bun.env, RUST_LOG: Bun.env.RUST_LOG ?? "info" } });
    } catch (error) {
      this.log(`the sidecar did not start: ${error instanceof Error ? error.message : String(error)}`);
      return this.startAgainLater();
    }
    this.process = process;
    let foundPortTaken = false;
    const errorsRead = this.linesOf(process.stderr, (line) => {
      foundPortTaken ||= line.includes(PORT_TAKEN);
      this.log(line);
    }).catch(() => {});
    void this.linesOf(process.stdout, (line) => this.heard(line));
    this.pins.forEach((pin) => this.send({ pin }));
    void Promise.all([process.exited, errorsRead]).then(([code]) => {
      if (this.process !== process) return;
      this.process = null;
      this.brokerContact(false);
      if (this.stopped) return;
      if (Date.now() - startedAt > SETTLED_AFTER_MS) this.restartAfter = FIRST_RESTART_AFTER_MS;
      this.log(`the sidecar exited with ${code}`);
      if (foundPortTaken) this.portTaken();
      this.startAgainLater();
    });
  }

  private startAgainLater() {
    this.log(`starting the sidecar again in ${this.restartAfter / 1000} s`);
    this.restartTimer = setTimeout(() => this.start(), this.restartAfter);
    this.restartAfter = Math.min(this.restartAfter * 2, LAST_RESTART_AFTER_MS);
  }

  pin(pin: SidecarPin) {
    this.pins.set(pin.key, pin);
    this.send({ pin });
  }

  unpin(key: string) {
    if (this.pins.delete(key)) this.send({ unpin: { key } });
  }

  /** Not told again after a restart, which ends the browser's connection: the host forgets it when it hears nothing. */
  browserOffer(offer: BrowserOffer) {
    this.send({ browser_offer: offer });
  }

  browserClose(id: string) {
    this.send({ browser_close: { id } });
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (!this.process) return;
    const { stdin } = this.process;
    this.process = null;
    void Promise.resolve()
      .then(() => stdin.end())
      .catch(() => {});
  }

  /** A sidecar that just died has a closed stdin until its exit is noticed; what it misses is sent again when it restarts. */
  private send(command: { pin: SidecarPin } | { unpin: { key: string } } | { browser_offer: BrowserOffer } | { browser_close: { id: string } }) {
    const stdin = this.process?.stdin;
    if (!stdin) return;
    void Promise.resolve()
      .then(() => {
        stdin.write(`${JSON.stringify(command)}\n`);
        return stdin.flush();
      })
      .catch(() => {});
  }

  /** What the sidecar tells the host on stdout, one JSON line each; anything else there is only logged. */
  private heard(line: string) {
    const told = parsedLine(line);
    const browser = told && onBrowser(told);
    if (told?.broker === "reached" || told?.broker === "lost") this.brokerContact(told.broker === "reached");
    else if (isAdmittedJoiner(told?.admitted)) this.admitted(told.admitted);
    else if (browser) this.browsers(browser);
    else this.log(line);
  }

  private async linesOf(stream: ReadableStream<Uint8Array>, take: (line: string) => void) {
    const decoder = new TextDecoder();
    let unfinished = "";
    for await (const bytes of stream) {
      const lines = (unfinished + decoder.decode(bytes, { stream: true })).split("\n");
      unfinished = lines.pop() ?? "";
      lines.filter(Boolean).forEach(take);
    }
    if (unfinished) take(unfinished);
  }
}
