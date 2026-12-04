import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { joinCodeIn, tunnelIn } from "../shared/machines.ts";
import type { DeviceTunnel, InviteTunnel } from "../shared/tunnel.ts";
import { TOKEN_COOKIE } from "../shared/protocol.ts";
import { addWorkspace, callCanvasTool, openSettings, signIn, startConversation } from "./helpers.ts";
import { freeUdpPort } from "./free-ports.ts";
import { sidecarProgram, sidecarReady } from "./p2p-sidecar.ts";
import { TestHost } from "./test-host.ts";

const binary = sidecarProgram ?? "";

const host = new TestHost({ environment: () => ({ MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: `localhost:${brokerPort}`, MIRADOR_P2P_BROKER_KEY: brokerKey }) });
const ends: ChildProcess[] = [];
let brokerPort = 0;
let brokerKey = "";

test.describe.configure({ mode: "serial" });
test.skip(!sidecarProgram, `no mirador-p2p release is pinned for ${process.platform}-${process.arch}`);

/** A private key and its public key, as mirador-p2p keygen prints them. */
function keyPair(name: string) {
  const [privateKey, publicKey] = spawnSync(binary, ["keygen"], { encoding: "utf8" }).stdout.trim().split("\n");
  const keyFile = join(host.root, "p2p-test", `${name}.key`);
  writeFileSync(keyFile, privateKey, { mode: 0o600 });
  return { keyFile, publicKey };
}

const freePort = (port = 0) =>
  new Promise<number | null>((resolve) => {
    const server = createServer()
      .once("error", () => resolve(null))
      .listen(port, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
  });

/** A free port with a free one above it, for the canvas server's proxy. */
async function freePortPair() {
  for (;;) {
    const port = (await freePort())!;
    if (port < 65535 && (await freePort(port + 1))) return port;
  }
}

function run(args: string[]) {
  const child = spawn(binary, args, { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, RUST_LOG: "warn" } });
  ends.push(child);
  return child;
}

/**
 * A device's side of the tunnel, as the phone runs it: local connections to the returned port reach the host's web
 * server, and to the port above it, the host's canvas server.
 */
async function dial(keyFile: string, address: string, tunnel: InviteTunnel | DeviceTunnel) {
  const proxyPort = await freePortPair();
  const device = run([
    "dial",
    "--udp=127.0.0.1:0",
    `--key-file=${keyFile}`,
    `--address=${address}`,
    `--peer=${tunnel.hostKey}`,
    `--peer-address=${tunnel.hostAddress}`,
    `--broker=${tunnel.broker.address}`,
    `--broker-key=${tunnel.broker.key}`,
    `--forward=127.0.0.1:${proxyPort}=${tunnel.port}`,
    ...(tunnel.canvasPort ? [`--forward=127.0.0.1:${proxyPort + 1}=${tunnel.canvasPort}`] : []),
  ]);
  return { device, origin: `http://127.0.0.1:${proxyPort}` };
}

/** The tunnel takes a moment to find the host through the broker, so the first request is tried until it gets an answer. */
async function throughTunnel(url: string, init: RequestInit = {}) {
  let failure: unknown;
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; ) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(3000) });
    } catch (error) {
      failure = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw failure;
}

test.beforeAll(async () => {
  await sidecarReady();
  mkdirSync(join(host.root, "p2p-test"), { recursive: true });
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(host.dataDir, "plugins", "board"), { recursive: true });
  const broker = keyPair("broker");
  brokerKey = broker.publicKey;
  brokerPort = await freeUdpPort();
  run(["broker", `--udp=127.0.0.1:${brokerPort}`, `--key-file=${broker.keyFile}`]);
  await host.start();
});

test.afterAll(async () => {
  ends.forEach((end) => end.kill());
  await host.stop();
  await host.cleanUp();
});

test("a device joins through the tunnel with an invite's one-time key, then reaches Mirador through it as itself alone", async ({ page, browser }) => {
  await signIn(page, host);
  const settings = await openSettings(page, "Devices");
  await settings.getByRole("button", { name: "Invite a device" }).click();
  const link = (await settings.locator(".invite-link").textContent())!;
  const code = joinCodeIn(new URL(link).hash)!;
  const invite = tunnelIn(new URL(link).hash)!;

  await test.step("with no public address, a phone's invite link points at the host's own address in the tunnel, and has no code to type, which no phone could use alone", async () => {
    const card = settings.getByRole("region", { name: "Invite" });
    await expect(card.getByRole("radio", { name: "Phone" })).toBeChecked();
    await expect(card).toContainText("The app reaches this machine from most networks");
    await expect(card.locator(".invite-code")).toHaveCount(0);
    expect(new URL(link).origin).toBe(`http://[${invite.hostAddress}]:4600`);
    expect(invite.broker).toEqual({ address: `localhost:${brokerPort}`, key: brokerKey });
  });

  const joinKeyFile = join(host.root, "p2p-test", "join.key");
  writeFileSync(joinKeyFile, invite.joinKey, { mode: 0o600 });
  const joining = await dial(joinKeyFile, invite.joinAddress, invite);
  const phone = keyPair("phone");

  await test.step("the one-time key reaches joining and the canvas server alone, and joining through the tunnel needs the device's own key", async () => {
    expect((await throughTunnel(`${joining.origin}/mirador-here`)).status).toBe(404);
    const withoutKey = await throughTunnel(`${joining.origin}/join`, { method: "POST", body: JSON.stringify({ code, name: "Phone" }) });
    expect(withoutKey.status).toBe(400);
  });

  const joined = await throughTunnel(`${joining.origin}/join`, { method: "POST", body: JSON.stringify({ code, name: "Phone", tunnelKey: phone.publicKey }) });
  expect(joined.status).toBe(200);
  const { token, tunnel } = (await joined.json()) as { token: string; tunnel: DeviceTunnel };
  expect(tunnel).toMatchObject({ hostKey: invite.hostKey, hostAddress: invite.hostAddress, port: 4600 });

  await test.step("retrying a used invite or posting a wrong code with a paired device's key says the code is wrong, not that the key is taken", async () => {
    const retried = await throughTunnel(`${joining.origin}/join`, { method: "POST", body: JSON.stringify({ code, name: "Phone", tunnelKey: phone.publicKey }) });
    expect(retried.status).toBe(403);
    expect(await retried.text()).toContain("wrong, used or expired");
    const wrongCode = await fetch(`${host.origin}/join`, { method: "POST", body: JSON.stringify({ code: "AAAA-BBBB-CCCC", name: "Probe", tunnelKey: phone.publicKey }) });
    expect(wrongCode.status).toBe(403);
    expect(await wrongCode.text()).toContain("wrong, used or expired");
  });
  joining.device.kill();

  const device = await dial(phone.keyFile, tunnel.deviceAddress, tunnel);
  const asDevice = { headers: { cookie: `${TOKEN_COOKIE}=${token}` } };

  await test.step("the device's own token works through its tunnel, the host's own token and no token do not", async () => {
    const browserToken = readFileSync(join(host.dataDir, "browser-token"), "utf8").trim();
    const register = (cookie: string | null) =>
      throughTunnel(`${device.origin}/tunnel`, { method: "POST", headers: cookie ? { cookie } : {}, body: JSON.stringify({ tunnelKey: phone.publicKey }) });
    expect((await register(`${TOKEN_COOKIE}=${token}`)).status).toBe(200);
    expect((await register(`${TOKEN_COOKIE}=${browserToken}`)).status).toBe(401);
    expect((await register(null)).status).toBe(401);
    expect((await throughTunnel(`${device.origin}/mirador-here`, asDevice)).status).toBe(200);
  });

  await test.step("Mirador opens through the tunnel, and the host lists the device as connected through it", async () => {
    const context = await browser.newContext();
    await context.addCookies([{ name: TOKEN_COOKIE, value: token, url: device.origin }]);
    const phonePage = await context.newPage();
    await phonePage.goto(device.origin);
    await expect(phonePage.getByRole("button", { name: "Settings…" })).toBeVisible();
    const phoneRow = settings.locator(".device-list li", { hasText: "Phone" });
    await expect(phoneRow).toHaveClass(/connected/);
    await expect(phoneRow.locator(".device-seen")).toHaveText(/from the peer-to-peer tunnel/);
    await context.close();
  });

  await test.step("a canvas page and a plugin's view on the device load from the host's canvas server, through the tunnel", async () => {
    expect(tunnel.canvasPort).toBe(4601);
    const hostPage = await page.context().newPage();
    await hostPage.goto(host.origin);
    await addWorkspace(hostPage, host.projectDir);
    const conversationId = await startConversation(hostPage);
    const hostsCanvas = `http://127.0.0.1:${host.port + 1}`;
    const html = `<div id="out"></div><script src="${hostsCanvas}/d3.min.js"></script><script>document.getElementById("out").textContent = "d3 " + d3.version;</script>`;
    await callCanvasTool(host, conversationId, "show", { title: "Through the tunnel", html });
    const context = await browser.newContext();
    await context.addCookies([{ name: TOKEN_COOKIE, value: token, url: device.origin }]);
    const phonePage = await context.newPage();
    await phonePage.goto(`${device.origin}/#/c/${conversationId}`);
    const canvasFrame = phonePage.locator(".canvas-panel:visible .canvas-frame.show iframe");
    const devicesCanvas = `http://127.0.0.1:${Number(new URL(device.origin).port) + 1}`;
    await expect(canvasFrame.contentFrame().locator("#out")).toHaveText(/^d3 7/);
    expect(new URL((await canvasFrame.getAttribute("src"))!).origin).toBe(devicesCanvas);
    await callCanvasTool(host, conversationId, "show_card", { title: "Card", text: "Drawn by the plugin" });
    const pluginFrame = phonePage.locator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");
    await expect(pluginFrame.contentFrame().locator("#text")).toHaveText("Drawn by the plugin (pressed 0 times)");
    expect(new URL((await pluginFrame.getAttribute("src"))!).origin).toBe(devicesCanvas);
    await context.close();
    await hostPage.close();
  });

  await test.step("a device that joined over the network takes its place in the tunnel with its token, and no other device's token works through it", async () => {
    await settings.getByRole("button", { name: "Invite a device" }).click();
    const card = settings.getByRole("region", { name: "Invite" });
    await card.getByRole("radio", { name: "Browser" }).check();
    await expect(card.getByRole("alert"), "browsers need an address").toContainText("Browsers need an address");
    const laptopCode = (await settings.locator(".invite-code").textContent())!;
    expect(laptopCode).not.toBe(code);
    const overNetwork = await fetch(`${host.origin}/join`, { method: "POST", body: JSON.stringify({ code: laptopCode, name: "Laptop" }) });
    const { token: laptopToken } = (await overNetwork.json()) as { token: string };
    const laptop = keyPair("laptop");
    const asLaptop = { cookie: `${TOKEN_COOKIE}=${laptopToken}` };
    const registered = await fetch(`${host.origin}/tunnel`, { method: "POST", headers: asLaptop, body: JSON.stringify({ tunnelKey: laptop.publicKey }) });
    expect(registered.status).toBe(200);
    const laptopTunnel = (await registered.json()) as DeviceTunnel;
    expect(laptopTunnel.deviceAddress).not.toBe(tunnel.deviceAddress);
    const laptopEnd = await dial(laptop.keyFile, laptopTunnel.deviceAddress, laptopTunnel);
    const registerThroughLaptop = (cookie: string) =>
      throughTunnel(`${laptopEnd.origin}/tunnel`, { method: "POST", headers: { cookie }, body: JSON.stringify({ tunnelKey: laptop.publicKey }) });
    expect((await registerThroughLaptop(asLaptop.cookie)).status).toBe(200);
    expect((await registerThroughLaptop(`${TOKEN_COOKIE}=${token}`)).status).toBe(401);
    const stolenKey = await throughTunnel(`${device.origin}/tunnel`, { method: "POST", ...asDevice, body: JSON.stringify({ tunnelKey: laptop.publicKey }) });
    expect(stolenKey.status).toBe(409);
  });

  await test.step("once revoked, the device reaches nothing through the tunnel, which only tells it, whatever it asks, that it is signed out", async () => {
    const phoneRow = settings.locator(".device-list li", { hasText: "Phone" });
    await phoneRow.getByRole("button", { name: "Revoke Phone" }).click();
    await phoneRow.getByRole("button", { name: "Revoke Phone" }).click();
    await expect(phoneRow).toHaveCount(0);
    const answerTo = (path: string) =>
      fetch(`${device.origin}${path}`, { ...asDevice, signal: AbortSignal.timeout(5000) }).then(
        async (response) => `${response.status} ${await response.text()}`,
        () => "no answer",
      );
    await expect.poll(() => Promise.all(["/mirador-here", "/api/rooms", "/"].map(answerTo))).toEqual(["401 unauthorized", "401 unauthorized", "401 unauthorized"]);
    const canvasAnswers = await fetch(`http://127.0.0.1:${Number(new URL(device.origin).port) + 1}/d3.min.js`, { signal: AbortSignal.timeout(5000) }).then(
      (response) => `${response.status}`,
      () => "no answer",
    );
    expect(canvasAnswers).not.toBe("200");
  });
});

test("another computer running Mirador joins through the tunnel with a peer-to-peer invite link, and opens this one in its window", async ({ page, browser }) => {
  const peer = new TestHost({ environment: () => ({ MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: `localhost:${brokerPort}`, MIRADOR_P2P_BROKER_KEY: brokerKey }) });
  await peer.start();
  const peerContext = await browser.newContext();
  const peerPage = await peerContext.newPage();
  try {
    await signIn(page, host);
    const settings = await openSettings(page, "Devices");
    await settings.getByRole("button", { name: "Invite a device" }).click();
    const invite = settings.getByRole("region", { name: "Invite" });
    await invite.getByRole("radio", { name: "Another computer" }).check();
    const link = (await invite.locator(".invite-link").textContent())!;
    expect(link).toMatch(/^https:\/\/mirador\.sodre90\.com\/open\/#join\/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}\?tunnel=/);

    await signIn(peerPage, peer);
    await peerPage.getByRole("button", { name: "Machines…" }).click();
    const machines = peerPage.getByRole("dialog", { name: "Machines" });
    await machines.getByLabel("Name").fill("Studio");
    await machines.getByLabel("Address or invite link").fill(link);
    await machines.getByRole("button", { name: "Add and join" }).click();

    const row = machines.locator(".machine-list li", { hasText: "Studio" });
    await expect(row).toBeVisible({ timeout: 25_000 });
    await expect(row.locator(".machine-origin")).toHaveText("peer to peer");
    await expect(row.locator(".machine-not-joined")).toHaveCount(0);
    await expect(invite).toContainText(/Mirador on .+ joined/);

    await row.getByRole("button", { name: "Open" }).click();
    const frame = peerPage.frameLocator('iframe.machine-frame[title="Studio"]');
    await expect(frame.getByRole("button", { name: "Settings…" })).toBeVisible({ timeout: 20_000 });
  } finally {
    await peerContext.close();
    await peer.stop();
    await peer.cleanUp();
  }
});

test("with an address of its own as well, phone and computer invites join peer to peer, and a browser's at the address", async ({ page }) => {
  const addressed = new TestHost({
    environment: () => ({
      MIRADOR_P2P_BINARY: binary,
      MIRADOR_P2P_BROKER: `localhost:${brokerPort}`,
      MIRADOR_P2P_BROKER_KEY: brokerKey,
      MIRADOR_PUBLIC_ORIGIN: "https://mirador.example.ts.net",
      MIRADOR_PUBLIC_CANVAS_ORIGIN: "https://mirador.example.ts.net:4601",
    }),
  });
  await addressed.start();
  try {
    await signIn(page, addressed);
    const settings = await openSettings(page, "Devices");
    await settings.getByRole("button", { name: "Invite a device" }).click();
    const invite = settings.getByRole("region", { name: "Invite" });
    const link = invite.locator(".invite-link");
    const joins = invite.getByRole("radiogroup", { name: "What joins" });

    await expect(joins.getByRole("radio", { name: "Phone" })).toBeChecked();
    await expect(invite).toContainText("from most networks, over mobile data or another Wi-Fi, with no VPN");
    await expect(invite).toContainText("Scan with the Mirador app");
    await expect(link).toBeHidden();
    await invite.getByText("Show the link").click();
    await expect(link).toBeVisible();
    await expect(link).toHaveText(/^http:\/\/\[fd/);
    const tunnel = tunnelIn(new URL((await link.textContent())!).hash)!;
    expect(new URL((await link.textContent())!).origin).toBe(`http://[${tunnel.hostAddress}]:4600`);

    await joins.getByRole("radio", { name: "Another computer" }).check();
    await expect(link).toHaveText(/^https:\/\/mirador\.sodre90\.com\/open\/#join\//);
    await expect(link).toBeVisible();
    await expect(invite).toContainText("Open Machines… in the other computer's Mirador and paste this link.");

    await joins.getByRole("radio", { name: "Browser" }).check();
    await expect(link).toHaveText(/^https:\/\/mirador\.example\.ts\.net\//);
    await expect(link).toBeVisible();
    expect(tunnelIn(new URL((await link.textContent())!).hash)).toBeNull();
    await expect(invite).toContainText("The browser has to reach mirador.example.ts.net");
    await expect(invite.locator(".invite-code")).toBeVisible();
  } finally {
    await addressed.stop();
    await addressed.cleanUp();
  }
});

/** As the phone app reads the tunnel in an invite. */
const readOneCharacterAByte = (link: string): { name: string } => JSON.parse(atob(/tunnel=([\w-]+)$/.exec(link)![1]!.replace(/-/g, "+").replace(/_/g, "/")));

test("a phone's and a computer's invite give a machine name with accents as Settings has it", async ({ page }) => {
  const named = new TestHost({ environment: () => ({ MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: `localhost:${brokerPort}`, MIRADOR_P2P_BROKER_KEY: brokerKey }) });
  await named.start();
  try {
    await signIn(page, named);
    const machineName = (settings: Locator) => settings.locator("input.machine-name");
    const opened = await openSettings(page, "Devices");
    await machineName(opened).fill("Zoë’s Műhely");
    await machineName(opened).press("Enter");
    await page.reload();
    const settings = await openSettings(page, "Devices");
    await expect(machineName(settings)).toHaveValue("Zoë’s Műhely");

    await settings.getByRole("button", { name: "Invite a device" }).click();
    const invite = settings.getByRole("region", { name: "Invite" });
    const link = invite.locator(".invite-link");
    const phoneLink = (await link.textContent())!;
    expect(readOneCharacterAByte(phoneLink).name).toBe("Zoë’s Műhely");
    expect(tunnelIn(new URL(phoneLink).hash)!.name).toBe("Zoë’s Műhely");

    await invite.getByRole("radio", { name: "Another computer" }).check();
    await expect(link).toHaveText(/^https:\/\/mirador\.sodre90\.com\/open\/#join\//);
    expect(readOneCharacterAByte((await link.textContent())!).name).toBe("Zoë’s Műhely");
  } finally {
    await named.stop();
    await named.cleanUp();
  }
});

test("when the broker doesn't answer, an invite offers no tunnel, and Settings says why", async ({ page }) => {
  const nobodyAnswers = await freeUdpPort();
  const unanswered = new TestHost({ environment: () => ({ MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: `localhost:${nobodyAnswers}`, MIRADOR_P2P_BROKER_KEY: brokerKey }) });
  await unanswered.start();
  try {
    await signIn(page, unanswered);
    const settings = await openSettings(page, "Devices");
    await settings.getByRole("button", { name: "Invite a device" }).click();
    const invite = settings.getByRole("region", { name: "Invite" });
    const why = "Peer to peer can't reach its server, so invites don't offer it. A firewall or this network may be blocking UDP.";
    await expect(invite.getByRole("alert"), "with no tunnel and no address, the invite reaches no one").toContainText("No other device can reach this Mirador");
    await expect(settings.locator(".peer-to-peer-problem"), "once the broker has been silent a while").toHaveText(why, { timeout: 25_000 });
    await expect(settings.locator(".peer-to-peer-status")).toHaveText("Not working");
    await expect(invite, "the invite for a phone says so too").toContainText(why);
  } finally {
    await unanswered.stop();
    await unanswered.cleanUp();
  }
});
