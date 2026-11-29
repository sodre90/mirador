import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxNetworkLog } from "../host/sandbox/network-log.ts";
import type { ConnectionAsked } from "../host/sandbox/network-proxy.ts";
import { MOST_SANDBOX_CONNECTIONS_KEPT, Store } from "../host/store.ts";
import { roomSandbox, workspaceSandbox, type SandboxOwner } from "../shared/sandbox.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const OWNER = workspaceSandbox("w1");
const asked = (host: string, asker: string | null = "c1"): ConnectionAsked => ({ asker, method: "CONNECT", host, port: 443, path: null });
const belongsToW1 = (owner: SandboxOwner, conversationId: string) => owner.id === "w1" && conversationId === "c1";
const logOn = (store: Store, now = () => 1_000) => new SandboxNetworkLog(store, belongsToW1, now, 60_000);
const hostsOf = (store: Store, conversationId: string | null = null) => store.listSandboxConnections(OWNER, conversationId, 10_000).map(({ host }) => host);

describe("what a sandbox's proxy tells of its connections", () => {
  test("is kept a moment later, all at once, newest first, under the conversation that asked where it is one of the sandbox's", () => {
    const store = storeWithConversation();
    const log = logOn(store);
    const watch = log.watchOf(OWNER, null);
    watch.refused(asked("a.test"), "closed", "a.test");
    watch.refused(asked("b.test", "elsewhere"), "not-for-it", null);
    watch.letThrough({ asker: "c1", method: "GET", host: "c.test", port: 80, path: "/x" }, "192.0.2.1");
    expect(hostsOf(store)).toEqual([]);
    expect(log.connectionsOf(OWNER, null)).toEqual([
      { id: 3, conversationId: "c1", broughtAgent: null, startedAt: 1_000, endedAt: null, method: "GET", host: "c.test", port: 80, path: "/x", address: "192.0.2.1", refused: null, placeToList: null, sent: 0, received: 0 },
      { id: 2, conversationId: null, broughtAgent: null, startedAt: 1_000, endedAt: 1_000, method: "CONNECT", host: "b.test", port: 443, path: null, address: null, refused: "not-for-it", placeToList: null, sent: 0, received: 0 },
      { id: 1, conversationId: "c1", broughtAgent: null, startedAt: 1_000, endedAt: 1_000, method: "CONNECT", host: "a.test", port: 443, path: null, address: null, refused: "closed", placeToList: "a.test", sent: 0, received: 0 },
    ]);
    expect(log.connectionsOf(OWNER, "c1").map(({ host }) => host)).toEqual(["c.test", "a.test"]);
  });

  test("ends a connection let through with what it carried, whether or not it was written yet", () => {
    const store = storeWithConversation();
    let now = 1_000;
    const log = logOn(store, () => now);
    const watch = log.watchOf(OWNER, null);
    const firstEnded = watch.letThrough(asked("a.test"), "192.0.2.1");
    log.write();
    const secondEnded = watch.letThrough(asked("b.test"), "192.0.2.2");
    now = 5_000;
    firstEnded({ sent: 10, received: 20 });
    secondEnded({ sent: 30, received: 40 });
    expect(log.connectionsOf(OWNER, null).map(({ host, endedAt, sent, received }) => [host, endedAt, sent, received])).toEqual([
      ["b.test", 5_000, 30, 40],
      ["a.test", 5_000, 10, 20],
    ]);
  });

  test("is written on its own a moment after it is told, and nothing told once it stopped", async () => {
    const store = storeWithConversation();
    const log = new SandboxNetworkLog(store, belongsToW1, Date.now, 10);
    log.watchOf(OWNER, null).refused(asked("a.test"), "closed", "a.test");
    await Bun.sleep(100);
    expect(hostsOf(store)).toEqual(["a.test"]);
    log.stop();
    log.watchOf(OWNER, null).refused(asked("b.test"), "closed", "b.test");
    await Bun.sleep(100);
    expect(hostsOf(store)).toEqual(["a.test"]);
  });

  test("of an agent brought into a room is the agent's, whatever conversation its proxy address names", () => {
    const store = storeWithConversation();
    const log = logOn(store);
    log.watchOf(OWNER, "mias-coder").refused(asked("a.test"), "closed", "a.test");
    expect(log.connectionsOf(OWNER, null).map(({ conversationId, broughtAgent }) => [conversationId, broughtAgent])).toEqual([[null, "mias-coder"]]);
  });
});

describe("the connections the store keeps", () => {
  test("are a sandbox's latest, as many as it keeps", () => {
    const store = storeWithConversation();
    const log = logOn(store);
    const watch = log.watchOf(OWNER, null);
    Array.from({ length: MOST_SANDBOX_CONNECTIONS_KEPT + 2 }, (_, at) => watch.refused(asked(`h${at}.test`), "closed", null));
    log.write();
    const kept = hostsOf(store);
    expect(kept).toHaveLength(MOST_SANDBOX_CONNECTIONS_KEPT);
    expect([kept[0], kept.at(-1)]).toEqual([`h${MOST_SANDBOX_CONNECTIONS_KEPT + 1}.test`, "h2.test"]);
  });

  test("go with their conversation, and with their room or workspace, and none are kept for one already gone", () => {
    const store = storeWithConversation();
    const log = logOn(store);
    const watch = log.watchOf(OWNER, null);
    watch.refused(asked("mine.test"), "closed", null);
    watch.refused(asked("nobodys.test", null), "closed", null);
    log.watchOf(workspaceSandbox("gone"), null).refused(asked("gone.test", null), "closed", null);
    log.watchOf(roomSandbox("gone"), null).refused(asked("gone.test", null), "closed", null);
    log.write();
    expect(hostsOf(store)).toEqual(["nobodys.test", "mine.test"]);
    expect(store.listSandboxConnections(workspaceSandbox("gone"), null, 10)).toEqual([]);
    expect(store.listSandboxConnections(roomSandbox("gone"), null, 10)).toEqual([]);
    store.deleteConversation("c1");
    expect(hostsOf(store)).toEqual(["nobodys.test"]);
    store.deleteWorkspace("w1");
    expect(hostsOf(store)).toEqual([]);
  });

  test("open as the host stopped are ended as it starts again, and new ones are numbered on from them", () => {
    const folder = mkdtempSync(join(tmpdir(), "sandbox-network-log-"));
    try {
      const path = join(folder, "state.sqlite");
      const store = storeWithConversation(path);
      const log = logOn(store);
      log.watchOf(OWNER, null).letThrough(asked("a.test"), "192.0.2.1");
      log.write();
      store.close();
      const reopened = new Store(path);
      expect(reopened.listSandboxConnections(OWNER, null, 10).map(({ endedAt }) => endedAt)).toEqual([expect.any(Number)]);
      const again = logOn(reopened);
      again.watchOf(OWNER, null).refused(asked("b.test"), "closed", null);
      expect(again.connectionsOf(OWNER, null).map(({ id, host }) => [id, host])).toEqual([
        [2, "b.test"],
        [1, "a.test"],
      ]);
      reopened.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
