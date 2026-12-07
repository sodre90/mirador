import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { machineAddress, roomInviteLink } from "../shared/machines.ts";
import { addWorkspace, copiedInvite, createProfile, createRoom, expectPopoverFits, inviteIntoRoom, joinRoom, nameOwnProfile, openInviteDialog, openRoomSettings, openSettings, reloadFromRestartedHost, roomCard, sendMessage, signIn, startConversation, untilPagePainted, waitForTurnToEnd } from "./helpers.ts";
import { freeUdpPort } from "./free-ports.ts";
import { sidecarProgram, sidecarReady } from "./p2p-sidecar.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const binary = sidecarProgram ?? "";

let brokerPort = 0;
let brokerKey = "";
const peerToPeer = () => ({ MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: `localhost:${brokerPort}`, MIRADOR_P2P_BROKER_KEY: brokerKey });
/** The owner's machine, which other machines reach at no address: only through its peer-to-peer tunnel. */
const owners = new TestHost({ fakePrograms: true, environment: peerToPeer });
/** A machine reached both ways, through its tunnel and at an address of its own, whose Settings pick the way its room invites connect. */
const reachedBothWaysHost = "ann-workstation.tailnet.example.invalid";
const reachedBothWaysOrigin = `https://${reachedBothWaysHost}`;
const reachedBothWays = new TestHost({
  environment: () => ({ ...peerToPeer(), MIRADOR_PUBLIC_ORIGIN: reachedBothWaysOrigin, MIRADOR_PUBLIC_CANVAS_ORIGIN: `${reachedBothWaysOrigin}:8443` }),
});
/** The invited person's own Mirador, which dials the owner's tunnel itself. */
const visitors = new TestHost({ environment: peerToPeer });
/** Two more people's own Miradors, which come through the tunnel with one invite for several people. */
const eves = new TestHost({ environment: peerToPeer });
const finns = new TestHost({ environment: peerToPeer });
let broker: ChildProcess | undefined;
/** The link the person joined with first, which is used up from then on. */
let usedLink = "";

test.describe.configure({ mode: "serial" });
test.skip(!sidecarProgram, `no mirador-p2p release is pinned for ${process.platform}-${process.arch}`);

test.beforeAll(async () => {
  await sidecarReady();
  const folder = join(owners.root, "p2p-test");
  mkdirSync(folder, { recursive: true });
  const [privateKey, publicKey] = spawnSync(binary, ["keygen"], { encoding: "utf8" }).stdout.trim().split("\n");
  writeFileSync(join(folder, "broker.key"), privateKey!, { mode: 0o600 });
  brokerKey = publicKey!;
  brokerPort = await freeUdpPort();
  broker = spawn(binary, ["broker", `--udp=127.0.0.1:${brokerPort}`, `--key-file=${join(folder, "broker.key")}`], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, RUST_LOG: "warn" } });
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  writeFileSync(join(owners.root, "builder-prompts"), "");
  await Promise.all([owners.start(), visitors.start(), reachedBothWays.start(), eves.start(), finns.start()]);
});

test.afterAll(async () => {
  await Promise.all([owners.stop(), visitors.stop(), reachedBothWays.stop(), eves.stop(), finns.stop()]);
  broker?.kill();
  await Promise.all([owners.cleanUp(), visitors.cleanUp(), reachedBothWays.cleanUp(), eves.cleanUp(), finns.cleanUp()]);
});

const outOfRooms = "Its owner signed this computer out of their rooms there. Ask them for a new invite, and paste it here.";

async function removeDoraFromGarden(page: Page) {
  const dialog = await openRoomSettings(page, "Garden");
  await dialog.getByRole("button", { name: "Remove Dora" }).click();
  await dialog.getByRole("button", { name: "Confirm: Remove Dora" }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

/** The pids of the visitor's dials into machines' tunnels, by the files its host writes beside their keys. */
function visitorsDials() {
  const folder = join(visitors.dataDir, "machine-tunnels");
  return readdirSync(folder)
    .filter((file) => file.endsWith(".pid") && !file.startsWith("join-"))
    .map((file) => (JSON.parse(readFileSync(join(folder, file), "utf8")) as { pid: number }).pid);
}

/** The dial's whole command line, as ps shows it. */
const commandOf = (pid: number) => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a room invite's one link, made before the owner's machine restarted and pasted under Machines after it, joins the machine through its tunnel and opens the room, which comes back after a restart", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const roomMessages = page.locator(".room-timeline .room-entry .message");
  await signIn(page, owners);
  await nameOwnProfile(page, "Ann");
  const machineName = await openSettings(page, "Devices");
  await machineName.locator("input.machine-name").fill("Ann's Mac");
  await machineName.locator("input.machine-name").press("Enter");
  await machineName.getByRole("button", { name: "Close" }).click();
  const profiles = await createProfile(page, "Builder", `OPENCODE_FAKE_ACP_PROMPTS=${join(owners.root, "builder-prompts")}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, owners.projectDir, "Builder · opencode");

  const link = await test.step("the owner makes a room and an invite, whose one link reaches the machine through its tunnel", async () => {
    await createRoom(page, "Garden", ["Builder"]);
    const dialog = await openInviteDialog(page, "Garden");
    await expect(dialog.getByRole("radio", { name: "Member" })).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Copy invite" })).toBeEnabled();
    await expect(dialog.getByRole("combobox", { name: "Connect" })).toHaveCount(0);
    const shown = await copiedInvite(dialog);
    expect(shown).toMatch(/^https:\/\/getmirador\.app\/open\/#room-invite\/ROOM-[\w-]+\?tunnel=[\w-]+$/);
    const parsed = machineAddress(shown)!;
    expect(parsed.forRoom).toBe(true);
    expect(parsed.tunnel).toMatchObject({ name: "Ann's Mac", port: 4600, broker: { address: `localhost:${brokerPort}`, key: brokerKey } });
    expect(parsed.origin).toBe(`http://[${parsed.tunnel!.hostAddress}]:4600`);
    expect(parsed.authorityFingerprint).toBeNull();
    await dialog.getByRole("button", { name: "Done" }).click();
    return shown;
  });
  usedLink = link;

  await test.step("the owner's machine restarts before the person uses the link, which still reaches it", async () => {
    await owners.restart();
    await reloadFromRestartedHost(page);
  });

  const visitor = await browser.newPage();
  await signIn(visitor, visitors);
  await nameOwnProfile(visitor, "Dora");
  const frame = visitor.frameLocator('iframe[title="Ann\'s Mac"]');
  const composer = frame.getByRole("textbox", { name: "Write in Garden, @ tags an agent…" });

  await test.step("a link with a wrong code says so through the tunnel and adds nothing, so the person can paste the right one after it", async () => {
    await visitor.getByRole("button", { name: "Machines…" }).click();
    const machines = visitor.getByRole("dialog", { name: "Machines" });
    const code = machineAddress(link)!.joinCode!;
    const wrongLink = link.replace(code, `${code.slice(0, -1)}${code.endsWith("A") ? "B" : "A"}`);
    await machines.getByLabel("Address or invite link").fill(wrongLink);
    await machines.getByRole("button", { name: "Add and join" }).click();
    await expect(visitor.locator(".notice", { hasText: "This invite code is wrong, used or expired. Ask for a new one." })).toBeVisible({ timeout: 60_000 });
    await expect(machines.locator(".machine-list li", { hasText: "Ann's Mac" })).toHaveCount(0);
    await expect(machines.getByLabel("Address or invite link")).toHaveValue(wrongLink);
    await expect(machines.getByText("This machine is already in the list.")).toHaveCount(0);
    await machines.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the person pastes the link under Machines, with no name or address to give, and is in the room", async () => {
    await visitor.getByRole("button", { name: "Machines…" }).click();
    const machines = visitor.getByRole("dialog", { name: "Machines" });
    await machines.getByLabel("Address or invite link").fill(link);
    await expect(machines.getByLabel("Name")).toHaveAttribute("placeholder", "Ann's Mac");
    await machines.getByRole("button", { name: "Add and join" }).click();
    await expect(machines).toHaveCount(0, { timeout: 60_000 });
    await expect(visitor.getByRole("region", { name: /room, on Ann's Mac$/ })).toBeVisible();
    await expect(visitor.locator('iframe[title="Ann\'s Mac"]')).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible();
  });

  await test.step("a message the person writes, the owner reads with their name", async () => {
    await composer.fill("Hello through the tunnel");
    await composer.press("Enter");
    await expect(roomMessages).toHaveText(["Hello through the tunnel"]);
    await expect(page.locator(".room-timeline .room-entry .author")).toContainText(["Dora"]);
    await expect(frame.locator(".room-timeline .room-entry .message")).toHaveText(["Hello through the tunnel"]);
  });

  await test.step("the owner sees the person's Mirador among the devices, in rooms only", async () => {
    const settings = await openSettings(page, "Devices");
    await expect(settings.locator(".device-list li", { hasText: "Mirador on " }).locator(".device-person")).toHaveText("Dora, in rooms only");
    await settings.getByRole("button", { name: "Close" }).click();
  });

  const [dialBefore] = visitorsDials();
  expect(dialBefore).toBeDefined();

  const dialsFromSockets = process.platform !== "win32";
  await test.step("the person's Mirador reaches the machine through sockets in a folder only its account can enter, at no port of the loopback", async () => {
    if (!dialsFromSockets) return;
    const forwards = commandOf(dialBefore!).match(/--forward=\S+/g) ?? [];
    const socketFolder = join(visitors.dataDir, "machine-tunnels");
    expect(forwards).toHaveLength(2);
    forwards.forEach((forward) => expect(forward.startsWith(`--forward=unix:${socketFolder}/d`)).toBe(true));
    const [socketsOfDial] = readdirSync(socketFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    expect(statSync(join(socketFolder, socketsOfDial!.name)).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(socketFolder, socketsOfDial!.name)).sort()).toEqual(["c", "w"]);
  });

  await test.step("killed and started again, the person's Mirador stops the dial it left behind and reaches the room through a new one", async () => {
    await visitors.kill();
    await visitors.start();
    await expect.poll(() => isRunning(dialBefore!), { timeout: 15_000 }).toBe(false);
    await expect.poll(visitorsDials).toHaveLength(1);
    expect(visitorsDials()).not.toContain(dialBefore);
    await reloadFromRestartedHost(visitor);
    await expect(frame.locator(".room-timeline .room-entry .message")).toHaveText(["Hello through the tunnel"], { timeout: 60_000 });
    await composer.fill("Back after a restart");
    await composer.press("Enter");
    await expect(roomMessages).toHaveText(["Hello through the tunnel", "Back after a restart"]);
  });

  await test.step("with the owner's machine restarted, the person's Mirador reaches the room through the same tunnel again", async () => {
    await owners.restart();
    await reloadFromRestartedHost(page);
    await reloadFromRestartedHost(visitor);
    await expect(frame.locator(".room-timeline .room-entry .message")).toHaveText(["Hello through the tunnel", "Back after a restart"], { timeout: 60_000 });
    await composer.fill("And after the owner's restart");
    await composer.press("Enter");
    await roomCard(page, "Garden").click();
    await expect(roomMessages).toHaveText(["Hello through the tunnel", "Back after a restart", "And after the owner's restart"]);
  });

  await test.step("a shared conversation's canvas page draws with d3, mermaid and three for the remote reader through the tunnel", async () => {
    await startConversation(page, { withModels: false });
    const canvasOrigin = `http://127.0.0.1:${owners.port + 1}`;
    const html = [
      `<p id="d3">no d3</p><p id="three">no three</p>`,
      `<pre class="mermaid">graph LR; A-->B</pre>`,
      `<script src="${canvasOrigin}/d3.min.js"></script>`,
      `<script>document.getElementById("d3").textContent = "d3 " + d3.version;</script>`,
      `<script src="${canvasOrigin}/mermaid.min.js"></script>`,
      `<script>mermaid.initialize({ startOnLoad: true });</script>`,
      `<script type="module">import * as THREE from "three"; document.getElementById("three").textContent = "three " + THREE.REVISION;</script>`,
    ].join("");
    await sendMessage(page, `CANVAS show ${JSON.stringify({ title: "Tunnel chart", html })}`);
    await waitForTurnToEnd(page);
    await page.locator(".sidebar .conversation-title").first().click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Share conversation…" }).click();
    const sharing = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(sharing).toBeVisible();
    // The dialog opens over the sandboxed canvas iframe in its own process; let the page paint it before clicking.
    await untilPagePainted(page);
    await sharing.getByRole("button", { name: "Share & copy link" }).click();
    const shareLink = await copiedInvite(sharing);
    await sharing.getByRole("button", { name: "Close" }).click();

    const join = await joinRoom(visitor, shareLink);
    await expect(join).toHaveCount(0, { timeout: 60_000 });
    const canvasFrame = frame.frameLocator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(canvasFrame.locator("#d3")).toHaveText(/^d3 \d/, { timeout: 30_000 });
    await expect(canvasFrame.locator("#three")).toHaveText(/^three \d/, { timeout: 30_000 });
    await expect(canvasFrame.locator(".mermaid svg")).toBeVisible({ timeout: 30_000 });

    await page.locator(".chat-header:visible .shared-badge").click();
    const share = page.getByRole("dialog", { name: "Share this conversation" });
    await expect(share).toBeVisible();
    await untilPagePainted(page);
    await share.getByRole("button", { name: "Stop sharing" }).click();
    await share.locator(".share-stop-confirm").click();
    await expect(share).toBeHidden();
  });

  await test.step("removed from the person's Mirador, the machine's dial and key go with it", async () => {
    await visitor.getByRole("button", { name: "Machines…" }).click();
    const machines = visitor.getByRole("dialog", { name: "Machines" });
    const row = machines.locator(".machine-list li", { hasText: "Ann's Mac" });
    await expect(row.locator(".machine-origin")).toHaveText("peer to peer");
    await untilPagePainted(visitor);
    const [dial] = visitorsDials();
    await row.getByRole("button", { name: "Remove Ann's Mac" }).click();
    const asked = row.getByRole("button", { name: "Confirm: Remove Ann's Mac" });
    await expect(asked).toHaveAttribute("data-hint", "Click again to remove this machine from the list. You stay in your rooms there until its owner takes you out of them.");
    await asked.click();
    await expect(row).toHaveCount(0);
    await expect.poll(() => isRunning(dial!)).toBe(false);
    expect(readdirSync(join(visitors.dataDir, "machine-tunnels"))).toEqual([]);
  });
  await visitor.close();
});

test("a used link says the invite is over, and a person taken out of the room or whose Mirador is revoked is told so by their own Mirador, which stops dialing the machine", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, owners);
  const visitor = await browser.newPage();
  await signIn(visitor, visitors);
  const frame = visitor.frameLocator('iframe[title="Ann\'s Mac"]');
  const joinPanel = visitor.getByRole("region", { name: "Join Ann's Mac" });
  const tunnelFiles = () => readdirSync(join(visitors.dataDir, "machine-tunnels"));

  await test.step("the link the person used before, pasted again, says the invite is over and adds nothing", async () => {
    await visitor.getByRole("button", { name: "Machines…" }).click();
    const machines = visitor.getByRole("dialog", { name: "Machines" });
    await machines.getByLabel("Address or invite link").fill(usedLink);
    await machines.getByRole("button", { name: "Add and join" }).click();
    await expect(visitor.locator(".notice", { hasText: "This invite code is wrong, used or expired. Ask for a new one." })).toBeVisible({ timeout: 60_000 });
    await expect(machines.locator(".machine-list li", { hasText: "Ann's Mac" })).toHaveCount(0);
    await machines.getByRole("button", { name: "Close" }).click();
  });

  await test.step("with a new invite pasted under Rooms → Join a room, the person is in the room again", async () => {
    const link = await inviteIntoRoom(page, "Garden");
    const join = await joinRoom(visitor, link);
    await expect(join).toHaveCount(0, { timeout: 60_000 });
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible();
    await expect.poll(visitorsDials).toHaveLength(1);
  });

  await test.step("taken out of the room while their Mirador was off, the person learns it from their own Mirador once it starts, which dials the machine no more", async () => {
    await visitors.stop();
    await removeDoraFromGarden(page);
    await owners.restart();
    await visitors.start();
    await reloadFromRestartedHost(page);
    await reloadFromRestartedHost(visitor);
    await expect(joinPanel.locator(".join-out-of-rooms")).toHaveText(outOfRooms, { timeout: 60_000 });
    await expect(joinPanel.getByLabel("Paste the invite")).toBeVisible();
    await expect.poll(tunnelFiles).toEqual([]);
  });

  await test.step("a new invite's code alone, typed in the machine's place, is not enough, and the whole invite lets the person in again, as the link to the tunnel that Miradors made before too", async () => {
    const { origin, joinCode, tunnel } = machineAddress(await inviteIntoRoom(page, "Garden"))!;
    const link = roomInviteLink(origin, joinCode!, null, tunnel);
    await joinPanel.getByLabel("Paste the invite").fill(joinCode!);
    await joinPanel.getByRole("button", { name: "Join", exact: true }).click();
    await expect(joinPanel.locator(".join-problem")).toHaveText("Ann's Mac is reached peer to peer, so joining it takes the whole invite link, not just its code.");
    await joinPanel.getByLabel("Paste the invite").fill(link);
    await joinPanel.getByRole("button", { name: "Join", exact: true }).click();
    await expect(joinPanel).toHaveCount(0, { timeout: 60_000 });
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible({ timeout: 60_000 });
    await expect.poll(visitorsDials).toHaveLength(1);
  });

  await test.step("the owner revokes the person's Mirador, which says at once that it is signed out and dials the machine no more", async () => {
    const settings = await openSettings(page, "Devices");
    await settings.locator(".device-list li", { hasText: "Mirador on " }).getByRole("button", { name: /^Revoke / }).click();
    await settings.getByRole("button", { name: /^Confirm: Revoke / }).click();
    await expect(settings.locator(".device-list li", { hasText: "Mirador on " })).toHaveCount(0);
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(joinPanel.locator(".join-out-of-rooms")).toHaveText(outOfRooms, { timeout: 60_000 });
    await expect.poll(tunnelFiles).toEqual([]);
  });
  await visitor.close();
});

test("one link for several people brings each through the tunnel to the room's door at once, and the owner lets each in", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, owners);
  const link = await inviteIntoRoom(page, "Garden", { howMany: "Up to 5" });
  const people = await Promise.all(
    ([
      [eves, "Eve"],
      [finns, "Finn"],
    ] as const).map(async ([host, name]) => {
      const visitor = await browser.newPage();
      await signIn(visitor, host);
      await nameOwnProfile(visitor, name);
      return { visitor, name };
    }),
  );

  await test.step("both paste the same link at the same time, and wait at the door, told whose OK they wait for", async () => {
    await Promise.all(people.map(({ visitor }) => joinRoom(visitor, link).then((join) => expect(join).toHaveCount(0, { timeout: 90_000 }))));
    for (const { visitor } of people) {
      await expect(visitor.locator(".sidebar .rooms li.room-knock .room-card-name")).toHaveText("Waiting for Ann to let you in", { timeout: 60_000 });
    }
  });

  await test.step("the owner lets each in, and each one's Mirador opens the room through its own way into the tunnel", async () => {
    const settings = await openRoomSettings(page, "Garden");
    await expect(settings.getByRole("list", { name: "Waiting invites" }).getByRole("listitem")).toHaveText([/^Member · 2 of 5 joined · expires in /]);
    for (const { visitor, name } of people) {
      await settings.getByRole("button", { name: `Let ${name} in` }).click();
      await expect(visitor.frameLocator('iframe[title="Ann\'s Mac"]').getByRole("heading", { name: "# Garden" })).toBeVisible({ timeout: 60_000 });
    }
    await settings.getByRole("button", { name: "Close" }).click();
  });
  await Promise.all(people.map(({ visitor }) => visitor.close()));
});

test("on a machine reached both ways, room invites connect peer to peer until Settings name its address, which then is the one an invite carries", async ({ page }) => {
  await signIn(page, reachedBothWays);
  await addWorkspace(page, reachedBothWays.projectDir);
  await createRoom(page, "Porch", []);
  const connectsBy = (dialog: Locator) => dialog.getByRole("combobox", { name: "Connect" }).locator("option:checked");
  const connectChoice = async () => {
    const settings = await openSettings(page, "Devices");
    return { settings, choice: settings.getByLabel("Room invites") };
  };

  await test.step("an invite connects peer to peer at first, with no address in it", async () => {
    const dialog = await openInviteDialog(page, "Porch");
    await expect(connectsBy(dialog)).toHaveText("Directly, peer to peer");
    await expectPopoverFits(dialog);
    const text = await copiedInvite(dialog);
    expect(machineAddress(text)).toMatchObject({ forRoom: true, name: null });
    expect(machineAddress(text)!.tunnel).not.toBeNull();
    expect(machineAddress(text)!.origin).not.toBe(reachedBothWaysOrigin);
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("Settings name peer to peer until the owner picks the address, which the host keeps", async () => {
    const { settings, choice } = await connectChoice();
    await expect(choice.locator("option:checked")).toHaveText("Directly, peer to peer");
    await choice.selectOption("At this machine's address");
    await settings.getByRole("button", { name: "Close" }).click();
    await page.reload();
    const reopened = await connectChoice();
    await expect(reopened.choice.locator("option:checked")).toHaveText("At this machine's address");
    await reopened.settings.getByRole("button", { name: "Close" }).click();
  });

  await test.step("a new invite connects at the address, with no tunnel in it", async () => {
    await roomCard(page, "Porch").click();
    const dialog = await openInviteDialog(page, "Porch");
    await expect(connectsBy(dialog)).toHaveText(`At this machine's address (${reachedBothWaysHost})`);
    await expect(dialog.getByRole("option", { name: "Directly, peer to peer" })).toHaveCount(1);
    await expectPopoverFits(dialog);
    const text = await copiedInvite(dialog);
    expect(machineAddress(text)).toMatchObject({ origin: reachedBothWaysOrigin, forRoom: true, tunnel: null });
    await dialog.getByRole("button", { name: "Done" }).click();
  });
});
