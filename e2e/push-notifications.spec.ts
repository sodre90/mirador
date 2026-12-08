import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openedPushBlob, type ClearMessage, type PushKey, type PushRequest } from "../shared/push.ts";
import { traceEachTest, type DescribeMessage } from "./app-trace.ts";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, answerCanvasQuestion, callCanvasTool, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, openSettings, reachedAtOwnPort, roomCard, sendMessage, signIn, signInWithWorkspace, startConversation, workspaceCard } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const networkOriginAt = (port: number) => `https://127.0.0.1:${port + 2}`;
const api = new FakeClaudeApi();
const host = new TestHost({
  environment: (port) => ({
    ...fakeClaudeEnvironment(api),
    MIRADOR_NETWORK: "on",
    MIRADOR_PUBLIC_ORIGIN: networkOriginAt(port),
    MIRADOR_PUBLIC_CANVAS_ORIGIN: `https://127.0.0.1:${port + 3}`,
    MIRADOR_PUSH_RELAY: relayOrigin(),
  }),
});

/** Stands in for the push relay, both the one Settings name and Mirador's own: it takes what the Mac posts, with the token it came with. */
const relayed: { authorization: string | undefined; push: PushRequest }[] = [];
let relay: Server;
const relayOrigin = () => `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;

test.beforeAll(async () => {
  api.limited = false;
  relay = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      relayed.push({ authorization: request.headers.authorization, push: JSON.parse(body) });
      trace().add(`relay got push ${relayed.length}: ${relayed.at(-1)!.push.kind}`);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ outcome: "sent" }));
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  await Promise.all([api.start(), host.start()]);
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
  relay.close();
});

/** What of the Mac page's and the phone's messages bears on the push that on Windows sometimes never comes (vcs-0p0qr.3). */
const describePushMessage: DescribeMessage = (message) => {
  const { kind, conversationId } = (message.notification ?? {}) as { kind?: string; conversationId?: string };
  if (message.type === "presence") return `presence: ${message.conversationId}, ${message.attentive ? "attentive" : "not attentive"}`;
  if (message.type === "system-notification") return `notification: ${kind} of ${conversationId}`;
  if (message.type === "notification.shown" || message.type === "push.register") return message.type;
  return null;
};
const trace = traceEachTest(describePushMessage);

let pagePresence: string | null = null;
test.beforeEach(({ page }) => {
  pagePresence = null;
  page.on("websocket", (socket) => {
    socket.on("close", () => {
      pagePresence = null;
    });
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload)) as { type: string; conversationId?: string | null };
      if (message.type === "presence") pagePresence = message.conversationId ?? null;
    });
  });
});

/** Opens `conversationId` and waits until the page has sent its updated presence, so a background event isn't suppressed as seen. */
async function showConversation(page: Page, conversationId: string) {
  if (new URL(page.url()).hash !== `#/c/${conversationId}`) pagePresence = null;
  await page.goto(`${host.origin}/#/c/${conversationId}`);
  await expect.poll(() => pagePresence).toBe(conversationId);
}

const pushKey: PushKey = { keyId: Buffer.alloc(16, 4).toString("base64url"), key: Buffer.alloc(32, 5).toString("base64url") };
const grant = `1795000000.${"g".repeat(43)}`;

/** What the phone app does on its own connection: registers for pushes, and says it showed a notification only when told to. */
async function registerForPushes(phone: Page, { answerShown, grant = null, deviceToken = "cd".repeat(32) }: { answerShown: boolean; grant?: string | null; deviceToken?: string }) {
  await phone.evaluate(
    ({ pushKey, answerShown, grant, deviceToken }) =>
      new Promise<void>((resolve) => {
        const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws`);
        socket.onopen = () => {
          socket.send(JSON.stringify({ type: "push.register", platform: "ios", deviceToken, sandbox: true, ...pushKey, kinds: ["question", "finished"], grant }));
          resolve();
        };
        socket.onmessage = async ({ data }) => {
          const text = typeof data === "string" ? data : await (data as Blob).text();
          const message = JSON.parse(text);
          if (message.type !== "system-notification") return;
          (window as unknown as { notificationsHeard: string[] }).notificationsHeard.push(message.notification.body);
          (window as unknown as { notificationsRaw: unknown[] }).notificationsRaw.push(message.notification);
          if (answerShown) socket.send(JSON.stringify({ type: "notification.shown", notificationId: message.notification.id }));
        };
        (window as unknown as { notificationsHeard: string[] }).notificationsHeard = [];
        (window as unknown as { notificationsRaw: unknown[] }).notificationsRaw = [];
        (window as unknown as { pushSocket: WebSocket }).pushSocket?.close();
        (window as unknown as { pushSocket: WebSocket }).pushSocket = socket;
      }),
    { pushKey, answerShown, grant, deviceToken },
  );
}

/** A phone joined with an invite from Settings, showing the Mac's workspaces. */
async function joinedPhone(page: Page, browser: Browser) {
  const settings = await openSettings(page, "Devices");
  await settings.getByRole("button", { name: "Invite a device" }).click();
  const link = (await settings.locator(".invite-link").textContent())!;
  await page.keyboard.press("Escape");
  const phone = await browser.newPage({ ignoreHTTPSErrors: true });
  trace().record(phone, "phone");
  await phone.goto(link);
  await expect(workspaceCard(phone, host.projectDir)).toBeVisible();
  return phone;
}

const askInBackground = (conversationId: string, question: string) =>
  void callCanvasTool(host, conversationId, "ask", { question, options: [{ label: "Yes" }, { label: "No" }] }).catch(() => {});

/** Both picks happen in one task, so the host's answer to the first comes in after the second. */
const pickBeforeTheHostAnswers = (choice: Locator, first: string, second: string) =>
  choice.evaluate((select: HTMLSelectElement, picks) => {
    for (const pick of picks) {
      select.value = pick;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, [first, second]);

/** A turn's end, then the 5 s the Mac gives the phone to say it showed the notification before it pushes. */
const FINISHED_PUSH_TIMEOUT_MS = 30_000;
/** A Windows runner was seen to take over a minute and a half to start a conversation's agent. */
const AGENT_START_TIMEOUT_MS = 120_000;

/** Sends the message and has its turn end while the page shows another conversation: the model keeps its reply until then. */
async function endTurnWhileShowing(page: Page, elsewhere: string, text: string) {
  api.hold();
  await sendMessage(page, text);
  await expect.poll(() => api.held, { timeout: AGENT_START_TIMEOUT_MS }).toContain(text);
  trace().add(`the model holds the requests of ${JSON.stringify(api.held)}`);
  await showConversation(page, elsewhere);
  trace().add("the model answers the held request");
  api.answerHeld();
}

test("a phone that doesn't show a notification gets it pushed through the relay set in Settings, sealed so only it can read it", async ({ page, browser }) => {
  await signInWithWorkspace(page, host);
  const asking = await startConversation(page);
  const answerLater = await startConversation(page);
  trace().add(`asking is ${asking}, answerLater is ${answerLater}`);

  await test.step("Settings take the relay's address and this machine's token, and never show the token again", async () => {
    const settings = await openSettings(page, "Notifications");
    await expect(settings.locator(".push-relay-address"), "only a relay of your own takes an address").toBeHidden();
    await settings.locator(".push-relay-choice").selectOption("own");
    await settings.locator(".push-relay-address").fill("http://push.example.com");
    await settings.locator(".push-relay-token").fill("relay-token-for-this-mac");
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.locator(".push-relay-problem")).toHaveText("The push relay's address must start with https://.");
    await settings.locator(".push-relay-address").fill(`${relayOrigin()}/health`);
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.locator(".push-relay-problem")).toHaveText("The push relay's address is just its origin, like https://push.example.com.");
    await settings.locator(".push-relay-address").fill(relayOrigin());
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.locator(".push-relay-problem")).toBeHidden();
    await expect(settings.locator(".push-relay-token")).toHaveValue("");
    await expect(settings.locator(".push-relay-token")).toHaveAttribute("placeholder", "Set");
    await settings.locator(".push-relay-address").fill(relayOrigin().replace("127.0.0.1", "localhost"));
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.locator(".push-relay-problem"), "the token is for its relay alone").toHaveText("The push relay needs this machine's token.");
    await page.reload();
    const reopened = await openSettings(page, "Notifications");
    await expect(reopened.locator(".push-relay-choice")).toHaveValue("own");
    await expect(reopened.locator(".push-relay-address")).toHaveValue(relayOrigin());
    await expect(reopened.locator(".push-relay-token")).toHaveAttribute("placeholder", "Set");
    await page.keyboard.press("Escape");
  });

  const phone = await joinedPhone(page, browser);
  await showConversation(page, answerLater);

  await test.step("a phone that says it showed the notification gets no push", async () => {
    await registerForPushes(phone, { answerShown: true });
    askInBackground(asking, "Shown on the phone?");
    await expect.poll(() => phone.evaluate(() => (window as unknown as { notificationsHeard: string[] }).notificationsHeard)).toEqual(["Asks: Shown on the phone?"]);
    await phone.waitForTimeout(7_000);
    expect(relayed).toHaveLength(0);
  });

  let another = "";
  await test.step("one that says nothing gets the push, which opens with its own key", async () => {
    await registerForPushes(phone, { answerShown: false });
    another = await startConversation(page);
    trace().add(`another is ${another}`);
    await showConversation(page, answerLater);
    askInBackground(another, "Pushed to the phone?");
    await expect.poll(() => relayed.length, { timeout: 15_000 }).toBe(1);
    const [{ authorization, push }] = relayed;
    expect(authorization).toBe("Bearer relay-token-for-this-mac");
    expect(push).toMatchObject({ platform: "ios", deviceToken: "cd".repeat(32), sandbox: true, kind: "alert" });
    const opened = await openedPushBlob(pushKey, push.blob!);
    expect(opened.notification).toEqual({ kind: "question", conversationId: another, title: "New conversation", workspace: "project", body: "Asks: Pushed to the phone?" });
  });

  await test.step("answered on the Mac, the question's notification is cleared on the phone with a quiet push", async () => {
    await page.goto(`${host.origin}/#/c/${another}`);
    await answerCanvasQuestion(page, "Yes");
    await expect.poll(() => relayed.length, { timeout: 15_000 }).toBe(2);
    const { push } = relayed[1];
    expect(push).toMatchObject({ platform: "ios", deviceToken: "cd".repeat(32), sandbox: true, kind: "clear" });
    expect((await openedPushBlob<ClearMessage>(pushKey, push.blob!)).cleared).toEqual({ conversationId: another });
  });

  await test.step("a turn that ended while you looked elsewhere is cleared on the phone once you open its conversation", async () => {
    const tidying = await startConversation(page);
    trace().add(`tidying is ${tidying}`);
    await endTurnWhileShowing(page, answerLater, "Tidy the config");
    await expect.poll(() => relayed.length, { timeout: FINISHED_PUSH_TIMEOUT_MS }).toBe(3);
    expect(relayed[2].push.kind).toBe("alert");
    expect((await openedPushBlob(pushKey, relayed[2].push.blob!)).notification).toMatchObject({ kind: "finished", conversationId: tidying });
    await page.goto(`${host.origin}/#/c/${tidying}`);
    await expect.poll(() => relayed.length, { timeout: 15_000 }).toBe(4);
    expect(relayed[3].push.kind).toBe("clear");
    expect((await openedPushBlob<ClearMessage>(pushKey, relayed[3].push.blob!)).cleared).toEqual({ conversationId: tidying });
  });

  await test.step("a notification pushed before a host restart is still cleared once its conversation is read", async () => {
    const acrossRestart = await startConversation(page);
    trace().add(`acrossRestart is ${acrossRestart}`);
    await endTurnWhileShowing(page, answerLater, "Survive the restart");
    await expect.poll(() => relayed.length, { timeout: FINISHED_PUSH_TIMEOUT_MS }).toBe(5);
    expect(relayed[4].push.kind).toBe("alert");
    expect((await openedPushBlob(pushKey, relayed[4].push.blob!)).notification).toMatchObject({ kind: "finished", conversationId: acrossRestart });

    await host.restart();
    await page.goto(`${host.origin}/#/c/${answerLater}`);
    await expect.poll(() => relayed.length, { timeout: 15_000 }).toBe(6);
    expect(relayed[5].push.kind).toBe("clear");
    expect((await openedPushBlob<ClearMessage>(pushKey, relayed[5].push.blob!)), "the question died with the canvas server, so its notification goes").toMatchObject({ cleared: { conversationId: asking } });

    await page.goto(`${host.origin}/#/c/${acrossRestart}`);
    await expect.poll(() => relayed.length, { timeout: 15_000 }).toBe(7);
    expect(relayed[6].push.kind, "the turn ended before the restart, and reading it after still clears it").toBe("clear");
    expect((await openedPushBlob<ClearMessage>(pushKey, relayed[6].push.blob!)).cleared).toEqual({ conversationId: acrossRestart });
  });
  await phone.close();
});

test("with no relay of its own set, the Mac pushes through Mirador's relay with the grant the phone holds, and no token", async ({ page, browser }) => {
  await signInWithWorkspace(page, host);
  const settings = await openSettings(page, "Notifications");
  const choice = settings.locator(".push-relay-choice");
  await pickBeforeTheHostAnswers(choice, "mirador", "own");
  await expect(settings.locator(".push-relay-token"), "Mirador's relay, once saved, forgot the token of your own").toHaveAttribute("placeholder", "");
  await expect(choice, "the relay of your own, picked while Mirador's was being saved, stays picked").toHaveValue("own");
  await choice.selectOption("mirador");
  await expect(settings.locator(".push-relay-address")).toBeHidden();
  await expect(settings.locator(".push-relay-choice option:checked")).toHaveText(`Mirador's relay (${new URL(relayOrigin()).host})`);
  await expect(settings.locator(".push-relay-hint")).toHaveText("Each phone gets a grant from Mirador's relay, which lets this machine push to it.");
  await page.reload();
  const reopened = await openSettings(page, "Notifications");
  await expect(reopened.locator(".push-relay-choice")).toHaveValue("mirador");
  await page.keyboard.press("Escape");
  const asking = await startConversation(page);
  const elsewhere = await startConversation(page);
  const phone = await joinedPhone(page, browser);
  await showConversation(page, elsewhere);
  await registerForPushes(phone, { answerShown: false, grant });
  const before = relayed.length;
  askInBackground(asking, "Pushed with the phone's grant?");
  await expect.poll(() => relayed.slice(before).filter(({ push }) => push.kind === "alert"), { timeout: 15_000 }).toHaveLength(1);
  const { authorization, push } = relayed.slice(before).find(({ push }) => push.kind === "alert")!;
  expect(authorization).toBeUndefined();
  expect(push).toMatchObject({ platform: "ios", deviceToken: "cd".repeat(32), sandbox: true, kind: "alert", grant });
  expect((await openedPushBlob(pushKey, push.blob!)).notification).toMatchObject({ kind: "question", conversationId: asking, body: "Asks: Pushed with the phone's grant?" });
  await phone.close();
});

test("with pushes off the Mac pushes nothing, so a phone hears only over its connection; back on Mirador's relay, it pushes again", async ({ page, browser }) => {
  await signInWithWorkspace(page, host);
  const settings = await openSettings(page, "Notifications");
  await settings.locator(".push-relay-choice").selectOption("off");
  await expect(settings.locator(".push-relay-hint")).toContainText("This machine sends no pushes. Android phones stay connected to it in the background instead");
  await page.reload();
  const reopened = await openSettings(page, "Notifications");
  await expect(reopened.locator(".push-relay-choice")).toHaveValue("off");
  await page.keyboard.press("Escape");
  const askedWhileOff = await startConversation(page);
  const askedWhileOn = await startConversation(page);
  const elsewhere = await startConversation(page);
  const phone = await joinedPhone(page, browser);
  await showConversation(page, elsewhere);
  await registerForPushes(phone, { answerShown: false, grant });
  const before = relayed.length;

  askInBackground(askedWhileOff, "Heard only over the connection?");
  await expect.poll(() => phone.evaluate(() => (window as unknown as { notificationsHeard: string[] }).notificationsHeard)).toContain("Asks: Heard only over the connection?");
  const turnedOn = await openSettings(page, "Notifications");
  await turnedOn.locator(".push-relay-choice").selectOption("mirador");
  await expect(turnedOn.locator(".push-relay-hint")).toContainText("Each phone gets a grant");
  await page.keyboard.press("Escape");

  askInBackground(askedWhileOn, "Pushed once pushes are on again?");
  /** The earlier tests' phones hold the same key and may hold grants too, so pushes are told apart by what they are about. */
  const pushedAbout = () =>
    Promise.all(relayed.slice(before).filter(({ push }) => push.kind === "alert").map(async ({ push }) => (await openedPushBlob(pushKey, push.blob!)).notification.conversationId));
  await expect.poll(pushedAbout, { timeout: 15_000 }).toContain(askedWhileOn);
  expect(await pushedAbout(), "the question asked while pushes were off, which would have been pushed first, never went").not.toContain(askedWhileOff);
  await phone.close();
});

test("a mention in a room the Mac joined on someone else's Mirador reaches a connected phone and pushes with machineId and roomId when the phone is away, then clears when opened", async ({ page, browser }) => {
  const owners = new TestHost({ environment: reachedAtOwnPort });
  await owners.start();
  const ownerPage = await browser.newPage();
  let phone: Page | null = null;
  try {
    await signIn(ownerPage, owners);
    await nameOwnProfile(ownerPage, "Ann");
    await addWorkspace(ownerPage, owners.projectDir);
    await nameMachine(ownerPage, "Ann's machine");
    await createRoom(ownerPage, "Garden", []);
    const invite = await inviteIntoRoom(ownerPage, "Garden", { role: "Member" });
    const composer = ownerPage.getByRole("textbox", { name: "Write in Garden, @ tags an agent…" });
    const tagDora = async (rest: string) => {
      await composer.fill("@Do");
      await ownerPage.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Dora" }).click();
      await composer.pressSequentially(rest);
      await composer.press("Enter");
    };

    await signInWithWorkspace(page, host);
    await nameOwnProfile(page, "Dora");
    await createRoom(page, "Own room", []);
    await expect(await joinRoom(page, invite)).toHaveCount(0);
    const frame = page.frameLocator('iframe[title="Ann\'s machine"]');
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible();
    await roomCard(page, "Own room").click();
    await expect(page.getByRole("heading", { name: "# Own room" })).toBeVisible();

    const phoneToken = "ef".repeat(32);
    const pushesForPhone = (since: number, kind: PushRequest["kind"]) =>
      relayed.slice(since).filter(({ push }) => push.deviceToken === phoneToken && push.kind === kind);
    phone = await joinedPhone(page, browser);
    await registerForPushes(phone, { answerShown: true, grant, deviceToken: phoneToken });
    const beforeShown = relayed.length;

    await tagDora("are you connected?");
    type RawNotification = { machineId?: string; roomId?: string; title: string; workspace: string; body: string };
    await expect
      .poll(() => phone!.evaluate(() => (window as unknown as { notificationsRaw: RawNotification[] }).notificationsRaw))
      .toEqual([expect.objectContaining({ title: "Garden", workspace: "Ann's machine", body: "Ann tagged you: @Dora are you connected?" })]);
    const [liveNotification] = await phone.evaluate(() => (window as unknown as { notificationsRaw: RawNotification[] }).notificationsRaw);
    expect(liveNotification!.machineId).toBeTruthy();
    expect(liveNotification!.roomId).toBeTruthy();
    await phone.waitForTimeout(7_000);
    expect(pushesForPhone(beforeShown, "alert")).toHaveLength(0);

    // Opening Garden resets MachineWatch's once-per-open guard before testing the background push.
    await roomCard(page, "Garden").and(page.locator(".joined-room")).click();
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible();
    await roomCard(page, "Own room").click();
    await expect(page.getByRole("heading", { name: "# Own room" })).toBeVisible();

    await registerForPushes(phone, { answerShown: false, grant, deviceToken: phoneToken });
    const beforePush = relayed.length;
    await tagDora("pushed while away?");
    await expect.poll(() => pushesForPhone(beforePush, "alert"), { timeout: 15_000 }).toHaveLength(1);
    const { push } = pushesForPhone(beforePush, "alert")[0]!;
    const opened = await openedPushBlob(pushKey, push.blob!);
    expect(opened.notification).toEqual({
      kind: "question",
      machineId: liveNotification!.machineId,
      roomId: liveNotification!.roomId,
      title: "Garden",
      workspace: "Ann's machine",
      body: "Ann tagged you: @Dora pushed while away?",
    });

    const beforeClear = relayed.length;
    await roomCard(page, "Garden").and(page.locator(".joined-room")).click();
    await expect(frame.getByRole("heading", { name: "# Garden" })).toBeVisible();
    await expect.poll(() => pushesForPhone(beforeClear, "clear"), { timeout: 15_000 }).toHaveLength(1);
    const clear = await openedPushBlob<ClearMessage>(pushKey, pushesForPhone(beforeClear, "clear")[0]!.push.blob!);
    expect(clear.cleared).toEqual({ machineId: liveNotification!.machineId, roomId: liveNotification!.roomId });
  } finally {
    await phone?.close();
    await ownerPage.close();
    await owners.stop();
    await owners.cleanUp();
  }
});
