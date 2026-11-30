import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionProxyEnvironment, vmEnvironment } from "../host/sandbox/agent-environment.ts";
import { askedIn, connectionAskedIn, NETWORK_PROXY_LIMITS, startNetworkProxy, type Carried, type ConnectionAsked, type NetworkProxy, type NetworkProxyLimits, type NetworkWatch } from "../host/sandbox/network-proxy.ts";
import type { AskableRefusal, ConnectionRefusal } from "../shared/sandbox-network.ts";
import type { SandboxNetwork, SandboxReach } from "../shared/sandbox.ts";
import { pastTaken } from "./past-taken.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const scratch = mkdtempSync(join(tmpdir(), "np-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const opened: { proxies: NetworkProxy[]; servers: Server[]; sockets: Socket[] } = { proxies: [], servers: [], sockets: [] };
afterEach(async () => {
  opened.sockets.splice(0).forEach((socket) => socket.destroy());
  await Promise.all(opened.proxies.splice(0).map((proxy) => proxy.stop()));
  opened.servers.splice(0).forEach((server) => server.close());
});

async function eventually(holds: () => boolean | Promise<boolean>, withinMs = 4_000) {
  const until = Date.now() + withinMs;
  while (!(await holds())) {
    if (Date.now() > until) throw new Error("it never came to hold");
    await Bun.sleep(5);
  }
}

const HERE = "127.0.0.1";

/** A place of the test's that answers each connection as told, and what came to it. */
async function place(answer: (connection: Socket, received: () => string) => void = (connection) => void connection) {
  const connections: Socket[] = [];
  const received: string[] = [];
  const server = createServer((connection) => {
    const at = connections.push(connection) - 1;
    opened.sockets.push(connection);
    received[at] = "";
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      received[at] += chunk.toString("latin1");
      answer(connection, () => received[at]!);
    });
  });
  opened.servers.push(server);
  await new Promise<void>((listening) => server.listen(0, HERE, listening));
  return { port: (server.address() as AddressInfo).port, connections, received };
}

const echo = () => place((connection, received) => void connection.write(`got ${received()}`, "latin1"));

/** A sandbox's proxy, whose network, names and the addresses it may dial are the test's. */
async function proxyWith({
  network = "internet",
  alsoReaches = [],
  names = {},
  may = () => true,
  limits = {},
  held = async () => "not-asked",
}: {
  network?: SandboxNetwork;
  alsoReaches?: string[];
  names?: Record<string, string[] | Promise<string[]>>;
  may?: (network: SandboxNetwork, address: string) => boolean;
  limits?: Partial<NetworkProxyLimits>;
  held?: NetworkWatch["held"];
} = {}) {
  const sandbox: SandboxReach = { network, alsoReaches };
  const lookedUp: string[] = [];
  const weighed: [SandboxNetwork, string][] = [];
  const told = {
    refused: [] as [ConnectionAsked, ConnectionRefusal, string | null][],
    letThrough: [] as [ConnectionAsked, string][],
    ended: [] as Carried[],
    held: [] as [ConnectionAsked, AskableRefusal, string][],
  };
  const watch: NetworkWatch = {
    refused: (asked, refusal, placeToList) => void told.refused.push([asked, refusal, placeToList]),
    letThrough: (asked, address) => {
      told.letThrough.push([asked, address]);
      return (carried) => void told.ended.push(carried);
    },
    held: (asked, refusal, place) => {
      told.held.push([asked, refusal, place]);
      return held(asked, refusal, place);
    },
  };
  const socketPath = join(scratch, `${crypto.randomUUID().slice(0, 8)}.sock`);
  const proxy = await startNetworkProxy(socketPath, () => sandbox, watch, { ...NETWORK_PROXY_LIMITS, ...limits }, {
    addressesOf: async (host) => {
      lookedUp.push(host);
      const addresses = names[host];
      if (!addresses) throw new Error(`no such name ${host}`);
      return addresses;
    },
    mayDial: (weighedFor, address) => {
      weighed.push([weighedFor, address]);
      return may(weighedFor, address);
    },
  });
  opened.proxies.push(proxy);
  const become = (changed: SandboxNetwork) => {
    sandbox.network = changed;
    proxy.networkChanged();
  };
  const list = (changed: string[]) => {
    sandbox.alsoReaches = changed;
    proxy.networkChanged();
  };
  return { proxy, socketPath, sandbox, lookedUp, weighed, become, list, told };
}

/** A program in the VM, connected with the proxy, and all it heard from it. */
function program(socketPath: string) {
  const socket = connect(socketPath);
  opened.sockets.push(socket);
  const heard = { text: "", over: false };
  let isFirstChunk = true;
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    const text = chunk.toString("latin1");
    heard.text += isFirstChunk ? pastTaken(text) : text;
    isFirstChunk = false;
  });
  socket.on("close", () => void (heard.over = true));
  return {
    socket,
    heard,
    say: (text: string) => void socket.write(text, "latin1"),
    hears: (text: string) => eventually(() => heard.text.includes(text)),
    isOver: () => eventually(() => heard.over),
  };
}

const connectTo = (host: string, port: number) => `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`;

const ESTABLISHED = "HTTP/1.1 200 Connection established\r\n\r\n";

/** What the proxy answers to the request, until it ends the connection. */
async function answerTo(socketPath: string, request: string) {
  const { say, heard, isOver } = program(socketPath);
  say(request);
  await isOver();
  return heard.text;
}

const statusOf = (answer: string) => answer.split("\r\n")[0];
const reasonOf = (answer: string) => answer.split("\r\n\r\n")[1];

describe("a sandbox's way out", () => {
  test.skipIf(!RUNS_SANDBOXES)("is a socket of its owner's alone", async () => {
    const { socketPath } = await proxyWith({ names: { "a.test": [HERE] } });
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
  });

  test("is gone once it stops, and its connections with it", async () => {
    const { proxy, socketPath } = await proxyWith({ names: { "a.test": [HERE] } });
    const { port, connections } = await echo();
    const { say, hears, isOver } = program(socketPath);
    say(connectTo("a.test", port));
    await hears(ESTABLISHED);
    await proxy.stop();
    await isOver();
    await eventually(() => connections[0]!.destroyed);
    expect(existsSync(socketPath)).toBe(false);
  });

  test("tunnels bytes both ways, those that came with the request and while it looked the name up among them", async () => {
    const { port, received } = await echo();
    const addresses = Promise.withResolvers<string[]>();
    const { socketPath, lookedUp } = await proxyWith({ names: { "a.test": addresses.promise } });
    const { say, hears, heard } = program(socketPath);
    say(`${connectTo("a.test", port)}first `);
    await eventually(() => lookedUp.length === 1);
    say("second ");
    await Bun.sleep(30);
    expect(heard.text).toBe("");
    addresses.resolve([HERE]);
    await hears("got first second ");
    expect(heard.text.startsWith(ESTABLISHED)).toBe(true);
    say("\xff\x00third");
    await hears("got first second \xff\x00third");
    expect(received).toEqual(["first second \xff\x00third"]);
    expect(lookedUp).toEqual(["a.test"]);
  });

  test("passes on a request of an http address as its server reads it, without what is between the client and a proxy, and for that request alone", async () => {
    const { port, received } = await place((connection) => connection.end("HTTP/1.1 302 Found\r\nLocation: http://b.test/\r\nContent-Length: 0\r\n\r\n"));
    const { socketPath, lookedUp } = await proxyWith({ names: { "a.test": [HERE] } });
    const answer = await answerTo(
      socketPath,
      [`POST http://a.test:${port}/a/../b?q=%2F#part HTTP/1.1`, `Host: a.test:${port}`, "Proxy-Connection: keep-alive", "Proxy-Authorization: Basic eA==", "Connection: Upgrade", "Upgrade: h2c", "Keep-Alive: 5", "X-Kept: yes", "Content-Length: 4", "", "body"].join("\r\n"),
    );
    expect(received).toEqual([[`POST /a/../b?q=%2F HTTP/1.1`, `Host: a.test:${port}`, "X-Kept: yes", "Content-Length: 4", "Connection: close", "", "body"].join("\r\n")]);
    expect(answer).toStartWith("HTTP/1.1 302 Found\r\n");
    expect(lookedUp).toEqual(["a.test"]);
  });

  test("looks nothing up and connects with nothing while its network is closed, whatever it is asked", async () => {
    const { port, connections } = await echo();
    const { socketPath, lookedUp, weighed } = await proxyWith({ network: "closed", names: { "a.test": [HERE] } });
    for (const request of [connectTo("a.test", port), connectTo(HERE, port), `GET http://a.test:${port}/ HTTP/1.1\r\n\r\n`, "nonsense\r\n\r\n", "\r\n\r\n"]) {
      const answer = await answerTo(socketPath, request);
      expect(statusOf(answer)).toBe("HTTP/1.1 403 Forbidden");
      expect(reasonOf(answer)).toBe("This sandbox reaches only the agent's model and Mirador, and the places its owner listed. Its owner decides what it reaches.\n");
    }
    expect([lookedUp, weighed, connections]).toEqual([[], [], []]);
  });

  test("connects with the addresses its network allows and no other, dialling no name, and an IPv4 one first", async () => {
    const { port, connections } = await echo();
    const { socketPath, weighed } = await proxyWith({
      names: { "mixed.test": ["2001:db8::9", "10.0.0.9", HERE] },
      may: (_, address) => address !== "10.0.0.9",
    });
    const { say, hears } = program(socketPath);
    say(connectTo("mixed.test", port));
    await hears(ESTABLISHED);
    expect(connections).toHaveLength(1);
    expect(weighed).toEqual([
      ["internet", "2001:db8::9"],
      ["internet", "10.0.0.9"],
      ["internet", HERE],
      ["internet", HERE],
    ]);
  });

  test("looks an address up nowhere, and weighs it as any other", async () => {
    const { port, connections } = await echo();
    const { socketPath, lookedUp, sandbox } = await proxyWith({ may: (network) => network === "everything" });
    const refusedOne = await answerTo(socketPath, connectTo(HERE, port));
    expect(statusOf(refusedOne)).toBe("HTTP/1.1 403 Forbidden");
    expect(statusOf(await answerTo(socketPath, connectTo("[::1]", port)))).toBe("HTTP/1.1 403 Forbidden");
    sandbox.network = "everything";
    const { say, hears } = program(socketPath);
    say(connectTo(HERE, port));
    await hears(ESTABLISHED);
    expect(lookedUp).toEqual([]);
    expect(connections).toHaveLength(1);
  });

  test("answers the same to a name it may not reach as to one that is not there, so it tells nothing of its owner's networks", async () => {
    const { socketPath } = await proxyWith({ names: { "printer.lan": ["192.168.1.9"], "empty.test": [] }, may: () => false });
    const answers = await Promise.all(["printer.lan", "absent.lan", "empty.test", "192.168.1.9"].map((host) => answerTo(socketPath, connectTo(host, 80))));
    expect(new Set(answers).size).toBe(1);
    expect(statusOf(answers[0]!)).toBe("HTTP/1.1 403 Forbidden");
  });

  test("tries each address in turn, and says so where none answers", async () => {
    const { port } = await echo();
    const gone = await place();
    opened.servers.pop()!.close();
    const { socketPath } = await proxyWith({ names: { "half.test": ["127.0.0.2", HERE] }, limits: { connectWithinMs: 600 } });
    const { say, hears } = program(socketPath);
    say(connectTo("half.test", port));
    await hears(ESTABLISHED);
    expect(statusOf(await answerTo(socketPath, connectTo(HERE, gone.port)))).toBe("HTTP/1.1 502 Bad Gateway");
  });

  test("ends both sides once either does, after what it had sent", async () => {
    const { port, connections } = await place((connection, received) => void (received().endsWith("bye") && connection.end("last words")));
    const { socketPath } = await proxyWith({ names: { "a.test": [HERE] } });
    const leaving = program(socketPath);
    leaving.say(connectTo("a.test", port));
    await leaving.hears(ESTABLISHED);
    leaving.socket.destroy();
    await eventually(() => connections[0]!.destroyed);

    const left = program(socketPath);
    left.say(`${connectTo("a.test", port)}bye`);
    await left.isOver();
    expect(left.heard.text).toBe(`${ESTABLISHED}last words`);
  });

  test("ends a connection nothing came or went over for long", async () => {
    const { port } = await echo();
    const { socketPath } = await proxyWith({ names: { "a.test": [HERE] }, limits: { idleMs: 150 } });
    const { say, hears, isOver } = program(socketPath);
    say(connectTo("a.test", port));
    await hears(ESTABLISHED);
    await isOver();
  });

  test("says what it can't read, and that it is a proxy", async () => {
    const { socketPath, lookedUp } = await proxyWith();
    for (const request of ["GET / HTTP/1.1\r\nHost: a.test\r\n\r\n", "CONNECT a.test HTTP/1.1\r\n\r\n", "nonsense\r\n\r\n", "\x16\x03\x01\r\n\r\n"]) {
      const answer = await answerTo(socketPath, request);
      expect(statusOf(answer)).toBe("HTTP/1.1 400 Bad Request");
      expect(reasonOf(answer)).toBe("This is a web proxy: it takes CONNECT, and requests of http:// addresses.\n");
    }
    expect(lookedUp).toEqual([]);
  });
});

describe("the places a sandbox's owner lists for it", () => {
  test("are all it reaches while its network is closed, a name under one listed too, at the port listed, and no other is looked up", async () => {
    const { port, connections } = await echo();
    const elsewhere = await echo();
    const { socketPath, lookedUp } = await proxyWith({
      network: "closed",
      alsoReaches: ["a.test", `*.b.test:${port}`],
      names: { "a.test": [HERE], "A.Test.": [HERE], "x.b.test": [HERE], "b.test": [HERE], "c.test": [HERE] },
      may: (network) => network !== "closed",
    });
    for (const host of ["a.test", "A.Test.", "x.b.test"]) {
      const { say, hears } = program(socketPath);
      say(connectTo(host, port));
      await hears(ESTABLISHED);
    }
    for (const [host, at] of [["x.b.test", elsewhere.port], ["b.test", port], ["c.test", port], [HERE, port]] as const) {
      const answer = await answerTo(socketPath, connectTo(host, at));
      expect([host, statusOf(answer), reasonOf(answer)]).toEqual([host, "HTTP/1.1 403 Forbidden", "This sandbox reaches only the agent's model and Mirador, and the places its owner listed. Its owner decides what it reaches.\n"]);
    }
    expect(lookedUp).toEqual(["a.test", "A.Test.", "x.b.test"]);
    expect([connections.length, elsewhere.connections.length]).toEqual([3, 0]);
  });

  test("reach a name's addresses on the internet, and in its owner's own networks only where they listed the address too", async () => {
    const { port, connections } = await echo();
    const { socketPath, weighed, list } = await proxyWith({ network: "closed", alsoReaches: ["nas.lan"], names: { "nas.lan": [HERE] }, may: (network) => network === "everything" });
    const answer = await answerTo(socketPath, connectTo("nas.lan", port));
    expect([statusOf(answer), reasonOf(answer)]).toEqual(["HTTP/1.1 403 Forbidden", "There is no such place among those its owner listed, which with the agent's model and Mirador are all this sandbox reaches.\n"]);
    expect(weighed).toEqual([["internet", HERE]]);
    list(["nas.lan", HERE]);
    const { say, hears } = program(socketPath);
    say(connectTo("nas.lan", port));
    await hears(ESTABLISHED);
    expect(connections).toHaveLength(1);
  });

  test("reach an address listed with nothing looked up, unless no sandbox may ever be there", async () => {
    const { port, connections } = await echo();
    const reachable = { now: true };
    const { socketPath, lookedUp } = await proxyWith({ network: "closed", alsoReaches: [`${HERE}/8`], may: (network) => network === "everything" && reachable.now });
    const { say, hears } = program(socketPath);
    say(connectTo(HERE, port));
    await hears(ESTABLISHED);
    reachable.now = false;
    expect(statusOf(await answerTo(socketPath, connectTo(HERE, port)))).toBe("HTTP/1.1 403 Forbidden");
    expect(lookedUp).toEqual([]);
    expect(connections).toHaveLength(1);
  });
});

describe("a sandbox's network that changes", () => {
  const openTunnel = async (socketPath: string, port: number) => {
    const opening = program(socketPath);
    opening.say(connectTo("a.test", port));
    await opening.hears(ESTABLISHED);
    return opening;
  };

  test("takes effect on the next connection, and cuts those it allows no longer, and no others", async () => {
    const [listed, unlisted] = [await echo(), await echo()];
    const { socketPath, become, list } = await proxyWith({ alsoReaches: [`${HERE}:${listed.port}`], names: { "a.test": [HERE] }, may: (network) => network === "everything" });
    const throughTheList = await openTunnel(socketPath, listed.port);
    become("everything");
    const underEverything = await openTunnel(socketPath, unlisted.port);
    become("internet");
    await underEverything.isOver();
    await eventually(() => unlisted.connections[0]!.destroyed);
    throughTheList.say("still here");
    await throughTheList.hears("got still here");
    list([]);
    await throughTheList.isOver();
    await eventually(() => listed.connections[0]!.destroyed);
    become("closed");
    expect(statusOf(await answerTo(socketPath, connectTo("a.test", listed.port)))).toBe("HTTP/1.1 403 Forbidden");
    expect([listed.connections, unlisted.connections].map((each) => each.length)).toEqual([1, 1]);
  });

  test("cuts those still being looked up, which connect with nothing then", async () => {
    const { port, connections } = await echo();
    const addresses = Promise.withResolvers<string[]>();
    const { socketPath, lookedUp, weighed, become } = await proxyWith({ names: { "a.test": addresses.promise } });
    const { say, isOver, heard } = program(socketPath);
    say(connectTo("a.test", port));
    await eventually(() => lookedUp.length === 1);
    become("closed");
    await isOver();
    addresses.resolve([HERE]);
    await Bun.sleep(30);
    expect([heard.text, weighed, connections]).toEqual(["", [], []]);
  });

  test("leaves one that came before it with nothing, though nobody told of the change", async () => {
    const { port, received } = await echo();
    const addresses = Promise.withResolvers<string[]>();
    const { socketPath, sandbox, lookedUp } = await proxyWith({ names: { "a.test": addresses.promise } });
    const { say, isOver, heard } = program(socketPath);
    say(`${connectTo("a.test", port)}secret`);
    await eventually(() => lookedUp.length === 1);
    sandbox.network = "closed";
    addresses.resolve([HERE]);
    await isOver();
    expect(heard.text).toBe("");
    expect(received.join("")).toBe("");
  });
});

describe("what a sandbox may hold of this computer through its way out", () => {
  test("is so many connections at once, the rest told so or ended, until one ends", async () => {
    const { port } = await echo();
    const { socketPath } = await proxyWith({ names: { "a.test": [HERE] }, limits: { mostAtOnce: 2 } });
    const first = program(socketPath);
    const second = program(socketPath);
    for (const each of [first, second]) {
      each.say(connectTo("a.test", port));
      await each.hears(ESTABLISHED);
    }
    expect(statusOf(await answerTo(socketPath, connectTo("a.test", port)))).toBe("HTTP/1.1 503 Service Unavailable");
    first.socket.destroy();
    await first.isOver();
    await eventually(async () => {
      const next = program(socketPath);
      next.say(connectTo("a.test", port));
      await eventually(() => next.heard.text !== "");
      return next.heard.text.startsWith(ESTABLISHED);
    });
  });

  test("is no head of a request too long or too slow, whether its network is closed or open", async () => {
    for (const network of ["closed", "everything"] as const) {
      const { socketPath, lookedUp } = await proxyWith({ network, names: { "a.test": [HERE] }, limits: { mostHeadBytes: 200, headWithinMs: 150 } });
      expect(await answerTo(socketPath, "x".repeat(300))).toBe("");
      expect(await answerTo(socketPath, `CONNECT a.test:80 HTTP/1.1\r\nX: ${"x".repeat(300)}\r\n\r\n`)).toBe("");
      const slow = program(socketPath);
      slow.say("CONNECT a.test:80 HTTP/1.1\r\n");
      await slow.isOver();
      expect(slow.heard.text).toBe("");
      const silent = program(socketPath);
      await silent.isOver();
      expect(lookedUp).toEqual([]);
    }
  });

  test("is no lookup or connection for longer than it may take", async () => {
    const { socketPath } = await proxyWith({ names: { "never.test": new Promise<string[]>(() => {}) }, limits: { lookUpWithinMs: 50 } });
    expect(statusOf(await answerTo(socketPath, connectTo("never.test", 443)))).toBe("HTTP/1.1 403 Forbidden");
  });

  test("is no memory for what nobody reads: a fast server waits for a slow program", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 97);
    let sent = 0;
    const { port } = await place((connection) => {
      const more = () => {
        while (sent < 64 && !connection.destroyed) {
          sent += 1;
          if (!connection.write(chunk)) return void connection.once("drain", more);
        }
      };
      more();
    });
    const { socketPath } = await proxyWith({ names: { "a.test": [HERE] } });
    const slow = program(socketPath);
    slow.say(connectTo("a.test", port));
    await slow.hears(ESTABLISHED);
    slow.socket.pause();
    slow.say("go");
    await eventually(() => sent > 0);
    await Bun.sleep(300);
    const sentUnread = sent;
    expect(sentUnread).toBeLessThan(64);
    slow.socket.resume();
    await eventually(() => slow.heard.text.length === ESTABLISHED.length + 64 * chunk.length, 10_000);
  }, 20_000);
});

const asking = (name: string) => `Proxy-Authorization: Basic ${Buffer.from(`${name}:sandbox`).toString("base64")}\r\n`;

describe("what a sandbox's way out tells of each connection", () => {
  test("is whose request it was and why it was refused, with the place to list where listing one would let it through", async () => {
    const closed = await proxyWith({ network: "closed" });
    await answerTo(closed.socketPath, `CONNECT nope.test:443 HTTP/1.1\r\n${asking("c-1")}\r\n`);
    await answerTo(closed.socketPath, connectTo(HERE, 443));
    expect(closed.told.refused).toEqual([
      [{ asker: "c-1", method: "CONNECT", host: "nope.test", port: 443, path: null }, "closed", "nope.test"],
      [{ asker: null, method: "CONNECT", host: HERE, port: 443, path: null }, "closed", null],
    ]);
    const open = await proxyWith({ network: "internet", names: { "nas.lan": ["192.168.1.10"] }, may: (network) => network === "everything" });
    await answerTo(open.socketPath, `GET http://nas.lan/x/y?secret=1 HTTP/1.1\r\n${asking("c-2")}\r\n`);
    await answerTo(open.socketPath, connectTo("gone.test", 443));
    expect(open.told.refused).toEqual([
      [{ asker: "c-2", method: "GET", host: "nas.lan", port: 80, path: "/x/y" }, "not-for-it", "192.168.1.10"],
      [{ asker: null, method: "CONNECT", host: "gone.test", port: 443, path: null }, "not-for-it", null],
    ]);
    expect([closed.told.letThrough, open.told.letThrough]).toEqual([[], []]);
  });

  test("is a place that did not answer, refused with nothing to list", async () => {
    const { port } = await place();
    opened.servers.splice(0).forEach((server) => server.close());
    await Bun.sleep(50);
    const { socketPath, told } = await proxyWith({ names: { "down.test": [HERE] } });
    const answer = await answerTo(socketPath, connectTo("down.test", port));
    expect(statusOf(answer)).toBe("HTTP/1.1 502 Bad Gateway");
    expect(told.refused).toEqual([[{ asker: null, method: "CONNECT", host: "down.test", port, path: null }, "not-reached", null]]);
  });

  test("is one let through, to the address it went to, and what it carried each way once it ends", async () => {
    const ANSWER = "HTTP/1.1 204 No Content\r\n\r\n";
    const { port, received } = await place((connection) => void connection.end(ANSWER, "latin1"));
    const { socketPath, told } = await proxyWith({ names: { "a.test": [HERE] } });
    const answer = await answerTo(socketPath, `GET http://a.test:${port}/page?q=1 HTTP/1.1\r\nHost: a.test\r\n${asking("c-3")}\r\n`);
    expect(answer).toBe(ANSWER);
    expect(told.letThrough).toEqual([[{ asker: "c-3", method: "GET", host: "a.test", port, path: "/page" }, HERE]]);
    await eventually(() => told.ended.length === 1);
    expect(told.ended).toEqual([{ sent: received[0]!.length, received: ANSWER.length }]);
    expect(received[0]).not.toContain("Proxy-Authorization");
    expect(told.refused).toEqual([]);
  });
});

describe("a connection the owner could let through", () => {
  const OF_C1 = `${asking("c-1")}\r\n`;

  test("waits while they are asked, and goes through once what the sandbox reaches lets it, as Allow lists its place", async () => {
    const { port } = await place((connection) => void connection.end("HTTP/1.1 204 No Content\r\n\r\n", "latin1"));
    const asked = Promise.withResolvers<void>();
    const proxy = await proxyWith({
      network: "closed",
      names: { "new.test": [HERE] },
      held: () => {
        asked.resolve();
        return new Promise(() => {});
      },
    });
    const { say, heard, hears } = program(proxy.socketPath);
    say(`GET http://new.test:${port}/ HTTP/1.1\r\nHost: new.test\r\n${OF_C1}`);
    await asked.promise;
    expect(proxy.told.held).toEqual([[{ asker: "c-1", method: "GET", host: "new.test", port, path: "/" }, "closed", "new.test"]]);
    expect(heard.text).toBe("");
    proxy.list(["new.test"]);
    await hears("204 No Content");
    expect(proxy.told.refused).toEqual([]);
    expect(proxy.told.letThrough.map(([{ host }]) => host)).toEqual(["new.test"]);
  });

  test("is refused, saying why, once nobody answered in time or the owner refused it, and as before where nobody could be asked", async () => {
    const ends: Record<string, "unanswered" | "refused-by-owner" | "not-asked"> = { "late.test": "unanswered", "no.test": "refused-by-owner", "nobody.test": "not-asked" };
    const proxy = await proxyWith({ network: "closed", held: async ({ host }) => ends[host]! });
    const late = await answerTo(proxy.socketPath, `CONNECT late.test:443 HTTP/1.1\r\n${OF_C1}`);
    expect(statusOf(late)).toBe("HTTP/1.1 403 Forbidden: waiting for the owner to allow late.test");
    expect(reasonOf(late)).toContain("They were asked in Mirador");
    const no = await answerTo(proxy.socketPath, `CONNECT no.test:443 HTTP/1.1\r\n${OF_C1}`);
    expect(statusOf(no)).toBe("HTTP/1.1 403 Forbidden: the owner refused no.test");
    const nobody = await answerTo(proxy.socketPath, connectTo("nobody.test", 443));
    expect(statusOf(nobody)).toBe("HTTP/1.1 403 Forbidden");
    expect(proxy.told.refused.map(([{ host }, refusal, place]) => [host, refusal, place])).toEqual([
      ["late.test", "closed", "late.test"],
      ["no.test", "closed", "no.test"],
      ["nobody.test", "closed", "nobody.test"],
    ]);
  });

  test("on the owner's own networks is held for the address to list, and one with nothing to list is refused at once", async () => {
    const proxy = await proxyWith({ network: "internet", names: { "nas.lan": ["192.168.1.10"], "gone.test": [] }, may: (network) => network === "everything", held: async () => "unanswered" });
    await answerTo(proxy.socketPath, `CONNECT nas.lan:5432 HTTP/1.1\r\n${OF_C1}`);
    await answerTo(proxy.socketPath, `CONNECT gone.test:443 HTTP/1.1\r\n${OF_C1}`);
    expect(proxy.told.held.map(([{ host }, refusal, place]) => [host, refusal, place])).toEqual([["nas.lan", "not-for-it", "192.168.1.10"]]);
    expect(proxy.told.refused.map(([{ host }, refusal]) => [host, refusal])).toEqual([
      ["nas.lan", "not-for-it"],
      ["gone.test", "not-for-it"],
    ]);
  });

  test("stops waiting once its program leaves, and is told as refused", async () => {
    const asked = Promise.withResolvers<void>();
    const proxy = await proxyWith({
      network: "closed",
      held: () => {
        asked.resolve();
        return new Promise(() => {});
      },
    });
    const { say, socket } = program(proxy.socketPath);
    say(`CONNECT away.test:443 HTTP/1.1\r\n${OF_C1}`);
    await asked.promise;
    socket.destroy();
    await eventually(() => proxy.told.refused.length === 1);
    expect(proxy.told.refused.map(([{ host }, refusal]) => [host, refusal])).toEqual([["away.test", "closed"]]);
  });

  test("answers 407 without logging a refusal when held asks who it is, lets a retry with Proxy-Authorization wait and go through, and never challenges allowed or unlistable requests", async () => {
    const { port } = await place((connection) => void connection.end("HTTP/1.1 204 No Content\r\n\r\n", "latin1"));
    const asked = Promise.withResolvers<void>();
    const proxy = await proxyWith({
      network: "closed",
      names: { "jvm.test": [HERE], "allowed.test": [HERE] },
      alsoReaches: ["allowed.test"],
      held: ({ asker }) => {
        if (asker === null) return Promise.resolve("ask-who");
        asked.resolve();
        return new Promise(() => {});
      },
    });

    const allowed = await answerTo(proxy.socketPath, `GET http://allowed.test:${port}/ HTTP/1.1\r\nHost: allowed.test\r\n\r\n`);
    expect(statusOf(allowed)).toBe("HTTP/1.1 204 No Content");
    expect(proxy.told.held).toEqual([]);

    const unlistable = await answerTo(proxy.socketPath, connectTo("127.0.0.1", port));
    expect(statusOf(unlistable)).toBe("HTTP/1.1 403 Forbidden");
    expect(proxy.told.refused.map(([{ host }, refusal]) => [host, refusal])).toEqual([["127.0.0.1", "closed"]]);

    const challenge = await answerTo(proxy.socketPath, `GET http://jvm.test:${port}/ HTTP/1.1\r\nHost: jvm.test\r\n\r\n`);
    expect(statusOf(challenge)).toBe("HTTP/1.1 407 Proxy Authentication Required");
    expect(challenge).toContain('\r\nProxy-Authenticate: Basic realm="mirador"\r\n');
    expect(proxy.told.refused).toHaveLength(1);

    const { say, hears } = program(proxy.socketPath);
    say(`GET http://jvm.test:${port}/ HTTP/1.1\r\nHost: jvm.test\r\n${OF_C1}`);
    await asked.promise;
    proxy.list(["allowed.test", "jvm.test"]);
    await hears("204 No Content");
    expect(proxy.told.refused).toHaveLength(1);
    expect(proxy.told.letThrough.map(([{ asker, host }]) => [asker, host])).toEqual([
      [null, "allowed.test"],
      ["c-1", "jvm.test"],
    ]);
  });

  test.skipIf(!Bun.which("java"))("a real JVM with session JDK_JAVA_OPTIONS answers the 407 challenge on an HTTPS CONNECT tunnel and succeeds once allowed", async () => {
    const { port: upstreamPort } = await place((connection) => void connection.end("tunnel-reached"));
    const asked = Promise.withResolvers<string | null>();
    const proxy = await proxyWith({
      network: "closed",
      names: { "gradle.test": [HERE] },
      held: ({ asker }) => {
        if (asker === null) return Promise.resolve("ask-who");
        asked.resolve(asker);
        return new Promise(() => {});
      },
    });
    const relay = createServer((client) => {
      const toProxy = connect(proxy.socketPath);
      let stripped = false;
      client.on("error", () => toProxy.destroy());
      toProxy.on("error", () => client.destroy());
      toProxy.on("data", (chunk: Buffer) => {
        const out = stripped ? chunk : chunk.subarray(chunk[0] === 0x06 ? 1 : 0);
        stripped = true;
        if (out.length > 0) client.write(out);
      });
      toProxy.on("close", () => client.end());
      client.on("close", () => toProxy.destroy());
      client.pipe(toProxy);
    });
    opened.servers.push(relay);
    await new Promise<void>((listening) => relay.listen(0, HERE, listening));
    const relayPort = (relay.address() as AddressInfo).port;

    const probe = join(scratch, "Probe.java");
    writeFileSync(
      probe,
      [
        "import java.net.*;",
        "public class Probe {",
        "  public static void main(String[] args) throws Exception {",
        '    Authenticator.setDefault(new Authenticator() {',
        '      protected PasswordAuthentication getPasswordAuthentication() {',
        '        if (getRequestorType() != RequestorType.PROXY) return null;',
        '        String u = System.getProperty("https.proxyUser");',
        '        String p = System.getProperty("https.proxyPassword", "");',
        '        return u == null ? null : new PasswordAuthentication(u, p.toCharArray());',
        '      }',
        '    });',
        '    try { ((HttpURLConnection) new URL(args[0]).openConnection()).getResponseCode(); }',
        '    catch (Exception e) { System.out.println(e.getClass().getSimpleName() + ": " + e.getMessage()); }',
        "  }",
        "}",
      ].join("\n"),
    );

    const vmJava = vmEnvironment({ image: "", path: null }, null).JAVA_TOOL_OPTIONS!.replaceAll("7703", String(relayPort));
    const sessionJava = sessionProxyEnvironment("c-jvm").JDK_JAVA_OPTIONS!;
    const child = Bun.spawn(["java", probe, `https://gradle.test:${upstreamPort}/`], {
      env: { PATH: process.env.PATH ?? "", JAVA_TOOL_OPTIONS: vmJava, JDK_JAVA_OPTIONS: sessionJava },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await asked.promise).toBe("c-jvm");
    proxy.list(["gradle.test"]);
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(code, stderr).toBe(0);
    // Upstream is plain TCP, so once the 200 CONNECT tunnel opens, Java's TLS handshake fails on plain bytes rather than 407/403.
    expect(stdout).not.toContain("407");
    expect(stdout).not.toContain("403");
    expect(proxy.told.letThrough.map(([{ asker, method, host }]) => [asker, method, host])).toEqual([["c-jvm", "CONNECT", "gradle.test"]]);
  }, 15_000);
});

describe("what the owner is shown of a request", () => {
  const shown = (head: string) => connectionAskedIn(head, askedIn(head)!);

  test("is the name in its proxy address, its method, where to, and an http:// one's path without its query", () => {
    expect(shown(`CONNECT a.test:443 HTTP/1.1\r\n${asking("c-1")}Host: a.test`.trim())).toEqual({ asker: "c-1", method: "CONNECT", host: "a.test", port: 443, path: null });
    expect(shown("GET http://a.test:8080/x/y?secret=1 HTTP/1.1")).toEqual({ asker: null, method: "GET", host: "a.test", port: 8080, path: "/x/y" });
    expect(shown("HEAD http://a.test?q HTTP/1.1")).toEqual({ asker: null, method: "HEAD", host: "a.test", port: 80, path: "/" });
  });

  test("names nobody where its proxy address gave no name, or not in Basic", () => {
    const askerOf = (header: string) => shown(`CONNECT a.test:443 HTTP/1.1\r\n${header}`).asker;
    expect(askerOf(`Proxy-Authorization: Basic ${Buffer.from(":sandbox").toString("base64")}`)).toBeNull();
    expect(askerOf("Proxy-Authorization: Bearer abc")).toBeNull();
    expect(askerOf(`proxy-authorization:basic ${Buffer.from("c-9:x").toString("base64")}`)).toBe("c-9");
  });
});

describe("what a proxy's request asks for", () => {
  const tunnel = (host: string, port: number) => ({ host, port, first: "", isTunnel: true });

  test("is a tunnel to a name or an address with a port", () => {
    expect(askedIn("CONNECT a.test:443 HTTP/1.1")).toEqual(tunnel("a.test", 443));
    expect(askedIn("CONNECT 1.1.1.1:443 HTTP/1.0\r\nX: y")).toEqual(tunnel("1.1.1.1", 443));
    expect(askedIn("CONNECT [2606:4700::1111]:8443 HTTP/1.1")).toEqual(tunnel("2606:4700::1111", 8443));
    expect(askedIn("CONNECT under_score.test.:65535 HTTP/1.1")).toEqual(tunnel("under_score.test.", 65535));
  });

  test("is nothing that can be read where it names no place, or one another way", () => {
    for (const target of ["a.test", "a.test:", "a.test:0", "a.test:65536", "a.test:-1", "a.test:4x", ":443", "user@a.test:443", "a.test:443/path", "[fe80::1%en0]:443", "[::1:443", "a test:443", "http://a.test:443", "a.test:443\tx"])
      expect([target, askedIn(`CONNECT ${target} HTTP/1.1`)]).toEqual([target, null]);
    for (const line of ["", "CONNECT", "CONNECT a.test:443", "CONNECT a.test:443 HTTP/2", "connect a.test:443 HTTP/1.1", "GET / HTTP/1.1", "GET https://a.test/ HTTP/1.1", "GET ftp://a.test/ HTTP/1.1", "GET http:/// HTTP/1.1", "GET http://user:pw@a.test/ HTTP/1.1", "GET http://a.test:99999/ HTTP/1.1"])
      expect([line, askedIn(line)]).toEqual([line, null]);
  });

  test("is an http address's server at its port, or at 80, and its path with its query", () => {
    const pathOf = (target: string) => askedIn(`GET ${target} HTTP/1.1`);
    expect(pathOf("http://a.test")).toEqual({ host: "a.test", port: 80, first: "GET / HTTP/1.1\r\nConnection: close\r\n\r\n", isTunnel: false });
    expect(pathOf("HTTP://a.test:8080/x?y=/z")).toEqual({ host: "a.test", port: 8080, first: "GET /x?y=/z HTTP/1.1\r\nConnection: close\r\n\r\n", isTunnel: false });
    expect(pathOf("http://[::1]?q")).toEqual({ host: "::1", port: 80, first: "GET /?q HTTP/1.1\r\nConnection: close\r\n\r\n", isTunnel: false });
  });
});
