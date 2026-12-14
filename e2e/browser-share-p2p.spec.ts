import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, normalize } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, canvasPageLoadingLibrariesFrom, createProfile, nameOwnProfile, openCanvasMore, openSettings, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { freePorts, freeUdpPort } from "./free-ports.ts";
import { sidecarProgram, sidecarReady } from "./p2p-sidecar.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const binary = sidecarProgram ?? "";
let brokerPort = 0;
let relayPort = 0;
let firstRelayedPort = 0;
let signalPort = 0;
let sitePort = 0;
let brokerKey = "";
const signal = () => `ws://127.0.0.1:${signalPort}/signal`;
const siteOrigin = () => `http://127.0.0.1:${sitePort}`;

/** The owner's machine, with no address on the network: browsers read its shares peer to peer alone, on the website's page. */
const owners = new TestHost({
  fakePrograms: true,
  environment: () => ({
    MIRADOR_P2P_BINARY: binary,
    MIRADOR_P2P_BROKER: `127.0.0.1:${brokerPort}`,
    MIRADOR_P2P_BROKER_KEY: brokerKey,
    MIRADOR_P2P_SIGNAL: signal(),
    MIRADOR_P2P_SHARE_ORIGIN: siteOrigin(),
    MIRADOR_P2P_BROWSER_IPS: "127.0.0.1",
  }),
});
let broker: ChildProcess | undefined;
let site: Server | undefined;

test.describe.configure({ mode: "serial" });
test.skip(!sidecarProgram, `no mirador-p2p release is pinned for ${process.platform}-${process.arch}`);
test.skip(process.platform === "win32", "browsers read peer to peer from a Mirador on macOS or Linux");
// The sidecar and the browser meet on this machine's loopback, which Chrome leaves out of WebRTC unless told.
test.use({ launchOptions: { args: ["--disable-audio-output", "--allow-loopback-in-peer-connection"] } });

const CONTENT_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

/** Serves the built website as GitHub Pages does: a folder's index.html for the folder. */
function serveSite(folder: string, port: number) {
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url ?? "/", "http://site").pathname)).replace(/^(\.\.[/\\])+/, "");
    const file = join(folder, path.endsWith("/") ? `${path}index.html` : path);
    if (!file.startsWith(folder) || !existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end("not found");
    response.writeHead(200, { "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream", "Access-Control-Allow-Origin": "*" }).end(readFileSync(file));
  });
  return new Promise<Server>((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

test.beforeAll(async () => {
  await sidecarReady();
  const folder = join(owners.root, "p2p-test");
  mkdirSync(folder, { recursive: true });
  const [privateKey, publicKey] = spawnSync(binary, ["keygen"], { encoding: "utf8" }).stdout.trim().split("\n");
  writeFileSync(join(folder, "broker.key"), privateKey!, { mode: 0o600 });
  brokerKey = publicKey!;
  brokerPort = await freeUdpPort();
  relayPort = await freeUdpPort();
  firstRelayedPort = await freeUdpPort();
  signalPort = await freePorts(1);
  sitePort = await freePorts(1);
  const relaying = ["--relay=127.0.0.1", `--relay-port=${relayPort}`, `--relay-ports=${firstRelayedPort}-${firstRelayedPort + 29}`, "--relay-loopback"];
  broker = spawn(binary, ["broker", `--udp=127.0.0.1:${brokerPort}`, `--key-file=${join(folder, "broker.key")}`, `--signal=127.0.0.1:${signalPort}`, ...relaying], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, RUST_LOG: "warn" },
  });
  const built = join(folder, "site");
  const building = spawnSync("bun", ["scripts/build-site.ts", built], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, SHARE_SIGNAL: signal(), SHARE_ICE_SERVERS: `stun:127.0.0.1:${brokerPort}` },
    encoding: "utf8",
  });
  if (building.status !== 0) throw new Error(`Building the website failed:\n${building.stderr}`);
  site = await serveSite(built, sitePort);
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(join(owners.root, "builder-prompts"), "");
  await owners.start();
});

test.afterAll(async () => {
  await owners.stop();
  broker?.kill();
  site?.close();
  await owners.cleanUp();
});

const sharedBadge = (page: Page) => page.locator(".chat-header:visible .shared-badge");
const shareDialog = (page: Page) => page.getByRole("dialog", { name: "Share this conversation" });
const browserLinkIn = (dialog: Locator) => dialog.getByRole("tabpanel", { name: "In a browser" });

/**
 * Puts every address either end offers for WebRTC nowhere, as two networks behind strict NATs with no relay between them
 * are to each other: the host answers through the broker, and then no path is found.
 */
function noWayBetweenNetworks() {
  const nowhere = (sdp: string) => sdp.replace(/^(a=candidate:\S+ \d+ udp \d+ )\S+/gim, "$1192.0.2.1");
  const local = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, "localDescription")!;
  Object.defineProperty(RTCPeerConnection.prototype, "localDescription", {
    get(this: RTCPeerConnection) {
      const described = local.get!.call(this) as RTCSessionDescription | null;
      return described && { type: described.type, sdp: nowhere(described.sdp) };
    },
  });
  const setRemote = RTCPeerConnection.prototype.setRemoteDescription as (this: RTCPeerConnection, described: RTCSessionDescriptionInit) => Promise<void>;
  RTCPeerConnection.prototype.setRemoteDescription = function (this: RTCPeerConnection, described: RTCSessionDescriptionInit) {
    return setRemote.call(this, { type: described.type, sdp: nowhere(described.sdp ?? "") });
  };
}

/** Leaves WebRTC no candidates but the broker relay's, as a network whose strict NAT lets the owner's datagrams reach it no other way. */
function onlyThroughTheRelay() {
  const Direct = RTCPeerConnection;
  globalThis.RTCPeerConnection = class extends Direct {
    constructor(configuration?: RTCConfiguration) {
      super({ ...configuration, iceTransportPolicy: "relay" });
    }
  };
}

async function askToRead(reader: Page, name: string) {
  await reader.getByLabel("Your name").fill(name);
  await reader.getByRole("button", { name: "Ask to read" }).click();
  const shown = reader.getByRole("status", { name: "Waiting to be let in" }).locator(".join-number");
  await expect(shown).toHaveText(/^\d{3} \d{3}$/);
  return (await shown.textContent())!;
}

test("someone without Mirador reads a shared conversation live on the website's page, peer to peer, once the owner types the number it shows", async ({ page, browser }) => {
  await signIn(page, owners);
  await nameOwnProfile(page, "Ann");
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(owners.root, "builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, owners.projectDir, "Builder · opencode");
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, peer.");
  await waitForTurnToEnd(page);

  await test.step("Settings choose the way links for browsers go, peer to peer by default", async () => {
    const settings = await openSettings(page, "Devices");
    await expect(settings.getByLabel("Links for browsers")).toHaveValue("peer-to-peer");
    await settings.getByRole("button", { name: "Close" }).click();
  });

  const link = await test.step("with no address, the share dialog gives a link to the website's page, which reaches this Mirador peer to peer", async () => {
    await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, peer." }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
    await shareDialog(page).getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
    await shareDialog(page).getByRole("button", { name: "Share & copy link" }).click();
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    await sharedBadge(page).click();
    const browsers = browserLinkIn(shareDialog(page));
    await expect(browsers.locator("code")).toHaveText(new RegExp(`^${siteOrigin().replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    await expect(browsers).toContainText("Encrypted end to end, from this Mirador to the browser.");
    await expect(browsers.locator('[data-hint*="share.getmirador.app"]')).toHaveCount(1);
    const text = (await browsers.locator("code").textContent())!;
    await shareDialog(page).getByRole("button", { name: "Close" }).click();
    return text;
  });

  const readersBrowser = await browser.newContext();
  const reader = await readersBrowser.newPage();
  const prompt = page.getByRole("alertdialog", { name: "Bea asks to read in a browser" });
  const shared = reader.locator(".shared-conversation");

  await test.step("the owner types the number the browser shows, and it reads the conversation, read only", async () => {
    await reader.goto(link);
    const number = await askToRead(reader, "Bea");
    await expect(prompt).toContainText("From 127.0.0.1");
    await prompt.getByLabel("Number").fill(number);
    await prompt.getByRole("button", { name: "Let in" }).click();
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, peer."]);
    await expect(shared.getByText("Read only")).toBeVisible();
    await expect(shared).not.toContainText(owners.projectDir);
  });

  await test.step("it follows the next turn as it comes, and loaded again it reads at once", async () => {
    await expect(sharedBadge(page)).toHaveText("Shared · 1 reader");
    await sendMessage(page, "SAY Second reply.");
    await expect(shared.locator(".message.agent").last()).toHaveText("Second reply.");
    await reader.reload();
    await expect(shared.locator(".message.agent")).toHaveText(["Hello, peer.", "Second reply."]);
    await expect(prompt).toHaveCount(0);
  });

  await test.step("a canvas page loading d3 and three from this machine's own canvas server draws in the browser too, from the website's copy, and again once loaded anew", async () => {
    await sendMessage(page, canvasPageLoadingLibrariesFrom(`http://127.0.0.1:${owners.port + 1}`));
    const drawn = reader.frameLocator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(drawn.locator("#chart")).toHaveText(/^d3 \d/);
    await expect(drawn.locator("#scene")).toHaveText(/^three \d+/);
    await reader.reload();
    await expect(drawn.locator("#chart")).toHaveText(/^d3 \d/);
    await expect(drawn.locator("#scene")).toHaveText(/^three \d+/);
  });

  await test.step("the owner stops sharing it: the browser hears so at once, and loaded again it finds nobody answering for it", async () => {
    await sharedBadge(page).click();
    await shareDialog(page).getByRole("button", { name: "Stop sharing" }).click();
    await shareDialog(page).locator(".share-stop-confirm").click();
    await expect(shareDialog(page)).toBeHidden();
    await expect(reader.getByRole("alert")).toHaveText("You can't read this any more: it isn't shared now, or the person who shared it stopped you reading it.");
    await expect(shared).toHaveCount(0);
    await reader.reload();
    await expect(reader.getByRole("status")).toContainText("The Mirador that shares this doesn't answer");
  });
  await readersBrowser.close();

  await test.step("the owner shares the canvas page alone: a browser reads it peer to peer on the website's page, its libraries from the website's copy, and none of the conversation", async () => {
    await (await openCanvasMore(page)).getByRole("menuitem", { name: "Share page…" }).click();
    const sharing = page.getByRole("dialog", { name: "Share this page" });
    await sharing.getByLabel("Readable for").selectOption({ label: "Until you stop sharing" });
    await sharing.getByRole("button", { name: "Share & copy link" }).click();
    const shown = browserLinkIn(sharing).locator("code");
    await expect(shown).toHaveText(new RegExp(`^${siteOrigin().replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}$`));
    const pageLink = (await shown.textContent())!;
    await sharing.getByRole("button", { name: "Close" }).click();

    const pageReadersBrowser = await browser.newContext();
    const pageReader = await pageReadersBrowser.newPage();
    await pageReader.goto(pageLink);
    const number = await askToRead(pageReader, "Bea");
    await prompt.getByLabel("Number").fill(number);
    await prompt.getByRole("button", { name: "Let in" }).click();
    const drawn = pageReader.frameLocator(".shared-page .canvas-frame.show iframe");
    await expect(drawn.locator("#chart")).toHaveText(/^d3 \d/);
    await expect(drawn.locator("#scene")).toHaveText(/^three \d+/);
    await expect(pageReader.getByText("Read only")).toBeVisible();
    for (const conversationsOwn of ["Hello, peer.", "Second reply.", owners.projectDir]) await expect(pageReader.locator("body")).not.toContainText(conversationsOwn);
    await pageReadersBrowser.close();

    await page.locator(".canvas-panel:visible .canvas-shared-badge").click();
    const pageShare = page.getByRole("dialog", { name: "Share this page" });
    const pageBrowsers = browserLinkIn(pageShare);
    await pageBrowsers.getByLabel("Access").selectOption("open-link");
    await expect(pageBrowsers.locator("code")).toHaveText(new RegExp(`^${siteOrigin().replace(/[.]/g, "\\.")}/share/#k=[A-Za-z0-9_-]{43}&s=[A-Za-z0-9_-]{43}$`));
    const openPageLink = (await pageBrowsers.locator("code").textContent())!;
    await pageShare.getByRole("button", { name: "Close" }).click();

    const openContext = await browser.newContext();
    const openReader = await openContext.newPage();
    await openReader.goto(openPageLink);
    await expect(openReader.frameLocator(".shared-page .canvas-frame.show iframe").locator("#chart")).toHaveText(/^d3 \d/);
    await expect(openReader.getByLabel("Your name")).toHaveCount(0);
    await openContext.close();
  });
});

test("a browser whose network finds no way to the owner's says so, and how to read it anyway", async ({ page, browser }) => {
  await signIn(page, owners);
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, peer." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  await shareDialog(page).getByRole("button", { name: "Share & copy link" }).click();
  const link = (await browserLinkIn(shareDialog(page)).locator("code").textContent())!;
  await shareDialog(page).getByRole("button", { name: "Close" }).click();

  const pathless = await browser.newContext();
  await pathless.addInitScript(noWayBetweenNetworks);
  const reader = await pathless.newPage();
  await reader.goto(link);
  await expect(reader.getByRole("status")).toContainText("the two networks find no way to each other. Try another network, such as mobile data", { timeout: 90_000 });
  await expect(reader.getByLabel("Your name")).toHaveCount(0);
  await pathless.close();
});

test("a browser whose network reaches the owner's only through the broker's relay reads through it, still end to end encrypted", async ({ page, browser }) => {
  await signIn(page, owners);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, relay.");
  await waitForTurnToEnd(page);
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, relay." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  await shareDialog(page).getByRole("button", { name: "Share & copy link" }).click();
  const link = (await browserLinkIn(shareDialog(page)).locator("code").textContent())!;
  await shareDialog(page).getByRole("button", { name: "Close" }).click();

  const relayed = await browser.newContext();
  await relayed.addInitScript(onlyThroughTheRelay);
  const reader = await relayed.newPage();
  await reader.goto(link);
  const number = await askToRead(reader, "Dan");
  const prompt = page.getByRole("alertdialog", { name: "Dan asks to read in a browser" });
  await prompt.getByLabel("Number").fill(number);
  await prompt.getByRole("button", { name: "Let in" }).click();
  await expect(reader.locator(".shared-conversation .message.agent")).toHaveText(["Hello, relay."]);
  await relayed.close();
});

test("a browser let in reads on, peer to peer, in the room the share becomes, loaded again too, through the broker", async ({ page, browser }) => {
  await signIn(page, owners);
  await startConversation(page, { withModels: false });
  await sendMessage(page, "SAY Hello, room.");
  await waitForTurnToEnd(page);
  await page.locator(".sidebar .conversation-title", { hasText: "SAY Hello, room." }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
  await shareDialog(page).getByRole("button", { name: "Share & copy link" }).click();
  const link = (await browserLinkIn(shareDialog(page)).locator("code").textContent())!;
  await shareDialog(page).getByRole("button", { name: "Close" }).click();

  const readersBrowser = await browser.newContext();
  const reader = await readersBrowser.newPage();
  await reader.goto(link);
  const number = await askToRead(reader, "Cleo");
  const prompt = page.getByRole("alertdialog", { name: "Cleo asks to read in a browser" });
  await prompt.getByLabel("Number").fill(number);
  await prompt.getByRole("button", { name: "Let in" }).click();
  await expect(reader.locator(".shared-conversation .message.agent")).toHaveText(["Hello, room."]);

  await sharedBadge(page).click();
  await shareDialog(page).getByRole("button", { name: "Turn into a room…" }).click();
  await page.getByRole("dialog", { name: "Turn into a room" }).getByRole("button", { name: "Turn into a room", exact: true }).click();
  const composer = page.getByRole("textbox", { name: /^Write in .*, @ tags an agent…$/ });
  await composer.fill("Welcome to the room.");
  await composer.press("Enter");
  const roomTimeline = reader.locator(".room-timeline");
  await expect(roomTimeline).toContainText("Welcome to the room.");
  await reader.reload();
  await expect(roomTimeline).toContainText("Welcome to the room.");
  await expect(reader.locator(".room-reads-only")).toHaveText("Read only");
  await readersBrowser.close();
});
