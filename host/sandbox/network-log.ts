import { turnsReached, type SandboxConnection, type TurnNetwork } from "../../shared/sandbox-network.ts";
import { ownerKey, type SandboxOwner } from "../../shared/sandbox.ts";
import type { EndedConnection, StartedConnection, Store } from "../store.ts";
import type { ConnectionAsked, ConnectionLog } from "./network-proxy.ts";
import { askerOf } from "./network-questions.ts";

/** How long what the proxies tell waits to be written with all told meanwhile: connections can come many a second. */
const WRITTEN_AFTER_MS = 1_000;

/** As many of a sandbox's latest connections as its owner is shown. */
export const MOST_CONNECTIONS_SHOWN = 500;

type ConnectionsKept = Pick<Store, "writeSandboxConnections" | "listSandboxConnections" | "sandboxConnectionsSince" | "lastSandboxConnectionId">;

/** What the sandboxes' web proxies tell of their connections, kept in the store a moment later, many at once. */
export class SandboxNetworkLog {
  private nextId: number;
  private readonly unwritten = new Map<number, StartedConnection>();
  private readonly endedSinceWritten = new Map<number, EndedConnection>();
  private writing: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly touched = new Map<string, { owner: SandboxOwner; conversationIds: Set<string> }>();

  constructor(
    private readonly store: ConnectionsKept,
    /** Whether the conversation is one of the sandbox's, whose commands the name in its proxy address may be. */
    private readonly belongs: (owner: SandboxOwner, conversationId: string) => boolean,
    /** Told, once what the proxies told is written, of each sandbox it was of and the conversations whose it was. */
    private readonly written: (owner: SandboxOwner, conversationIds: string[]) => void,
    private readonly now = Date.now,
    private readonly writtenAfterMs = WRITTEN_AFTER_MS,
  ) {
    this.nextId = store.lastSandboxConnectionId() + 1;
  }

  /** What the proxy of a VM of the owner's sandbox tells: the VM of its own agents, or of an agent brought into its room. */
  watchOf(owner: SandboxOwner, broughtAgent: string | null): ConnectionLog {
    const started = ({ asker, method, host, port, path }: ConnectionAsked) => ({
      id: this.nextId++,
      owner,
      conversationId: askerOf(owner, broughtAgent, asker, this.belongs)?.conversationId ?? null,
      broughtAgent,
      startedAt: this.now(),
      method,
      host,
      port,
      path,
    });
    return {
      refused: (asked, refusal, placeToList) => {
        const connection = started(asked);
        this.told({ ...connection, endedAt: connection.startedAt, address: null, refused: refusal, placeToList, sent: 0, received: 0 });
      },
      letThrough: (asked, address) => {
        const connection: StartedConnection = { ...started(asked), endedAt: null, address, refused: null, placeToList: null, sent: 0, received: 0 };
        this.told(connection);
        return ({ sent, received }) => this.ended({ id: connection.id, endedAt: this.now(), sent, received }, connection.owner, connection.conversationId);
      },
    };
  }

  /** The sandbox's latest connections, newest first, or those of one of its conversations, with all told so far. */
  connectionsOf(owner: SandboxOwner, conversationId: string | null): SandboxConnection[] {
    this.write();
    return this.store.listSandboxConnections(owner, conversationId, MOST_CONNECTIONS_SHOWN);
  }

  /** What each of a conversation's turns reached, by when each started, with all told so far. */
  turnsOf(owner: SandboxOwner, conversationId: string, turnStarts: number[]): TurnNetwork[] {
    this.write();
    if (turnStarts.length === 0) return [];
    return turnsReached(this.store.sandboxConnectionsSince(owner, conversationId, Math.min(...turnStarts)), turnStarts);
  }

  /** Writes all told so far. */
  write() {
    if (this.writing) clearTimeout(this.writing);
    this.writing = null;
    if (this.unwritten.size === 0 && this.endedSinceWritten.size === 0) return;
    this.store.writeSandboxConnections([...this.unwritten.values()], [...this.endedSinceWritten.values()]);
    this.unwritten.clear();
    this.endedSinceWritten.clear();
    const touched = [...this.touched.values()];
    this.touched.clear();
    touched.forEach(({ owner, conversationIds }) => this.written(owner, [...conversationIds]));
  }

  /** Writes all told so far, and nothing told after, as the store closes. */
  stop() {
    this.write();
    this.stopped = true;
  }

  private told(connection: StartedConnection) {
    if (this.stopped) return;
    this.touch(connection.owner, connection.conversationId);
    this.unwritten.set(connection.id, connection);
    this.writeSoon();
  }

  private ended(ending: EndedConnection, owner: SandboxOwner, conversationId: string | null) {
    if (this.stopped) return;
    this.touch(owner, conversationId);
    const unwritten = this.unwritten.get(ending.id);
    if (unwritten) this.unwritten.set(ending.id, { ...unwritten, ...ending });
    else this.endedSinceWritten.set(ending.id, ending);
    this.writeSoon();
  }

  private touch(owner: SandboxOwner, conversationId: string | null) {
    const key = ownerKey(owner);
    const touched = this.touched.get(key) ?? { owner, conversationIds: new Set<string>() };
    if (conversationId !== null) touched.conversationIds.add(conversationId);
    this.touched.set(key, touched);
  }

  private writeSoon() {
    this.writing ??= setTimeout(() => this.write(), this.writtenAfterMs);
  }
}
