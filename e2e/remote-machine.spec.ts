import { connect, createServer, type Server } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  actAsDesktopApp,
  addWorkspace,
  addWorkspaceFromSidebar,
  allowNotifications,
  callCanvasTool,
  clickNotification,
  joinRoom,
  notificationsShown,
  openSettings,
  signIn,
  startConversation,
  untilFramePainted,
  workspaceCard,
} from "./helpers.ts";
import { CANVAS_SHELL_PATH } from "../shared/canvas-document.ts";
import { deviceTunnelInviteLink, incomingInviteRoute, OWN_MACHINE_SANDBOX, roomInviteText } from "../shared/machines.ts";
import { SIDECAR_SHA256 } from "../host/p2p/sidecar-download.ts";
import type { InviteTunnel } from "../shared/tunnel.ts";
import { freePorts } from "./free-ports.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

/** Where the stand-in for tailscale serve listens, in front of the host's own port and its canvas port after it. */
let publicPort = 0;
const publicOrigin = () => `http://localhost:${publicPort}`;
const publicCanvasOrigin = () => `http://localhost:${publicPort + 1}`;
/** The server other devices reach at its public address. */
const host = new TestHost({
  environment: () => ({ MIRADOR_PUBLIC_ORIGIN: publicOrigin(), MIRADOR_PUBLIC_CANVAS_ORIGIN: publicCanvasOrigin() }),
});
/** The user's own computer, which opens the server as one of its machines. */
const laptop = new TestHost();

/** Stands in for tailscale serve: another address in front of the host, which keeps listening on 127.0.0.1 only. */
function forward(fromPort: number, toPort: number) {
  const server = createServer((client) => {
    const upstream = connect(toPort, "127.0.0.1");
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", closeBoth);
    upstream.on("error", closeBoth);
    client.pipe(upstream).pipe(client);
  });
  return new Promise<Server>((resolve) => server.listen(fromPort, "127.0.0.1", () => resolve(server)));
}

let forwarders: Server[] = [];

/** An app on the server alone, so this computer's canvas server has no copy of its view to stand in for the server's. */
function installCounterAppOnTheServer() {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), join(host.dataDir, "plugins", "counter"), { recursive: true });
}

test.beforeAll(async () => {
  publicPort = await freePorts(2);
  installCounterAppOnTheServer();
  await Promise.all([host.start(), laptop.start()]);
  forwarders = await Promise.all([forward(publicPort, host.port), forward(publicPort + 1, host.port + 1)]);
});
test.afterAll(async () => {
  forwarders.forEach((server) => server.close());
  await Promise.all([host.stop(), laptop.stop()]);
  await Promise.all([host.cleanUp(), laptop.cleanUp()]);
});

async function inviteLinkFrom(page: Page) {
  const settings = await openSettings(page, "Devices");
  await settings.getByRole("button", { name: "Invite a device" }).click();
  return { settings, link: (await settings.locator(".invite-link").textContent())! };
}

/** The conversation the machine's own page in the frame shows, from that page's address. */
const conversationInFrame = (page: Page) =>
  page
    .frames()
    .map((frame) => frame.url().match(/#\/c\/(.+)$/)?.[1])
    .find(Boolean);

test("another device joins the machine at its public address with an invite, and revoking it signs it out", async ({ page, browser }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const { settings, link } = await inviteLinkFrom(page);
  expect(link).toMatch(new RegExp(`^${publicOrigin()}/#/join/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$`));

  const phone = await browser.newPage();
  await test.step("a device without an invite is asked for one", async () => {
    await phone.goto(publicOrigin());
    await expect(phone.getByRole("heading", { name: "Join this machine" })).toBeVisible();
  });

  await test.step("the invite link joins the device, which then works with the machine's workspaces", async () => {
    await phone.goto(link);
    await expect(workspaceCard(phone, host.projectDir)).toBeVisible();
    await expect(settings.locator(".device-list li")).toHaveCount(1);
    await expect(settings.locator(".device-name")).toHaveText(/^Chrome on /);
  });

  await test.step("a used invite lets nobody else in", async () => {
    const stranger = await browser.newPage();
    await stranger.goto(link);
    await expect(stranger.locator(".join-problem")).toHaveText("This invite code is wrong, used or expired. Ask for a new one.");
    await stranger.close();
  });

  await test.step("in Hungarian, the machine's refusal of a used invite is in Hungarian", async () => {
    const stranger = await browser.newPage();
    await stranger.addInitScript(() => localStorage.setItem("mirador-language", "hu"));
    await stranger.goto(link);
    await expect(stranger.locator(".join-problem")).toHaveText("Ez a meghívókód hibás, már felhasználták, vagy lejárt. Kérj újat.");
    await stranger.close();
  });

  await test.step("revoking the device signs it out at once", async () => {
    await settings.getByRole("button", { name: /^Revoke / }).click();
    await settings.getByRole("button", { name: /^Confirm: Revoke / }).click();
    await expect(phone.getByRole("heading", { name: "Join this machine" })).toBeVisible();
    await expect(settings.locator(".device-list .device-none")).toBeVisible();
  });
  await phone.close();
});

test("the laptop joins the server with an invite link and shows its own Mirador in the rail, through a relay only its pages can use", async ({ page, browser }) => {
  const server = await browser.newPage();
  await allowNotifications(server);
  await signIn(server, host);
  const serverOnly = join(host.root, "server-only");
  mkdirSync(serverOnly, { recursive: true });
  await addWorkspaceFromSidebar(server, serverOnly);
  const { settings, link } = await inviteLinkFrom(server);

  await allowNotifications(page);
  await signIn(page, laptop);
  const rail = page.getByRole("navigation", { name: "Machines" });
  const serverButton = rail.getByRole("button", { name: "Home server" });
  await expect(rail).toHaveCount(0);
  await page.getByRole("button", { name: "Machines…" }).click();
  const machines = page.getByRole("dialog", { name: "Machines" });
  const frame = page.frameLocator('iframe[title="Home server"]');
  let serverConversation = "";

  await test.step("the invite link joins this computer's host to the server, as one of its devices", async () => {
    await machines.getByLabel("Name").fill("Home server");
    await machines.getByLabel("Address or invite link").fill(link);
    await machines.getByRole("button", { name: "Add and join" }).click();
    await expect(machines.locator(".machine-list li")).toHaveText(new RegExp(`Home server\\s*${publicOrigin()}`));
    await expect(machines.locator(".machine-not-joined")).toHaveCount(0);
    await expect(settings.locator(".device-name", { hasText: /^Mirador on / })).toBeVisible();

    await machines.getByLabel("Address or invite link").fill(`${publicOrigin()}/`);
    await expect(machines.getByText("This machine is already in the list as “Home server”.")).toBeVisible();
    await expect(machines.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
  });

  await test.step("opening it from the already-listed prompt shows the server's own Mirador next to the rail, which works there as at the server", async () => {
    await machines.getByRole("button", { name: "Open Home server", exact: true }).click();
    await expect(machines).toHaveCount(0);
    await expect(serverButton).toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(/#\/m\/[\w-]+$/);
    const serverFrame = page.locator('iframe[title="Home server"]');
    await expect(serverFrame).toHaveAttribute("allow", "clipboard-read; clipboard-write; microphone");
    await expect(serverFrame).toHaveAttribute("sandbox", OWN_MACHINE_SANDBOX);
    const frameHandle = await serverFrame.elementHandle();
    const contentFrame = await frameHandle!.contentFrame();
    const topNavigationBlocked = await contentFrame!.evaluate(() => {
      try {
        window.top!.location.href = location.href;
        return false;
      } catch {
        return true;
      }
    });
    expect(topNavigationBlocked).toBe(true);
    expect(new URL(page.url()).origin).toBe(laptop.origin);
    await expect(page.locator(".machine-rail")).toBeVisible();
    const card = workspaceCard(frame, serverOnly);
    await card.getByRole("button", { name: "+ New conversation" }).click();
    await expect(frame.locator(".chat-header:visible .settings-model")).toBeAttached({ timeout: 60_000 });
    await expect(page.getByText("No conversation selected")).toBeHidden();
    await expect.poll(() => conversationInFrame(page)).toBeTruthy();
    serverConversation = conversationInFrame(page)!;
  });

  await test.step("its canvas pages load the server's libraries through a relay on this computer, whose browser need not trust the server's certificate", async () => {
    const html = `<div id="out"></div><script src="${publicCanvasOrigin()}/d3.min.js"></script><script>document.getElementById("out").textContent = "d3 " + d3.version;</script>`;
    void callCanvasTool(host, serverConversation, "show", { title: "Chart", html }).catch(() => {});
    const canvasPage = frame.locator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(canvasPage.contentFrame().locator("#out")).toHaveText(/^d3 7/);
    const canvasRelay = new URL((await canvasPage.getAttribute("src"))!).origin;
    expect(canvasRelay).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect([`http://127.0.0.1:${laptop.port + 1}`, publicCanvasOrigin()]).not.toContain(canvasRelay);
    expect(await canvasPage.getAttribute("src")).toBe(`${canvasRelay}${CANVAS_SHELL_PATH}`);
    await expect(canvasPage.contentFrame().locator("script[src$='/d3.min.js']")).toHaveAttribute("src", `${canvasRelay}/d3.min.js`);
  });

  await test.step("links in the server's chat and canvas open in a new tab in the browser, and through the desktop app when the rail runs there", async () => {
    const linksHtml = '<body><p><a href="https://example.invalid/from-remote-canvas">Remote canvas link</a></p></body>';
    await callCanvasTool(host, serverConversation, "show", { title: "Remote links", html: linksHtml });
    const browserCanvasIframe = frame.locator(".canvas-panel:visible .canvas-frame.show iframe");
    await expect(browserCanvasIframe.contentFrame().getByRole("link", { name: "Remote canvas link" })).toBeVisible();
    await expect(frame.locator(".canvas-panel:visible .canvas-popout")).toBeVisible();

    await page.context().route("https://example.invalid/*", (route) => route.fulfill({ body: "Opened" }));
    const browserServerFrame = (await (await page.locator('iframe[title="Home server"]').elementHandle())!.contentFrame())!;
    await browserServerFrame.evaluate(() => {
      const link = Object.assign(document.createElement("a"), {
        href: "https://example.invalid/from-remote-chat",
        textContent: "Remote chat link",
        target: "_blank",
        rel: "noreferrer",
      });
      document.querySelector(".sidebar")!.append(link);
    });
    const openedChatTab = page.context().waitForEvent("page");
    await frame.getByRole("link", { name: "Remote chat link" }).click();
    const chatTab = await openedChatTab;
    expect(chatTab.url()).toBe("https://example.invalid/from-remote-chat");
    await chatTab.close();

    await untilFramePainted(page, browserCanvasIframe);
    const openedTab = page.context().waitForEvent("page");
    await browserCanvasIframe.contentFrame().getByRole("link", { name: "Remote canvas link" }).click();
    const tab = await openedTab;
    expect(tab.url()).toBe("https://example.invalid/from-remote-canvas");
    await tab.close();

    const desktopPage = await browser.newPage();
    try {
      const sentToDesktopApp = await actAsDesktopApp(desktopPage, { nonce: "nonce-1", items: [] });
      await signIn(desktopPage, laptop);
      await expect.poll(sentToDesktopApp).toContainEqual({ type: "desktop-nonce-request" });
      await desktopPage.getByRole("navigation", { name: "Machines" }).getByRole("button", { name: "Home server" }).click();

      const desktopFrame = desktopPage.frameLocator('iframe[title="Home server"]');
      await expect(workspaceCard(desktopFrame, serverOnly)).toBeVisible();
      await workspaceCard(desktopFrame, serverOnly).locator(`li[data-reorder-id="${serverConversation}"]`).click();

      const desktopServerFrame = (await (await desktopPage.locator('iframe[title="Home server"]').elementHandle())!.contentFrame())!;
      expect(await desktopServerFrame.evaluate(() => typeof (window as unknown as { __electrobunSendToHost?: unknown }).__electrobunSendToHost)).toBe("undefined");

      const desktopCanvasIframe = desktopFrame.locator(".canvas-panel:visible .canvas-frame.show iframe");
      await expect(desktopCanvasIframe.contentFrame().getByRole("link", { name: "Remote canvas link" })).toBeVisible();
      await expect(desktopFrame.locator(".canvas-panel:visible .canvas-popout")).toHaveCount(0);

      await desktopServerFrame.evaluate(() => {
        const link = Object.assign(document.createElement("a"), {
          href: "https://example.invalid/from-remote-chat",
          textContent: "Remote chat link",
          target: "_blank",
          rel: "noreferrer",
        });
        document.querySelector(".sidebar")!.append(link);
      });
      const pagesBefore = desktopPage.context().pages().length;
      const chatLink = desktopFrame.getByRole("link", { name: "Remote chat link" });
      await chatLink.click();
      await chatLink.click({ modifiers: ["ControlOrMeta"] });
      await chatLink.click({ button: "middle" });

      await untilFramePainted(desktopPage, desktopCanvasIframe);
      await desktopCanvasIframe.contentFrame().getByRole("link", { name: "Remote canvas link" }).click();

      const openedLinks = async () => (await sentToDesktopApp()).filter(({ type }) => type === "desktop-open-link");
      await expect.poll(openedLinks).toEqual([
        { type: "desktop-open-link", nonce: "nonce-1", url: "https://example.invalid/from-remote-chat" },
        { type: "desktop-open-link", nonce: "nonce-1", url: "https://example.invalid/from-remote-chat" },
        { type: "desktop-open-link", nonce: "nonce-1", url: "https://example.invalid/from-remote-chat" },
        { type: "desktop-open-link", nonce: "nonce-1", url: "https://example.invalid/from-remote-canvas" },
      ]);
      expect(desktopPage.context().pages()).toHaveLength(pagesBefore);
      expect(new URL(desktopPage.url()).origin).toBe(laptop.origin);
    } finally {
      await desktopPage.close();
    }
  });

  await test.step("an app only the server has shows there, and streams the server's media", async () => {
    cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "red-clip.webm"), join(serverOnly, "clip.webm"));
    expect(await callCanvasTool(host, serverConversation, "app_open", { app: "counter", file: "counter.json" })).toContain("Counter is open on counter.json");
    const view = frame.locator(".canvas-panel:visible .canvas-frame.app iframe").contentFrame();
    await expect(view.locator("#count")).toHaveText("0");
    await expect(async () => {
      if ((await view.locator("#clip-state").textContent()) === "") await view.locator("#show-clip").click();
      await expect(view.locator("#clip-state")).toHaveText("showing 64×48", { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  });

  await test.step("the page shows the server again after a reload, and this computer's own view at a click", async () => {
    await page.reload();
    await expect(workspaceCard(frame, serverOnly)).toBeVisible();
    await rail.getByRole("button", { name: "This computer" }).click();
    await expect(page.getByText("No conversation selected")).toBeVisible();
    await expect(page.locator('iframe[title="Home server"]')).toBeHidden();
    await expect(page).not.toHaveURL(/#\/m\//);
  });

  await test.step("a question at the server shows on its rail button, and its notification here opens the conversation in the frame", async () => {
    void callCanvasTool(host, serverConversation, "ask", { question: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] }).catch(() => {});
    await expect(serverButton.locator(".rail-waiting")).toHaveText("1");
    await expect
      .poll(() => notificationsShown(page))
      .toEqual([{ title: "New conversation", body: "Home server · server-only · Asks: Ship it?", tag: serverConversation, closed: false }]);
    await clickNotification(page, "Home server · server-only · Asks: Ship it?");
    await expect(serverButton).toHaveAttribute("aria-current", "true");
    await expect(frame.locator(".ask")).toContainText("Ship it?");
  });

  await test.step("the server's own pages are notified too, but not its page in this computer's frame", async () => {
    await expect
      .poll(() => notificationsShown(server))
      .toEqual([{ title: "New conversation", body: "server-only · Asks: Ship it?", tag: serverConversation, closed: false }]);
    const serverPageInFrame = page.frames().find((candidate) => candidate.url().endsWith(`#/c/${serverConversation}`))!;
    expect(await notificationsShown(serverPageInFrame)).toEqual([]);
  });

  await test.step("the relay serves only this computer's signed-in pages, and only the machine's own page in the frame", async () => {
    const relay = new URL((await page.locator('iframe[title="Home server"]').getAttribute("src"))!).origin;
    expect((await fetch(`${relay}/ws`)).status).toBe(401);
    expect(await (await page.request.get(`${relay}/`, { headers: { origin: laptop.origin } })).text()).toBe("forbidden origin");
    const askedThroughRelay = await page.request.post(`${relay}/join-requests`, { data: {}, failOnStatusCode: false });
    expect(await askedThroughRelay.text()).toBe("This computer asks to join its machines itself, from its own window.");
  });

  await test.step("revoked on the server, it offers this computer's own ways to join again, and a new code joins it", async () => {
    await settings.locator(".device-list li", { hasText: "Mirador on " }).getByRole("button", { name: /^Revoke / }).click();
    await settings.getByRole("button", { name: /^Confirm: Revoke / }).click();
    await expect(serverButton).toHaveClass(/\baway\b/);
    await serverButton.click();
    const rejoin = page.getByRole("region", { name: "Join Home server" });
    await expect(rejoin.getByRole("button", { name: "Ask to join" })).toBeVisible();
    await expect(page.locator('iframe[title="Home server"]')).toHaveCount(0);
    await settings.getByRole("button", { name: "Invite a device" }).click();
    await expect(settings.locator(".invite-link")).not.toHaveText(link);
    await rejoin.getByLabel("Invite code or link").fill((await settings.locator(".invite-link").textContent())!);
    await rejoin.getByRole("button", { name: "Join", exact: true }).click();
    await expect(workspaceCard(frame, serverOnly)).toBeVisible();
    await expect(serverButton).not.toHaveClass(/\baway\b/);
  });

  await test.step("this computer shows its own waiting count on its rail button too, as each machine does", async () => {
    const thisComputer = rail.getByRole("button", { name: "This computer" });
    await thisComputer.click();
    await addWorkspace(page, laptop.projectDir);
    const conversation = await startConversation(page);
    const row = page.locator(`.workspace li[data-reorder-id="${conversation}"]`);

    await row.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect(thisComputer.locator(".rail-waiting")).toHaveText("1");
    await expect(thisComputer.locator(".rail-waiting")).toHaveClass(/tone-unread/);
    await expect(thisComputer).toHaveAttribute("data-hint", /1 waiting for you/);

    await row.click();
    await expect(thisComputer.locator(".rail-waiting")).toHaveCount(0);
  });
  await server.close();
});

test("a machine added by its address alone asks for an invite code in this computer's own window", async ({ page, browser }) => {
  const server = await browser.newPage();
  await signIn(server, host);
  await signIn(page, laptop);
  await addWorkspaceFromSidebar(page, laptop.projectDir);
  await startConversation(page);
  const deleteSelectedHere = page.locator(".workspace li.selected").getByRole("button", { name: "Delete conversation" });
  await expect(deleteSelectedHere).toBeVisible();
  await page.locator(".sidebar").getByRole("button", { name: "Machines…" }).click();
  const machines = page.getByRole("dialog", { name: "Machines" });
  await machines.getByLabel("Name").fill("Server nearby");
  await machines.getByLabel("Address or invite link").fill(host.origin);
  await machines.getByRole("button", { name: "Add", exact: true }).click();
  const added = machines.locator(".machine-list li", { hasText: "Server nearby" });
  await expect(added.locator(".machine-not-joined")).toBeVisible();
  await added.getByRole("button", { name: "Open", exact: true }).click();

  const join = page.getByRole("region", { name: "Join Server nearby" });
  const code = join.getByLabel("Invite code or link");
  await test.step("it shows a place for the code instead of the machine, which has nothing to show yet", async () => {
    await expect(join).toBeVisible();
    await expect(code).toBeFocused();
    await expect(page.locator('iframe[title="Server nearby"]')).toHaveCount(0);
    await expect(deleteSelectedHere, "nothing of this computer's own view shows through, not even buttons that show themselves").toBeHidden();
  });

  await test.step("a wrong code says why it did not join", async () => {
    await code.fill("AAAA-AAAA-AAAA");
    await join.getByRole("button", { name: "Join", exact: true }).click();
    await expect(join.locator(".join-problem")).toHaveText("This invite code is wrong, used or expired. Ask for a new one.");
  });

  await test.step("a pasted invite link joins, and the machine shows in its place", async () => {
    const { link } = await inviteLinkFrom(server);
    await code.fill(link);
    await join.getByRole("button", { name: "Join", exact: true }).click();
    await expect(page.frameLocator('iframe[title="Server nearby"]').getByRole("button", { name: "Settings…" })).toBeVisible();
    await expect(join).toHaveCount(0);
  });
  await server.close();
});

test("an invite code typed as a machine's address is refused with what to paste instead, and a local address without a port is shown at the network port", async ({
  page,
}) => {
  await signIn(page, laptop);
  await page.locator(".sidebar").getByRole("button", { name: "Machines…" }).click();
  const machines = page.getByRole("dialog", { name: "Machines" });
  const address = machines.getByLabel("Address or invite link");
  const add = machines.getByRole("button", { name: "Add", exact: true });
  const noPort = machines.getByText(/^No port given\./);

  await test.step("an invite code alone adds nothing and says what to paste", async () => {
    await address.fill("7K4M-2PQX-9WZB");
    await expect(machines.getByRole("alert")).toHaveText(/^That's only an invite code\. Paste the whole invite link/);
    await expect(add).toBeDisabled();
    await address.fill("ROOM-7K4M-2PQX-9WZB");
    await expect(machines.getByRole("alert")).toHaveText(/^That's only a room invite code\. Paste the whole room invite link/);
    await expect(add).toBeDisabled();
  });

  await test.step("an IP address without a port is shown at Mirador's network port, and can still be added as typed", async () => {
    await address.fill("192.0.2.10");
    await expect(noPort).toHaveText("No port given. On a network, Mirador answers at port 4602 unless set otherwise, as in https://192.0.2.10:4602.");
    await expect(machines.getByRole("alert")).toHaveCount(0);
    await expect(add).toBeEnabled();
  });

  await test.step("an address with its port, or a tailnet name, gets no such hint", async () => {
    await address.fill("https://192.0.2.10:4602");
    await expect(noPort).toHaveCount(0);
    await address.fill("home-server.tailnet.ts.net");
    await expect(noPort).toHaveCount(0);
    await expect(add).toBeEnabled();
  });
});

/** Whether the page of a machine shown in this computer's rail last told its host that someone looks at it. */
function lookedAtInTheRail(page: Page) {
  let lastSaid: boolean | undefined;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).port === String(laptop.port)) return;
    socket.on("framesent", ({ payload }) => {
      const sent = JSON.parse(String(payload)) as { type: string; attentive?: boolean };
      if (sent.type === "presence") lastSaid = sent.attentive;
    });
  });
  return () => lastSaid;
}

test("a machine left hidden for ten minutes lets go of its page, which comes back on the conversation it showed last", async ({ page }) => {
  await page.clock.install();
  const machinePageLookedAt = lookedAtInTheRail(page);
  await allowNotifications(page);
  await signIn(page, laptop);
  const rail = page.getByRole("navigation", { name: "Machines" });
  const serverButton = rail.getByRole("button", { name: "Home server" });
  const thisComputer = rail.getByRole("button", { name: "This computer" });
  const frameElement = page.locator('iframe[title="Home server"]');
  const frame = page.frameLocator('iframe[title="Home server"]');
  const markPage = async () => (await (await frameElement.elementHandle())!.contentFrame())!.evaluate(() => ((window as { marked?: boolean }).marked = true));
  const pageStillMarked = async () => (await (await frameElement.elementHandle())!.contentFrame())!.evaluate(() => (window as { marked?: boolean }).marked === true);
  const serverOnly = workspaceCard(frame, join(host.root, "server-only"));
  let shownLast = "";

  await test.step("a notification opens one conversation in the frame, and the reader goes on to another there", async () => {
    await serverButton.click();
    await serverOnly.locator("li").first().click();
    await expect.poll(() => conversationInFrame(page)).toBeTruthy();
    const asking = conversationInFrame(page)!;
    await thisComputer.click();
    await expect.poll(machinePageLookedAt).toBe(false);
    void callCanvasTool(host, asking, "ask", { question: "Keep going?", options: [{ label: "Yes" }, { label: "No" }] }).catch(() => {});
    const homeServerAsks = "Home server · server-only · Asks: Keep going?";
    await expect.poll(() => notificationsShown(page)).toContainEqual(expect.objectContaining({ body: homeServerAsks }));
    await clickNotification(page, homeServerAsks);
    await expect(serverButton).toHaveAttribute("aria-current", "true");
    await expect.poll(() => conversationInFrame(page)).toBe(asking);
    await serverOnly.getByRole("button", { name: "+ New conversation" }).click();
    await expect.poll(() => conversationInFrame(page)).not.toBe(asking);
    shownLast = conversationInFrame(page)!;
    await markPage();
  });

  await test.step("shown again within ten minutes each time, the machine keeps its page", async () => {
    await thisComputer.click();
    await page.clock.fastForward("09:00");
    await serverButton.click();
    await thisComputer.click();
    await page.clock.fastForward("09:00");
    await expect(frameElement).toHaveCount(1);
    expect(await pageStillMarked()).toBe(true);
  });

  await test.step("hidden for ten minutes, it lets go of the page, and opens again where the reader was, not where the notification led", async () => {
    await page.clock.fastForward("01:01");
    await expect(frameElement).toHaveCount(0);
    await expect(serverButton.locator(".rail-waiting")).toHaveText("1");
    await serverButton.click();
    await expect(frameElement).toHaveAttribute("src", new RegExp(`#/c/${shownLast}$`));
    await expect(frame.locator(".workspace li.selected")).toBeVisible();
    expect(await pageStillMarked()).toBe(false);
  });
});

test("pages of other sites cannot join for their visitors", async () => {
  const otherOrigin = await fetch(`${publicOrigin()}/join`, {
    method: "POST",
    headers: { origin: "http://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ code: "AAAA-AAAA-AAAA" }),
  });
  expect(await otherOrigin.text()).toBe("forbidden origin");
});

/**
 * A Mirador whose data folder's path has a space, which the sockets a dial forwards from can't be named with; short
 * enough that its sockets' paths would not be too long, which is said first.
 */
class HostWithASpaceInItsDataFolder extends TestHost {
  override readonly dataDir = join("/tmp", `mirador e2e ${crypto.randomUUID().slice(0, 8)}`);
}

const studioTunnel: InviteTunnel = {
  hostKey: "TfdU+RVSAYU/VwqNJh5dDtXFyyZCkHgiPG8knt29NU0=",
  hostAddress: "fd12:3456:789a:1::1",
  port: 4600,
  broker: { address: "203.0.113.7:47800", key: "3Q85Sl/Vr65bJz+OyEhIQtyAeBRDJQqqkVWJgryS2WE=" },
  joinKey: "tne9fR0CU9toO26+5x2ggHdtuq+Z0kfmk/nqAnFmkyg=",
  joinAddress: "fd12:3456:789a:1:8f1e:22c4:aa01:93b7",
  name: "Studio",
};

const studioRoomInvite = roomInviteText("ROOM-ABCD-EFGH-JKLM", { tunnel: studioTunnel });

test("a computer whose data folder can't hold a dial's sockets says so when a machine's link reaches it peer to peer alone", async ({ page }) => {
  test.skip(process.platform === "win32", "Windows dials from ports, not sockets");
  test.skip(!SIDECAR_SHA256[`${process.platform}-${process.arch}`], "no mirador-p2p release to dial with on this platform");
  const spaced = new HostWithASpaceInItsDataFolder();
  try {
    await spaced.start();
    await signIn(page, spaced);
    await page.getByRole("button", { name: "Machines…" }).click();
    const machines = page.getByRole("dialog", { name: "Machines" });
    await machines.getByLabel("Address or invite link").fill(studioRoomInvite);
    await machines.getByLabel("Your name").fill("Ann");
    await machines.getByRole("button", { name: "Add and join" }).click();
    await expect(page.locator(".notice")).toHaveText(
      `Peer to peer can't work from this computer's Mirador data folder, as its path has a character the sockets it needs can't be named with, such as a colon, a space or a letter outside ASCII: ${join(spaced.dataDir, "machine-tunnels")}. Start Mirador with a data folder of plain letters, set in MIRADOR_DATA_DIR.`,
    );
    await expect(machines.locator(".machine-list li")).toHaveText(["No machines yet."]);
  } finally {
    await spaced.stop();
    await spaced.cleanUp();
    rmSync(spaced.dataDir, { recursive: true, force: true });
  }
});

test("an invite whose mirador-p2p ends as it starts says peer to peer didn't start on this computer, naming the program the environment chose, and adds nothing", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-e2e-old-p2p-"));
  const script = join(folder, "refuses-its-arguments.ts");
  writeFileSync(script, 'console.error("LISTEN is host:port");\nprocess.exit(2);\n');
  writeBunProgram(folder, "mirador-p2p", script);
  const binary = bunProgramPath(folder, "mirador-p2p");
  const outdated = new TestHost({ environment: { MIRADOR_P2P_BINARY: binary, MIRADOR_P2P_BROKER: studioTunnel.broker.address, MIRADOR_P2P_BROKER_KEY: studioTunnel.broker.key } });
  try {
    await outdated.start();
    await signIn(page, outdated);
    const dialog = await joinRoom(page, studioRoomInvite, "Ann");
    await expect(dialog.locator(".join-room-problem")).toHaveText(
      `Peer to peer didn't start on this computer, so the invite wasn't used. Check that this computer is online, and that ${binary}, which MIRADOR_P2P_BINARY names, is new enough for this Mirador. The host log says what went wrong.`,
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Machines…" }).click();
    await expect(page.getByRole("dialog", { name: "Machines" }).locator(".machine-list li")).toHaveText(["No machines yet."]);
  } finally {
    await outdated.stop();
    await outdated.cleanUp();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("opening a peer-to-peer invite route pre-fills Join a room or Machines without joining until confirmed", async ({ page }) => {
  const host = new TestHost();
  try {
    await host.start();
    const roomRoute = incomingInviteRoute(studioRoomInvite)!;
    const deviceInvite = deviceTunnelInviteLink("ABCD-EFGH-JKLM", studioTunnel);
    const deviceRoute = incomingInviteRoute(deviceInvite)!;

    // Cold-start route delivered at sign-in (the way the desktop app opens a mirador:// link when closed).
    await page.goto(`${host.authUrl}${roomRoute}`);
    const joinRoomDialog = page.getByRole("dialog", { name: "Join a room" });
    await expect(joinRoomDialog).toBeVisible();
    await expect(joinRoomDialog.getByLabel("Paste the invite")).toHaveValue(studioRoomInvite);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
    await joinRoomDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(joinRoomDialog).toBeHidden();

    // Runtime route delivered via hashchange (the way the desktop app hands a mirador:// link to an open window).
    await page.evaluate((hash) => {
      location.hash = hash;
    }, deviceRoute);
    const machinesDialog = page.getByRole("dialog", { name: "Machines" });
    await expect(machinesDialog).toBeVisible();
    await expect(machinesDialog.getByLabel("Address or invite link")).toHaveValue(deviceInvite);
    await expect(machinesDialog.locator(".machine-list li")).toHaveText(["No machines yet."]);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
  } finally {
    await host.stop();
    await host.cleanUp();
  }
});
