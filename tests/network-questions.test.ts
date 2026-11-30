import { describe, expect, test } from "bun:test";
import { NetworkQuestions, askerOf, heldForSandbox, type NetworkQuestionsHost, type SandboxMembers } from "../host/sandbox/network-questions.ts";
import { workspaceSandbox, roomSandbox, NO_SANDBOX, type SandboxSetting } from "../shared/sandbox.ts";
import type { ConnectionAsked } from "../host/sandbox/network-proxy.ts";

const OWNER = workspaceSandbox("w1");
const C1 = { conversationId: "c1", broughtAgent: null };
const asked = (host: string, port = 443): ConnectionAsked => ({ asker: "c1", method: "CONNECT", host, port, path: null });
const ON: SandboxSetting = { ...NO_SANDBOX, on: true, network: "closed", alsoReaches: [] };

/** A host that records what it is told, lets each place be listed unless told the list is full, and a clock the test moves. */
function questionsWith({ full = false, heldForMs = 60_000 } = {}) {
  const told = { changed: [] as string[][], asked: [] as string[], allowed: [] as string[] };
  let now = 1_000;
  const host: NetworkQuestionsHost = {
    allow: (_owner, place) => {
      if (full) return false;
      told.allowed.push(place);
      return true;
    },
    changed: (_questions, conversationIds) => void told.changed.push(conversationIds),
    asked: ({ place }) => void told.asked.push(place),
  };
  const questions = new NetworkQuestions(host, () => now, heldForMs);
  return { questions, told, setNow: (at: number) => void (now = at) };
}

/** Whether the promise settled yet, and with what. */
async function settled<T>(promise: Promise<T>): Promise<T | "waiting"> {
  return Promise.race([promise, Bun.sleep(10).then(() => "waiting" as const)]);
}

describe("the owner's questions about places a sandbox's connection was refused", () => {
  test("one is asked for a place a conversation asked for, which every connection of it there waits on", async () => {
    const { questions, told } = questionsWith();
    const first = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    const second = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    expect(questions.all()).toHaveLength(1);
    expect(questions.all()[0]).toMatchObject({
      owner: OWNER,
      conversationId: "c1",
      broughtAgent: null,
      place: "a.test",
      host: "a.test",
      port: 443,
      method: "CONNECT",
      refusal: "closed",
      askedAt: 1_000,
      heldUntil: 61_000,
    });
    expect(told.asked).toEqual(["a.test"]);
    expect([...questions.conversationsAsking()]).toEqual(["c1"]);
    expect(await settled(first)).toBe("waiting");
    expect(await settled(second)).toBe("waiting");
  });

  test("Allow lists its place, and the connections waiting on it are looked at again", async () => {
    const { questions, told } = questionsWith();
    const first = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    questions.answer(questions.all()[0]!.id, true);
    expect(await first).toBe("reach-changed");
    expect(told.allowed).toEqual(["a.test"]);
    expect(questions.all()).toEqual([]);
    expect(told.changed.at(-1)).toEqual(["c1"]);
  });

  test("Allow with the list full leaves it waiting", async () => {
    const { questions } = questionsWith({ full: true });
    const first = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    questions.answer(questions.all()[0]!.id, true);
    expect(questions.all()).toHaveLength(1);
    expect(await settled(first)).toBe("waiting");
  });

  test("Refuse refuses its connections, and the place for that conversation from then on without asking again", async () => {
    const { questions, told } = questionsWith();
    const first = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    questions.answer(questions.all()[0]!.id, false);
    expect(await first).toBe("refused-by-owner");
    expect(await questions.held(OWNER, C1, asked("a.test"), "closed", "a.test")).toBe("refused-by-owner");
    expect(questions.all()).toEqual([]);
    expect(told.asked).toEqual(["a.test"]);
    void questions.held(OWNER, { conversationId: "c2", broughtAgent: null }, asked("a.test"), "closed", "a.test");
    expect(questions.all()).toHaveLength(1);
    expect(questions.all()[0]!.conversationId).toBe("c2");
  });

  test("its connections are refused once its while is over, and later ones at once while it waits on", async () => {
    const { questions, told, setNow } = questionsWith({ heldForMs: 20 });
    const first = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    expect(await first).toBe("unanswered");
    expect(questions.all()).toHaveLength(1);
    setNow(1_020);
    expect(await questions.held(OWNER, C1, asked("a.test"), "closed", "a.test")).toBe("unanswered");
    expect(told.asked).toEqual(["a.test"]);
  });

  test("a reach that lets its place through takes it away, and its connections are looked at again", async () => {
    const { questions } = questionsWith();
    const a = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    const b = questions.held(OWNER, C1, asked("b.test"), "closed", "b.test");
    const nas = questions.held(OWNER, C1, asked("nas.lan"), "not-for-it", "192.168.1.10");
    questions.reachChanged(OWNER, { ...ON, alsoReaches: ["a.test"] });
    expect(await a).toBe("reach-changed");
    expect(await settled(b)).toBe("waiting");
    expect(await settled(nas)).toBe("waiting");
    expect(questions.all().map(({ place }) => place)).toEqual(["b.test", "192.168.1.10"]);
    questions.reachChanged(OWNER, { ...ON, network: "internet" });
    expect(await b).toBe("reach-changed");
    expect(await settled(nas)).toBe("waiting");
    expect(questions.all().map(({ place }) => place)).toEqual(["192.168.1.10"]);
    questions.reachChanged(OWNER, { ...ON, network: "everything" });
    expect(await nas).toBe("reach-changed");
    expect(questions.all()).toEqual([]);
  });

  test("a sandbox turned off, or gone, takes all of its own away, and no other's", async () => {
    const { questions } = questionsWith();
    const own = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    const room = questions.held(roomSandbox("r1"), C1, asked("b.test"), "closed", "b.test");
    questions.reachChanged(OWNER, undefined);
    expect(await own).toBe("reach-changed");
    expect(await settled(room)).toBe("waiting");
    expect(questions.all()).toHaveLength(1);
    expect(questions.all()[0]!.owner).toEqual(roomSandbox("r1"));
    questions.reachChanged(roomSandbox("r1"), { ...ON, on: false });
    expect(await room).toBe("reach-changed");
    expect(questions.all()).toEqual([]);
  });

  test("a conversation that leaves its sandbox takes its own away, and its connections are looked at again", async () => {
    const { questions, told } = questionsWith();
    const own = questions.held(OWNER, C1, asked("a.test"), "closed", "a.test");
    const other = questions.held(OWNER, { conversationId: "c2", broughtAgent: null }, asked("a.test"), "closed", "a.test");
    const brought = questions.held(roomSandbox("r1"), { conversationId: null, broughtAgent: "mias-coder" }, asked("a.test"), "closed", "a.test");
    questions.conversationsLeft(["c1"]);
    expect(await own).toBe("reach-changed");
    expect(await settled(other)).toBe("waiting");
    expect(await settled(brought)).toBe("waiting");
    expect(questions.all().map(({ conversationId }) => conversationId)).toEqual(["c2", null]);
    expect(told.changed.at(-1)).toEqual(["c1"]);
    expect([...questions.conversationsAsking()]).toEqual(["c2"]);
  });

  test("an agent brought into the room asks for itself, apart from the room's conversations", async () => {
    const { questions } = questionsWith();
    const brought = { conversationId: null, broughtAgent: "mias-coder" };
    const agent = questions.held(roomSandbox("r1"), brought, asked("a.test"), "closed", "a.test");
    const conversation = questions.held(roomSandbox("r1"), C1, asked("a.test"), "closed", "a.test");
    expect(questions.all()).toHaveLength(2);
    expect([...questions.conversationsAsking()]).toEqual(["c1"]);
    expect(await settled(agent)).toBe("waiting");
    expect(await settled(conversation)).toBe("waiting");
  });

  test("an agent taken out of the room takes its own away there, and its connections are looked at again", async () => {
    const { questions, told } = questionsWith();
    const mias = { conversationId: null, broughtAgent: "mias-coder" };
    const own = questions.held(roomSandbox("r1"), mias, asked("a.test"), "closed", "a.test");
    const anotherAgent = questions.held(roomSandbox("r1"), { conversationId: null, broughtAgent: "bens-coder" }, asked("a.test"), "closed", "a.test");
    const anotherRoom = questions.held(roomSandbox("r2"), mias, asked("a.test"), "closed", "a.test");
    const conversation = questions.held(roomSandbox("r1"), C1, asked("a.test"), "closed", "a.test");
    questions.broughtAgentLeft(roomSandbox("r1"), "mias-coder");
    expect(await own).toBe("reach-changed");
    expect(await settled(anotherAgent)).toBe("waiting");
    expect(await settled(anotherRoom)).toBe("waiting");
    expect(await settled(conversation)).toBe("waiting");
    expect(questions.all().map(({ owner, broughtAgent }) => [owner.id, broughtAgent])).toEqual([["r1", "bens-coder"], ["r2", "mias-coder"], ["r1", null]]);
    expect(told.changed.at(-1)).toEqual([]);
    expect([...questions.conversationsAsking()]).toEqual(["c1"]);
  });
});

describe("whose request a connection is", () => {
  test("is a brought agent's by its VM while it is still in the room, else the conversation its proxy address names where it is one of the sandbox's", () => {
    const members: SandboxMembers = { belongs: (_owner, conversationId) => conversationId === "c1", broughtInto: (_owner, agentId) => agentId === "mias-coder" };
    expect(askerOf(OWNER, "mias-coder", "c1", members)).toEqual({ conversationId: null, broughtAgent: "mias-coder" });
    expect(askerOf(OWNER, "taken-out", "c1", members)).toBeNull();
    expect(askerOf(OWNER, null, "c1", members)).toEqual({ conversationId: "c1", broughtAgent: null });
    expect(askerOf(OWNER, null, "c9", members)).toBeNull();
    expect(askerOf(OWNER, null, null, members)).toBeNull();
  });

  test("asks who a connection is when a shared VM gave no name, holds for a member or brought agent, and refuses unknown names", async () => {
    const members: SandboxMembers = { belongs: (_owner, conversationId) => conversationId === "c1", broughtInto: (_owner, agentId) => agentId === "mias-coder" };
    const { questions } = questionsWith();
    const anonymous: ConnectionAsked = { ...asked("a.test"), asker: null };
    const unknown: ConnectionAsked = { ...asked("a.test"), asker: "c9" };
    expect(await heldForSandbox(questions, OWNER, null, anonymous, "closed", "a.test", members)).toBe("ask-who");
    expect(await heldForSandbox(questions, OWNER, null, unknown, "closed", "a.test", members)).toBe("not-asked");
    expect(await heldForSandbox(questions, OWNER, "taken-out", anonymous, "closed", "a.test", members)).toBe("not-asked");
    expect(questions.all()).toEqual([]);

    const ofConversation = heldForSandbox(questions, OWNER, null, asked("a.test"), "closed", "a.test", members);
    const ofBrought = heldForSandbox(questions, roomSandbox("r1"), "mias-coder", anonymous, "closed", "a.test", members);
    expect(await settled(ofConversation)).toBe("waiting");
    expect(await settled(ofBrought)).toBe("waiting");
    expect(questions.all().map(({ conversationId, broughtAgent }) => [conversationId, broughtAgent])).toEqual([
      ["c1", null],
      [null, "mias-coder"],
    ]);
  });
});
