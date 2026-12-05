import {
  browserPairingNumber,
  isLinkProof,
  isNonce,
  isReaderKey,
  isReaderSignature,
  isShareKey,
  keptCommitment,
  linkSecretProof,
  newChallenge,
  PAIRING_WAITS_MS,
  readerName,
  readerSigned,
  readerStatement,
  type HostSaysToReader,
  type ReaderRefusal,
  type ReaderSays,
} from "../shared/browser-readers.ts";
import { newNonce, typedNumber } from "../shared/join-requests.ts";
import type { BrowserReaderWaiting } from "../shared/model.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { SenderAndOverallLimit, senderOf } from "./join-requests.ts";
import { sameSecret } from "./sign-in.ts";

/** One browser's share socket while it is not reading yet. */
export interface ReaderConnection {
  send(message: HostSaysToReader): void;
  close(): void;
  /** What ties its signature to this connection: the page's origin, or both ends of its DTLS. */
  binding: string;
  fromAddress: string;
  /** The one share it may read: the one a browser offered to connect to peer to peer. */
  shareKey?: string;
}

/** What the host knows of a browser's share socket before it opens. */
export type PendingReader = Pick<ReaderConnection, "binding" | "fromAddress" | "shareKey">;

/** The browser reads the share as this person, on this device of theirs (null device for an ephemeral secret-link reader). */
export interface ReaderAdmitted {
  roomId: string;
  personId: string;
  deviceId: string | null;
}

export interface BrowserReadersOfShares {
  /**
   * The live share a share key names, which new browsers pair with (or open directly when `linkSecret` is set), or the
   * room a share became, which only the browsers already let in read on.
   */
  shareWithKey(shareKey: string): { roomId: string; name: string; pairs: boolean; linkSecret?: string | null } | undefined;
  readerWithKey(roomId: string, readerKey: string): ReaderAdmitted | undefined;
  /** What a browser that gave `name` would go by among the share's people: a name nobody else there goes by. */
  goesBy(roomId: string, name: string): string;
  /** Makes the browser a reader of the share, as a person of its own, by the name it gave. */
  admit(roomId: string, readerKey: string, name: string): ReaderAdmitted;
  /** Ephemeral identity for a browser that proved it holds the share's secret link. */
  admitByLink?(roomId: string): ReaderAdmitted;
  /** The connection reads from now on. */
  reading(connection: ReaderConnection, admitted: ReaderAdmitted): void;
  waitingChanged(): void;
  now(): number;
}

/** A share's readers can't be locked out by one sender filling its waiting places, which a newer request of theirs takes over. */
const MOST_WAITING_PER_SHARE = 5;
const MOST_PAIRINGS_PER_SENDER_A_MINUTE = 10;
const MOST_PAIRINGS_A_MINUTE = 120;
/** What a browser that gave no name goes by. */
export const UNNAMED_READER = "Browser";

type Stage =
  | { at: "named" }
  | { at: "challenged"; shareKey: string; roomId: string; pairs: boolean; readerKey: string; challenge: string }
  | { at: "asked-to-pair"; shareKey: string; roomId: string; readerKey: string }
  | { at: "committed"; shareKey: string; roomId: string; readerKey: string; name: string; commitment: string; hostNonce: string }
  | { at: "waiting"; request: Waiting };

interface Waiting {
  id: string;
  roomId: string;
  shareKey: string;
  readerKey: string;
  name: string;
  number: string;
  sender: string | null;
  fromAddress: string;
  expiresAt: number;
  connection: ReaderConnection;
}

/**
 * Browsers that read the owner's shares: each proves on every connection it holds its key, by signing the host's
 * challenge with what ties it to that connection; one new to the share pairs by the number it shows, which the owner
 * types, and reads from then on.
 */
export class BrowserReaders {
  private readonly stages = new Map<ReaderConnection, Stage>();
  private readonly pairing: SenderAndOverallLimit;

  constructor(private readonly shares: BrowserReadersOfShares) {
    this.pairing = new SenderAndOverallLimit(() => shares.now(), MOST_PAIRINGS_PER_SENDER_A_MINUTE, MOST_PAIRINGS_A_MINUTE);
  }

  opened(connection: ReaderConnection) {
    this.stages.set(connection, { at: "named" });
  }

  closed(connection: ReaderConnection) {
    const stage = this.stages.get(connection);
    this.stages.delete(connection);
    if (stage?.at === "waiting") this.shares.waitingChanged();
  }

  async said(connection: ReaderConnection, raw: string) {
    const stage = this.stages.get(connection);
    const said = parsed(raw);
    if (!stage || !said) return this.refuse(connection, "unreadable");
    const next = await this.next(connection, stage, said);
    if (next === null || this.stages.get(connection) !== stage) return;
    if (typeof next === "string") return this.refuse(connection, next);
    this.stages.set(connection, next);
  }

  /** Where the connection goes from `stage` on what it said; null once it reads, or when it closed or ended meanwhile. */
  private async next(connection: ReaderConnection, stage: Stage, said: ReaderSays): Promise<Stage | ReaderRefusal | null> {
    const stillAt = () => this.stages.get(connection) === stage;
    if (stage.at === "named" && "reader" in said) {
      const { share: shareKey, key: readerKey } = said.reader;
      if (!isShareKey(shareKey) || !isReaderKey(readerKey)) return "unreadable";
      if (connection.shareKey !== undefined && connection.shareKey !== shareKey) return "no-share";
      const share = this.shares.shareWithKey(shareKey);
      if (!share) return "no-share";
      const challenge = newChallenge();
      connection.send({ challenge });
      return { at: "challenged", shareKey, roomId: share.roomId, pairs: share.pairs, readerKey, challenge };
    }
    if (stage.at === "challenged" && "signature" in said) {
      const { shareKey, roomId, pairs, readerKey, challenge } = stage;
      const signed = isReaderSignature(said.signature) && (await readerSigned(readerKey, readerStatement(shareKey, connection.binding, challenge), said.signature));
      if (!stillAt()) return null;
      if (!signed) return "unreadable";
      const reader = this.shares.readerWithKey(roomId, readerKey);
      if (reader) return this.read(connection, reader);
      if (!pairs) return "no-share";
      const linkSecret = this.currentLinkSecret(shareKey);
      if (linkSecret && this.shares.admitByLink && isLinkProof(said.linkProof)) {
        const expected = await linkSecretProof(shareKey, connection.binding, challenge, linkSecret);
        if (!stillAt()) return null;
        if (sameSecret(said.linkProof, expected) && this.currentLinkSecret(shareKey) === linkSecret) return this.read(connection, this.shares.admitByLink(roomId));
      }
      connection.send({ pair: true });
      return { at: "asked-to-pair", shareKey, roomId, readerKey };
    }
    if (stage.at === "asked-to-pair" && "pair" in said) {
      if (!isNonce(said.pair.commitment)) return "unreadable";
      const sender = senderOf(connection.fromAddress);
      if (!this.pairing.allows(sender ?? connection.fromAddress)) return "busy";
      this.makeRoomToWait(stage.roomId, sender);
      const hostNonce = newNonce();
      connection.send({ hostNonce });
      return { ...stage, at: "committed", name: readerName(said.pair.name) ?? UNNAMED_READER, commitment: said.pair.commitment, hostNonce };
    }
    if (stage.at === "committed" && "nonce" in said) {
      const kept = await keptCommitment(stage.commitment, said.nonce);
      const number = kept ? await browserPairingNumber(stage.shareKey, stage.readerKey, said.nonce, stage.hostNonce) : "";
      if (!stillAt()) return null;
      if (!kept) return "unreadable";
      if (this.waitingFor(stage.roomId).length >= MOST_WAITING_PER_SHARE) return "busy";
      const { roomId, shareKey, readerKey, name } = stage;
      const request: Waiting = { id: crypto.randomUUID(), roomId, shareKey, readerKey, name, number, sender: senderOf(connection.fromAddress), fromAddress: connection.fromAddress, expiresAt: this.shares.now() + PAIRING_WAITS_MS, connection };
      this.stages.set(connection, { at: "waiting", request });
      connection.send({ waiting: true });
      this.shares.waitingChanged();
      return null;
    }
    return "unreadable";
  }

  /**
   * The open link as it is now, which a browser is let in by only while it stays so: turning the link off or rotating
   * it cuts off those reading by it, and none still proving it may come in after.
   */
  private currentLinkSecret(shareKey: string) {
    return this.shares.shareWithKey(shareKey)?.linkSecret ?? null;
  }

  /** A sender's new request takes the place of one it still waits on; past that, the share takes no more. */
  private makeRoomToWait(roomId: string, sender: string | null) {
    const theirs = sender === null ? [] : this.waitingFor(roomId).filter((request) => request.sender === sender);
    theirs.forEach(({ connection }) => this.refuse(connection, "denied"));
  }

  private waitingFor(roomId: string) {
    return this.allWaiting().filter((request) => request.roomId === roomId);
  }

  private allWaiting() {
    return [...this.stages.values()].flatMap((stage) => (stage.at === "waiting" ? [stage.request] : []));
  }

  /** Browsers waiting for the owner to type their number, as the owner's pages list them: by the names they would go by. */
  waiting(): BrowserReaderWaiting[] {
    return this.allWaiting().map(({ id, roomId, name, fromAddress, expiresAt }) => ({ id, roomId, name: this.shares.goesBy(roomId, name), fromAddress, expiresAt }));
  }

  /** Lets the browser in when the number typed is the one it shows, and otherwise turns it away; whether it let it in. */
  letIn(id: string, typed: string) {
    const request = this.waitingRequest(id);
    if (typedNumber(typed) !== request.number) {
      this.refuse(request.connection, "denied");
      return false;
    }
    this.read(request.connection, this.shares.admit(request.roomId, request.readerKey, request.name));
    this.shares.waitingChanged();
    return true;
  }

  deny(id: string) {
    this.refuse(this.waitingRequest(id).connection, "denied");
  }

  /** Those who waited too long are told so. */
  expire() {
    const now = this.shares.now();
    this.allWaiting()
      .filter(({ expiresAt }) => expiresAt <= now)
      .forEach(({ connection }) => this.refuse(connection, "expired"));
  }

  /** The share stopped, or became a room no new browser comes into: nobody waits to read it any more. */
  shareEnded(roomId: string) {
    [...this.stages].filter(([, stage]) => "roomId" in stage && stage.roomId === roomId).forEach(([connection]) => this.refuse(connection, "no-share"));
    this.waitingFor(roomId).forEach(({ connection }) => this.refuse(connection, "no-share"));
  }

  private waitingRequest(id: string) {
    const request = this.allWaiting().find((waiting) => waiting.id === id);
    if (!request) throw new HostProblemError({ code: "join-request-no-longer-waiting" });
    return request;
  }

  private read(connection: ReaderConnection, admitted: ReaderAdmitted) {
    this.stages.delete(connection);
    connection.send({ reading: true });
    this.shares.reading(connection, admitted);
    return null;
  }

  private refuse(connection: ReaderConnection, refusal: ReaderRefusal) {
    const stage = this.stages.get(connection);
    this.stages.delete(connection);
    connection.send({ refused: refusal });
    connection.close();
    if (stage?.at === "waiting") this.shares.waitingChanged();
  }
}

function parsed(raw: string): ReaderSays | null {
  try {
    const said: unknown = JSON.parse(raw);
    return isObject(said) && hasExpectedShape(said) ? (said as ReaderSays) : null;
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function hasExpectedShape(said: Record<string, unknown>) {
  const keys = Object.keys(said);
  if (keys.length === 1 && "reader" in said) return isObject(said.reader) && typeof said.reader.share === "string" && typeof said.reader.key === "string";
  if ("signature" in said && (keys.length === 1 || (keys.length === 2 && "linkProof" in said)))
    return typeof said.signature === "string" && (said.linkProof === undefined || typeof said.linkProof === "string");
  if (keys.length === 1 && "pair" in said) return isObject(said.pair) && typeof said.pair.commitment === "string";
  if (keys.length === 1 && "nonce" in said) return typeof said.nonce === "string";
  return false;
}
