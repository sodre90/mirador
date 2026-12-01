import type { AskableRefusal, NetworkQuestion } from "../../shared/sandbox-network.ts";
import { ownerKey, type SandboxOwner, type SandboxSetting } from "../../shared/sandbox.ts";
import type { ConnectionAsked, HeldEnd } from "./network-proxy.ts";

/** How long a connection the owner could let through waits for their answer before it is refused. */
export const HELD_FOR_OWNER_MS = 30_000;

/** Whose request a held connection is: the conversation's that asked, or the agent's brought into the room whose VM it came from. */
export type Asker = Pick<NetworkQuestion, "conversationId" | "broughtAgent">;

/** Who works in a sandbox: the conversations of it, and the agents people brought into its room. */
export interface SandboxMembers {
  /** Whether the conversation is one of the sandbox's, whose commands the name in its proxy address may be. */
  belongs(owner: SandboxOwner, conversationId: string): boolean;
  /** Whether the agent is still brought into the sandbox's room, as its VM outlives its taking out for a moment. */
  broughtInto(owner: SandboxOwner, agentId: string): boolean;
}

/**
 * Whose request a connection is, where it can be told: an agent brought into the room has a VM of its own, which counts
 * while it is still in the room, and a conversation names itself in its proxy address, which counts only where it is
 * one of the sandbox's.
 */
export function askerOf(owner: SandboxOwner, broughtAgent: string | null, named: string | null, members: SandboxMembers): Asker | null {
  if (broughtAgent !== null) return members.broughtInto(owner, broughtAgent) ? { conversationId: null, broughtAgent } : null;
  return named !== null && members.belongs(owner, named) ? { conversationId: named, broughtAgent: null } : null;
}

/**
 * Holds a proxy's connection for its owner's answer where its asker is known; asks who it is where a shared VM's
 * connection named no conversation, so a JVM that waits for a 407 retries with its conversation's id.
 */
export function heldForSandbox(
  questions: Pick<NetworkQuestions, "held">,
  owner: SandboxOwner,
  broughtAgent: string | null,
  asked: ConnectionAsked,
  refusal: AskableRefusal,
  place: string,
  members: SandboxMembers,
): Promise<HeldEnd> {
  if (broughtAgent === null && asked.asker === null) return Promise.resolve(refusal === "closed" ? "ask-who" : "not-asked");
  const asker = askerOf(owner, broughtAgent, asked.asker, members);
  return asker ? questions.held(owner, asker, asked, refusal, place) : Promise.resolve("not-asked");
}

interface Asking {
  question: NetworkQuestion;
  /** The connections waiting on it, each told how its wait ended. */
  waiting: Set<(end: HeldEnd) => void>;
  timer: ReturnType<typeof setTimeout>;
}

export interface NetworkQuestionsHost {
  /** Lists the place for the owner's sandbox, as Allow in its list of connections does; false where its list is full. */
  allow(owner: SandboxOwner, place: string): boolean;
  /** The questions changed: all those open now, and the conversations whose waiting changed with them. */
  changed(questions: NetworkQuestion[], conversationIds: string[]): void;
  /** A question was asked, for the owner to hear of where they aren't looking. */
  asked(question: NetworkQuestion): void;
}

const whoseKey = ({ conversationId, broughtAgent }: Asker) => (conversationId === null ? `brought ${broughtAgent}` : `conversation ${conversationId}`);
const questionKey = (owner: SandboxOwner, asker: Asker, place: string) => `${ownerKey(owner)} ${whoseKey(asker)} ${place}`;
const isOf = (question: NetworkQuestion, { kind, id }: SandboxOwner) => question.owner.kind === kind && question.owner.id === id;

/** Whether what the sandbox reaches now lets the question's place through, or may: listed, or a network wide enough. */
const reachLetsThrough = ({ network, alsoReaches }: SandboxSetting, { place, refusal }: NetworkQuestion) =>
  alsoReaches.includes(place) || (refusal === "closed" ? network !== "closed" : network === "everything");

/**
 * The owner's questions about places their sandboxes' connections were refused that listing would let through: one for
 * each place a conversation, or a brought agent, asked for, which all its connections there wait on for a while.
 * Allow lists the place for the sandbox; Refuse refuses it there for that asker without asking again until the host restarts.
 */
export class NetworkQuestions {
  private readonly asking = new Map<string, Asking>();
  private readonly refused = new Set<string>();

  constructor(
    private readonly host: NetworkQuestionsHost,
    private readonly now = Date.now,
    private readonly heldForMs = HELD_FOR_OWNER_MS,
  ) {}

  /**
   * Holds the connection on the place's question, asked now where it isn't yet, until the owner answers it or its while
   * is over; at once where the owner refused the place for the asker, or its question waits on past its while.
   */
  held(owner: SandboxOwner, asker: Asker, asked: ConnectionAsked, refusal: AskableRefusal, place: string): Promise<HeldEnd> {
    const key = questionKey(owner, asker, place);
    if (this.refused.has(key)) return Promise.resolve("refused-by-owner");
    const asking = this.asking.get(key) ?? this.ask(key, owner, asker, asked, refusal, place);
    if (asking.question.heldUntil <= this.now()) return Promise.resolve("unanswered");
    return new Promise((ended) => asking.waiting.add(ended));
  }

  /** Allow lists the place for the sandbox, where its list has room; Refuse refuses it for the asker from then on. */
  answer(questionId: string, allow: boolean) {
    const [key, asking] = [...this.asking].find(([, { question }]) => question.id === questionId) ?? [];
    if (key === undefined || asking === undefined) return;
    const { owner, place } = asking.question;
    if (allow && !this.host.allow(owner, place)) return;
    if (!allow) this.refused.add(key);
    this.settle(key, allow ? "reach-changed" : "refused-by-owner");
  }

  /** What the owner's sandbox reaches changed, or it was turned off or is gone: the questions it now lets through, or all, go. */
  reachChanged(owner: SandboxOwner, setting: SandboxSetting | undefined) {
    [...this.asking].filter(([, { question }]) => isOf(question, owner) && (!setting?.on || reachLetsThrough(setting, question))).forEach(([key]) => this.settle(key, "reach-changed"));
  }

  /**
   * The conversations work in their sandbox no longer, moved out of it or deleted: their questions go, and the
   * connections waiting on them are looked at again, as no longer the sandbox's to ask for.
   */
  conversationsLeft(conversationIds: string[]) {
    const leaving = new Set(conversationIds);
    [...this.asking].filter(([, { question }]) => question.conversationId !== null && leaving.has(question.conversationId)).forEach(([key]) => this.settle(key, "reach-changed"));
  }

  /**
   * The agent someone brought into the owner's room was taken out of it: its questions go, and the connections waiting
   * on them are looked at again, as no longer the room's to ask for.
   */
  broughtAgentLeft(owner: SandboxOwner, agentId: string) {
    [...this.asking].filter(([, { question }]) => isOf(question, owner) && question.broughtAgent === agentId).forEach(([key]) => this.settle(key, "reach-changed"));
  }

  all(): NetworkQuestion[] {
    return [...this.asking.values()].map(({ question }) => question);
  }

  /** The conversations that wait for the owner to answer a question of theirs. */
  conversationsAsking(): ReadonlySet<string> {
    return new Set(this.all().flatMap(({ conversationId }) => (conversationId === null ? [] : [conversationId])));
  }

  private ask(key: string, owner: SandboxOwner, asker: Asker, { host, port, method }: ConnectionAsked, refusal: AskableRefusal, place: string): Asking {
    const askedAt = this.now();
    const question: NetworkQuestion = { id: crypto.randomUUID(), owner, ...asker, place, host, port, method, refusal, askedAt, heldUntil: askedAt + this.heldForMs };
    const asking: Asking = { question, waiting: new Set(), timer: setTimeout(() => this.waitedOut(asking), this.heldForMs) };
    this.asking.set(key, asking);
    this.tellChanged(question);
    this.host.asked(question);
    return asking;
  }

  /** Its while is over: the connections waiting on it are refused, and the question waits on. */
  private waitedOut({ waiting }: Asking) {
    waiting.forEach((ended) => ended("unanswered"));
    waiting.clear();
  }

  private settle(key: string, end: HeldEnd) {
    const asking = this.asking.get(key);
    if (!asking) return;
    this.asking.delete(key);
    clearTimeout(asking.timer);
    asking.waiting.forEach((ended) => ended(end));
    this.tellChanged(asking.question);
  }

  private tellChanged({ conversationId }: NetworkQuestion) {
    this.host.changed(this.all(), conversationId === null ? [] : [conversationId]);
  }
}
