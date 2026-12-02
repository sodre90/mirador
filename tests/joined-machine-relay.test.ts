import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePorts } from "../e2e/free-ports.ts";
import { DeviceService } from "../host/devices.ts";
import { Store } from "../host/store.ts";
import { joinedMachinePath } from "../shared/machines.ts";
import { TOKEN_COOKIE, TOKEN_HEADER } from "../shared/protocol.ts";

/**
 * A real host whose owner joined someone else's machine as a person, and a machine of their own as its device, reached
 * by the owner's phone and by Mia, a person of one of the host's own rooms, each on a device of their own.
 */

const repoRoot = join(import.meta.dirname, "..");
const root = mkdtempSync(join(tmpdir(), "mirador-joined-machine-relay-"));
const dataDir = join(root, "data");
const PERSON_TOKEN_THERE = "person-device-token";
const IMAGE = new Uint8Array([137, 80, 78, 71]);

interface Asked {
  path: string;
  cookie: string | null;
  tokenHeader: string | null;
  method: string;
}

let host: ChildProcess;
let hostOutput = "";
let port = 0;
let origin = "";
let phoneToken = "";
let phoneId = "";
let tabletToken = "";
let miasToken = "";
let browserToken = "";
const asked: Asked[] = [];

/** Someone else's machine, which notes what it was asked, says on the phone's socket whom it signed in, and echoes it. */
const theirMachine = Bun.serve<{ cookie: string | null; fromPhone: boolean }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === "/mirador-here") return Response.json({ mirador: true });
    const data = { cookie: request.headers.get("cookie"), fromPhone: url.searchParams.has("phone") };
    if (request.headers.get("upgrade") && server.upgrade(request, { data })) return undefined;
    asked.push({ path: `${url.pathname}${url.search}`, cookie: request.headers.get("cookie"), tokenHeader: request.headers.get(TOKEN_HEADER), method: request.method });
    if (url.pathname === "/rooms/r1/images/i1") {
      return new Response(IMAGE, { headers: { "content-type": "image/png", "set-cookie": `${TOKEN_COOKIE}=theirs`, "content-security-policy": "img-src *" } });
    }
    if (url.pathname === "/rooms/r1/images") return Response.json({ imageId: "i2" });
    if (url.pathname === "/rooms/r1/gifs/g1") return new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html;charset=utf-8" } });
    if (url.pathname === "/rooms/r1/gifs/recent") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${server.port}/rooms/r1/gifs/g2` } });
    return new Response("from the machine");
  },
  websocket: {
    open(socket) {
      if (socket.data.fromPhone) socket.send(`cookie ${socket.data.cookie}`);
    },
    message(socket, message) {
      if (socket.data.fromPhone) socket.send(`echo ${message}`);
    },
  },
});

function seed() {
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(join(dataDir, "state.sqlite"));
  const devices = new DeviceService(store);
  const phone = devices.admit("Test phone", store.ownerId());
  [phoneToken, phoneId] = [phone.token, phone.device.id];
  tabletToken = devices.admit("Test tablet", store.ownerId()).token;
  const mia = { id: crypto.randomUUID(), name: "Mia", color: null };
  store.insertPerson(mia);
  miasToken = devices.admit("Mia's laptop", mia.id).token;
  store.insertMachine({ id: "theirs", name: "Theirs", origin: `http://127.0.0.1:${theirMachine.port}`, createdAt: 1 });
  store.setMachineDeviceToken("theirs", PERSON_TOKEN_THERE);
  store.setMachineJoinedAs("theirs", { asPerson: true, relayKey: "k".repeat(43) });
  store.insertMachine({ id: "ours", name: "Ours", origin: `http://localhost:${theirMachine.port}`, createdAt: 2 });
  store.setMachineDeviceToken("ours", "own-device-token");
  store.setMachineJoinedAs("ours", { asPerson: false });
  store.close();
}

function hostEnvironment() {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("MIRADOR_")));
  return {
    ...inherited,
    CLAUDE_CONFIG_DIR: join(root, "claude-config"),
    MIRADOR_PORT: String(port),
    MIRADOR_DATA_DIR: dataDir,
    MIRADOR_NETWORK: "off",
    MIRADOR_TAILSCALE: join(root, "no-tailscale-on-this-machine"),
    MIRADOR_NOTIFIER_DIR: join(root, "notifier"),
    MIRADOR_TEST_SKIP_USER_SETTINGS: "1",
    MIRADOR_STATUSLINE: "off",
    MIRADOR_NEWER_VERSION_CHECK: "off",
    MIRADOR_PLUGIN_UPDATE_CHECK: "off",
    MIRADOR_SOURCE_WATCH: "off",
    MIRADOR_PLUGIN_CATALOG: "off",
    MIRADOR_PI_RELEASE_URL: "off",
    MIRADOR_DEFAULT_PLUGINS: "off",
    MIRADOR_PUSH_RELAY: "off",
    MIRADOR_P2P: "off",
    MIRADOR_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    MIRADOR_PUBLIC_CANVAS_ORIGIN: `http://127.0.0.1:${port + 1}`,
  };
}

async function startHost() {
  port = await freePorts(4);
  origin = `http://127.0.0.1:${port}`;
  host = spawn("bun", ["host/main.ts"], { cwd: repoRoot, env: hostEnvironment(), stdio: ["ignore", "pipe", "pipe"] });
  const capture = (chunk: Buffer) => void (hostOutput += chunk);
  host.stdout!.on("data", capture);
  host.stderr!.on("data", capture);
  const deadline = Date.now() + 20_000;
  while (!hostOutput.includes("Mirador is running")) {
    if (Date.now() > deadline || host.exitCode !== null) throw new Error(`The host did not start:\n${hostOutput.split("\n").filter((line) => !line.includes("auth?token")).join("\n")}`);
    await Bun.sleep(100);
  }
}

const signedInBy = (token: string) => ({ [TOKEN_HEADER]: token, Origin: origin });

const askThrough = (machineId: string, path: string, init: RequestInit = {}) => fetch(`${origin}${joinedMachinePath(machineId)}${path}`, { redirect: "manual", ...init });

/** What the machine's socket says first through the relay, or how the relay refused it. */
function socketThrough(machineId: string, headers: Record<string, string>, sends: string | null = null) {
  return new Promise<string[]>((resolve) => {
    const said: string[] = [];
    const socket = new WebSocket(`${origin.replace("http", "ws")}${joinedMachinePath(machineId)}/ws?phone`, { headers } as unknown as string[]);
    socket.onmessage = (event) => {
      said.push(String(event.data));
      if (sends !== null && said.length === 1) socket.send(sends);
      else {
        socket.close();
        resolve(said);
      }
    };
    socket.onerror = () => resolve(["refused"]);
  });
}

/** The machine's socket through the relay, open once the machine said whom it signed in, and how it closes. */
function openSocketThrough(machineId: string, token: string) {
  return new Promise<{ closed: Promise<{ code: number; reason: string }> }>((opened, refused) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}${joinedMachinePath(machineId)}/ws?phone`, { headers: signedInBy(token) } as unknown as string[]);
    const closed = new Promise<{ code: number; reason: string }>((resolve) => (socket.onclose = ({ code, reason }) => resolve({ code, reason })));
    socket.onmessage = () => opened({ closed });
    socket.onerror = () => refused(new Error("the relay refused the socket"));
  });
}

/** Sends one message as the owner's own page, signed in with this computer's browser token. */
function asOwnersPage(message: object) {
  return new Promise<void>((sent) => {
    const page = new WebSocket(`${origin.replace("http", "ws")}/ws`, { headers: { Cookie: `${TOKEN_COOKIE}=${browserToken}`, Origin: origin } } as unknown as string[]);
    page.onopen = () => {
      page.send(JSON.stringify(message));
      setTimeout(() => {
        page.close();
        sent();
      }, 300);
    };
  });
}

const within = <T>(promise: Promise<T>, ms = 5_000) => Promise.race([promise, Bun.sleep(ms).then(() => "still open" as const)]);

beforeAll(async () => {
  seed();
  await startHost();
  browserToken = readFileSync(join(dataDir, "browser-token"), "utf8").trim();
}, 30_000);

afterAll(async () => {
  if (host && host.exitCode === null) {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill("SIGTERM");
    await Promise.race([exited, Bun.sleep(8_000)]);
    if (host.exitCode === null) host.kill("SIGKILL");
  }
  theirMachine.stop(true);
  rmSync(root, { recursive: true, force: true });
}, 20_000);

describe("a machine this computer joined as a person, reached by one of the owner's devices through the host", () => {
  test("answers the device's room routes signed in there as this computer's person, never with the device's own token", async () => {
    asked.length = 0;
    const image = await askThrough("theirs", "/rooms/r1/images/i1", { headers: signedInBy(phoneToken) });
    expect([image.status, new Uint8Array(await image.arrayBuffer())]).toEqual([200, IMAGE]);
    const upload = await askThrough("theirs", "/rooms/r1/images", { method: "POST", headers: { ...signedInBy(phoneToken), "content-type": "image/png" }, body: IMAGE });
    expect([upload.status, await upload.json()]).toEqual([200, { imageId: "i2" }]);
    expect(asked).toEqual([
      { path: "/rooms/r1/images/i1", cookie: `${TOKEN_COOKIE}=${PERSON_TOKEN_THERE}`, tokenHeader: null, method: "GET" },
      { path: "/rooms/r1/images", cookie: `${TOKEN_COOKIE}=${PERSON_TOKEN_THERE}`, tokenHeader: null, method: "POST" },
    ]);
  });

  test("sends what the machine answers as data a browser would run nothing of, and keeps the machine's cookies to itself", async () => {
    const image = await askThrough("theirs", "/rooms/r1/images/i1", { headers: signedInBy(phoneToken) });
    expect({
      policy: image.headers.get("content-security-policy"),
      sniffing: image.headers.get("x-content-type-options"),
      cookie: image.headers.get("set-cookie"),
    }).toEqual({ policy: "sandbox; default-src 'none'", sniffing: "nosniff", cookie: null });
  });

  test("passes on no page the machine answers with, and keeps its redirects under the machine's path here", async () => {
    expect((await askThrough("theirs", "/rooms/r1/gifs/g1", { headers: signedInBy(phoneToken) })).status).toBe(502);
    const moved = await askThrough("theirs", "/rooms/r1/gifs/recent", { headers: signedInBy(phoneToken) });
    expect([moved.status, moved.headers.get("location")]).toEqual([302, `${joinedMachinePath("theirs")}/rooms/r1/gifs/g2`]);
  });

  test("opens the machine's socket signed in there as this computer's person, and carries what the device sends", async () => {
    expect(await socketThrough("theirs", signedInBy(phoneToken), "hello")).toEqual([`cookie ${TOKEN_COOKIE}=${PERSON_TOKEN_THERE}`, "echo hello"]);
  });

  test("lets in only the owner's own devices, by their token header: no cookie, no person's device, not this computer's browser", async () => {
    asked.length = 0;
    const refusals: Record<string, string>[] = [
      { Cookie: `${TOKEN_COOKIE}=${phoneToken}`, Origin: origin },
      signedInBy(miasToken),
      signedInBy(browserToken),
      { Origin: origin },
    ];
    for (const headers of refusals) {
      expect((await askThrough("theirs", "/rooms/r1/images/i1", { headers })).status).toBe(401);
      expect(await socketThrough("theirs", headers)).toEqual(["refused"]);
    }
    expect(asked).toEqual([]);
  });

  test("turns away a request from another site's page, though it carries the device's token", async () => {
    asked.length = 0;
    const response = await askThrough("theirs", "/rooms/r1/images/i1", { headers: { [TOKEN_HEADER]: phoneToken, Origin: "https://elsewhere.example" } });
    expect(response.status).toBe(403);
    expect(asked).toEqual([]);
  });

  test("reaches no machine the owner joined as a device, and none it never joined", async () => {
    asked.length = 0;
    for (const machineId of ["ours", "nowhere"]) {
      expect((await askThrough(machineId, "/rooms/r1/images/i1", { headers: signedInBy(phoneToken) })).status).toBe(404);
      expect(await socketThrough(machineId, signedInBy(phoneToken))).toEqual(["refused"]);
    }
    expect(asked).toEqual([]);
  });

  test("reaches nothing of the machine's but its socket and the room routes open to people there, each by its own methods", async () => {
    asked.length = 0;
    const outOfReach: [string, string][] = [
      ["GET", "/"],
      ["GET", "/devices"],
      ["POST", "/join"],
      ["POST", "/join-requests"],
      ["GET", "/conversations/c1/images/i1"],
      ["POST", "/rooms/r1/emojis"],
      ["DELETE", "/rooms/r1/images/i1"],
      ["GET", "/rooms/r1/images/i1/more"],
      ["GET", "/ws"],
    ];
    for (const [method, path] of outOfReach) {
      const response = await askThrough("theirs", path, { method, headers: signedInBy(phoneToken) });
      expect({ method, path, status: response.status }).toEqual({ method, path, status: 404 });
    }
    expect(asked).toEqual([]);
  });
});

describe("a socket one of the owner's devices opened through the host to a machine joined as a person", () => {
  test("closes as signed out once the owner revokes the device, at once rather than whenever it drops", async () => {
    const { closed } = await openSocketThrough("theirs", phoneToken);
    await asOwnersPage({ type: "device.revoke", deviceId: phoneId });
    expect(await within(closed)).toEqual({ code: 4401, reason: "device revoked" });
  });

  test("closes once the owner removes the machine", async () => {
    const { closed } = await openSocketThrough("theirs", tabletToken);
    await asOwnersPage({ type: "machine.remove", machineId: "theirs" });
    expect(await within(closed)).toEqual({ code: 1000, reason: "machine removed" });
  });
});
