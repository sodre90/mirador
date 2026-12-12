import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, addWorkspaceFromSidebar, createProfile, createRoom, literally, openNewRoom, openRoomMenu, openRoomSettings, removeWorkspace, roomCard, signIn, signInWithWorkspace, workspaceCard } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const promptsOf = { Builder: () => join(host.root, "builder-prompts"), Reviewer: () => join(host.root, "reviewer-prompts") };
const recordedPrompts = (agent: keyof typeof promptsOf) => readFileSync(promptsOf[agent](), "utf8");

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  Object.values(promptsOf).forEach((file) => writeFileSync(file(), ""));
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const roomComposer = (page: Page) => page.getByRole("textbox", { name: "Write in Launch, @ tags an agent…" });
const roomEntries = (page: Page) => page.locator(".room-timeline .room-entry");
const thread = (page: Page, agent: string) => page.getByRole("complementary", { name: `Thread of ${agent}` });
/** A message as an agent is sent it: a line with its number, its author's role and name and the time (and thread context when in a thread), then its text after "> ". */
const framed = (author: "Owner" | "Builder", text: string) => `#\\d+ \\[${author === "Owner" ? "owner" : "agent"}\\] ${author}, \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC(?: \\(in thread #[^)]+\\))?:\\n> ${literally(text)}\\n`;

async function write(page: Page, text: string) {
  await roomComposer(page).fill(text);
  await roomComposer(page).press("Enter");
}

async function tag(page: Page, agent: string, typed: string, rest: string) {
  await roomComposer(page).fill(typed);
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${agent}` }).click();
  await roomComposer(page).pressSequentially(rest);
  await roomComposer(page).press("Enter");
}

test("people write in a room, a tagged agent answers in its thread, and another agent catches up on all it missed", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  for (const agent of ["Builder", "Reviewer"] as const) {
    const profiles = await createProfile(page, agent, `OPENCODE_FAKE_ACP_PROMPTS=${promptsOf[agent]()}`, "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
  }

  await test.step("a room is made with both agents, in the workspace", async () => {
    await createRoom(page, "Launch", ["Builder", "Reviewer"]);
    await expect(page.getByRole("list", { name: "Agents" }).getByRole("listitem")).toHaveText(["◆ Builder", "◆ Reviewer"]);
    await expect(roomCard(page, "Launch").locator(".room-card-subline")).toHaveText("Builder, Reviewer");
  });

  await test.step("messages that tag no agent reach none", async () => {
    await write(page, "Morning all");
    await write(page, "The release is Friday");
    await expect(roomEntries(page).locator(".message")).toHaveText(["Morning all", "The release is Friday"]);
    expect(recordedPrompts("Builder")).toBe("");
    expect(recordedPrompts("Reviewer")).toBe("");
  });

  await test.step("a tagged agent answers inside its thread and shows a summary pill under the prompt in main chat", async () => {
    await tag(page, "Builder", "@Bu", "SAY Shipped it");
    const promptEntry = roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" });
    await expect(promptEntry.locator(".message .room-mention.agent.agent-opencode")).toHaveText("@Builder");
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("Builder");
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("Shipped it");
    await expect(roomEntries(page).locator(".message.agent")).toHaveCount(0);
    const prompt = recordedPrompts("Builder");
    expect(prompt).toContain('You are an attendee of the room "Launch"');
    expect(prompt).toContain("The room's other agents are Reviewer.");
    expect(prompt).toMatch(new RegExp(`${framed("Owner", "Morning all")}${framed("Owner", "The release is Friday")}${framed("Owner", "@Builder SAY Shipped it")}$`));
    expect(recordedPrompts("Reviewer")).toBe("");
    await expect(page.locator(".sidebar .workspace:not(.rooms) li")).toHaveCount(0);
  });

  await test.step("the thread shows the agent's work, keeps untagged chat quiet, and wakes the agent on a tagged follow-up", async () => {
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    await expect(thread(page, "Builder").locator(".tool-title")).toHaveText(["Read the room"]);
    await expect(thread(page, "Builder").locator(".message.agent")).toHaveText(["Shipped it"]);
    const builderThread = thread(page, "Builder");
    const followUp = builderThread.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    await followUp.fill("Just a quick note between humans");
    await followUp.press("Enter");
    await expect(builderThread).toContainText("Just a quick note between humans");
    await expect(builderThread.locator(".message.agent")).toHaveText(["Shipped it"]);

    await builderThread.locator(".room-thread-tag-chip", { hasText: "@Builder" }).click();
    await followUp.pressSequentially("SAY Notes written");
    await followUp.press("Enter");
    await expect(builderThread.locator(".message.agent")).toHaveText(["Shipped it", "Notes written"]);
    await expect(roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary")).toContainText("Notes written");
    await expect(roomEntries(page).locator(".message.agent")).toHaveCount(0);
    expect(recordedPrompts("Builder").match(/Morning all/g)).toHaveLength(1);
    await builderThread.getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("another agent tagged in main chat catches up on main messages without leaking another agent's thread", async () => {
    await tag(page, "Reviewer", "@Re", "SAY Looks good");
    await expect(roomEntries(page).filter({ hasText: "@Reviewer SAY Looks good" }).locator(".room-thread-summary")).toContainText("Looks good");
    const prompt = recordedPrompts("Reviewer");
    expect(prompt).toContain("[owner] Owner tagged you there.");
    for (const [author, text] of [
      ["Owner", "Morning all"],
      ["Owner", "The release is Friday"],
      ["Owner", "@Builder SAY Shipped it"],
    ] as const)
      expect(prompt).toMatch(new RegExp(framed(author, text)));
    expect(prompt).not.toContain("Just a quick note between humans");
    expect(prompt).not.toContain("Notes written");
    expect(prompt).toMatch(new RegExp(`${framed("Owner", "@Reviewer SAY Looks good")}$`));
  });

  await test.step("after a reload the room shows top-level messages and thread summaries, and its agents' conversations stay out of the sidebar", async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "# Launch" })).toBeVisible();
    await expect(roomEntries(page).locator(".message")).toHaveText(["Morning all", "The release is Friday", "@Builder SAY Shipped it", "@Reviewer SAY Looks good"]);
    await expect(page.locator(".sidebar .workspace:not(.rooms) li")).toHaveCount(0);
    await expect(page.locator(".sidebar")).not.toContainText("Launch: Builder");
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    await expect(thread(page, "Builder").locator(".tool-title")).toHaveText(["Read the room", "Read the room"]);
    await expect(thread(page, "Builder").locator(".message.agent")).toHaveText(["Shipped it", "Notes written"]);
    await thread(page, "Builder").getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("sharing a thread answer posts it to the main room with a clamped multi-line quote, and unsharing removes it", async () => {
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    const builderThread = thread(page, "Builder");
    await builderThread.locator(".room-thread-tag-chip", { hasText: "@Builder" }).click();
    const followUp = builderThread.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    await followUp.fill("@Builder first line of the quoted prompt\nsecond line of the quoted prompt\n\nfourth line should stay hidden\nSAY Clamped quote");
    await followUp.press("Enter");
    await expect(builderThread.locator(".message.agent")).toHaveText(["Shipped it", "Notes written", "Clamped quote"]);
    await expect(roomEntries(page).locator(".message.agent")).toHaveCount(0);

    const shareButton = builderThread.locator(".room-thread-turn", { hasText: "Clamped quote" }).locator(".room-thread-share-row").getByRole("button", { name: "Share to room" });
    await shareButton.click();
    const clampedAnswer = roomEntries(page).filter({ has: page.locator(".message.agent", { hasText: "Clamped quote" }) });
    await expect(clampedAnswer).toBeVisible();
    await expect(clampedAnswer.locator(".room-shared-origin")).toHaveText("Shared from thread #3");
    const quote = clampedAnswer.locator(".room-quote");
    await expect(quote).toContainText("second line of the quoted prompt");
    const metrics = await quote.evaluate((el) => {
      const author = el.querySelector<HTMLElement>(".room-quote-author")!;
      const text = el.querySelector<HTMLElement>(".room-quote-text")!;
      const quoteStyle = getComputedStyle(el);
      const lineHeight = author.getBoundingClientRect().height;
      const paddingY = parseFloat(quoteStyle.paddingTop) + parseFloat(quoteStyle.paddingBottom);
      return {
        lineHeight,
        textHeight: text.getBoundingClientRect().height,
        quoteHeight: el.getBoundingClientRect().height,
        paddingY,
        scrollHeight: text.scrollHeight,
        clientHeight: text.clientHeight,
      };
    });
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    expect(Math.abs(metrics.textHeight - 3 * metrics.lineHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.quoteHeight - (metrics.textHeight + metrics.paddingY))).toBeLessThanOrEqual(1);

    await builderThread.locator(".room-thread-turn", { hasText: "Clamped quote" }).locator(".room-thread-share-row").getByRole("button", { name: "Shared to room" }).click();
    await expect(roomEntries(page).locator(".message.agent")).toHaveCount(0);
    await builderThread.getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("a follow-up in an agent's thread can tag another agent or the thread's own agent, keeping both answers in that thread", async () => {
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    const builderThread = thread(page, "Builder");
    const followUp = builderThread.getByRole("textbox", { name: "Reply in thread — tag @Builder to ask it…" });
    const builderPromptsBefore = recordedPrompts("Builder");

    await followUp.fill("@");
    const tagMenu = builderThread.getByRole("listbox", { name: "Agents and people of the room" });
    await expect(tagMenu.getByRole("option").locator(".room-tag-name")).toHaveText(["@Builder", "@Reviewer"]);
    await tagMenu.getByRole("option", { name: "@Reviewer" }).click();
    await followUp.pressSequentially("SAY Reviewed in thread");
    await followUp.press("Enter");

    await expect(builderThread.locator(".message.agent")).toHaveText(["Shipped it", "Notes written", "Clamped quote", "Reviewed in thread"]);
    expect(recordedPrompts("Builder")).toBe(builderPromptsBefore);

    await followUp.fill("@Bu");
    await tagMenu.getByRole("option", { name: "@Builder" }).click();
    await followUp.pressSequentially("SAY Tagged myself");
    await followUp.press("Enter");

    await expect(builderThread.locator(".message.agent")).toHaveText(["Shipped it", "Notes written", "Clamped quote", "Reviewed in thread", "Tagged myself"]);

    await page.reload();
    await expect(page.getByRole("heading", { name: "# Launch" })).toBeVisible();
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    await expect(thread(page, "Builder").locator(".message.agent")).toHaveText(["Shipped it", "Notes written", "Clamped quote", "Reviewed in thread", "Tagged myself"]);
    await thread(page, "Builder").getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("a message longer than a room holds stays in the composer, which says so", async () => {
    const composer = page.locator(".room-composer").first();
    const longest = "x".repeat(20_000);
    await roomComposer(page).fill(`${longest}y`);
    await expect(composer.locator(".room-message-too-long")).toHaveText("20,001 characters: a room message holds at most 20,000.");
    await expect(composer.getByRole("button", { name: "Send" })).toBeDisabled();
    await roomComposer(page).press("Enter");
    await expect(roomComposer(page)).toHaveValue(`${longest}y`);
    await roomComposer(page).fill(`  ${longest}  `);
    await expect(composer.locator(".room-message-too-long")).toHaveCount(0);
    await expect(composer.getByRole("button", { name: "Send" })).toBeEnabled();
    await roomComposer(page).fill("");
  });

  await test.step("clearing a room agent's context from its chip starts a fresh session without replaying earlier messages", async () => {
    const promptsBefore = recordedPrompts("Builder").length;
    await page.getByRole("list", { name: "Agents" }).getByRole("button", { name: /Builder/ }).click();
    const card = page.getByRole("dialog", { name: "Builder" });
    await card.getByRole("button", { name: "Clear context" }).click();
    await expect(card).toHaveCount(0);

    await tag(page, "Builder", "@Bu", "SAY Fresh start");
    const freshEntry = roomEntries(page).filter({ hasText: "@Builder SAY Fresh start" });
    await expect(freshEntry.locator(".room-thread-summary")).toContainText("Fresh start");

    const promptAfterClear = recordedPrompts("Builder").slice(promptsBefore);
    expect(promptAfterClear).toContain('You are an attendee of the room "Launch"');
    expect(promptAfterClear).toContain("@Builder SAY Fresh start");
    expect(promptAfterClear).not.toContain("Morning all");
    expect(promptAfterClear).not.toContain("The release is Friday");
  });

  await test.step("a thread whose original agent was removed from the room still opens, shows in Threads, and lets you tag a remaining agent", async () => {
    const removeAgent = async (name: string) => {
      await page.locator(".room-header:visible").getByRole("button", { name: "Room settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Room settings" });
      await dialog.getByRole("tab", { name: "Agents" }).click();
      await dialog.getByRole("button", { name: `Settings of ${name}` }).click();
      await dialog.getByRole("button", { name: `Remove ${name}` }).click();
      await dialog.getByRole("button", { name: `Confirm: Remove ${name}` }).click();
      await dialog.getByRole("button", { name: "Close" }).click();
    };

    await removeAgent("Builder");
    const removedNotice = page.locator('.room-event-entry[data-agent-event="removed"]');
    await expect(removedNotice.locator(".room-event-text")).toHaveText(["Builder was removed from the room"]);
    await expect(removedNotice.locator(".room-message-seq")).toHaveCount(0);
    const removedLayout = await removedNotice.evaluate((entry) => {
      const body = entry.querySelector(".room-event-body");
      const text = entry.querySelector(".room-event-text");
      const time = entry.querySelector(".timestamp");
      if (!body || !text || !time) return null;
      const textBox = text.getBoundingClientRect();
      const timeBox = time.getBoundingClientRect();
      return {
        flexDirection: getComputedStyle(body).flexDirection,
        sameRow: Math.abs(textBox.top - timeBox.top) < 8 && timeBox.left >= textBox.right,
      };
    });
    expect(removedLayout).toEqual({ flexDirection: "row", sameRow: true });

    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    const goneThread = page.getByRole("complementary", { name: "Thread of Builder" });
    await expect(goneThread).toBeVisible();
    await expect(goneThread.locator(".message.agent")).toHaveText([
      "Shipped it",
      "Notes written",
      "Clamped quote",
      "Reviewed in thread",
      "Tagged myself",
    ]);

    const followUp = goneThread.getByRole("textbox", { name: "Tag an agent with @ to follow up…" });
    await followUp.fill("@");
    const tagMenu = goneThread.getByRole("listbox", { name: "Agents and people of the room" });
    await expect(tagMenu.getByRole("option").locator(".room-tag-name")).toHaveText(["@Reviewer"]);
    await tagMenu.getByRole("option", { name: "@Reviewer" }).click();
    await followUp.pressSequentially("SAY Still open after removal");
    await followUp.press("Enter");
    await expect(goneThread.locator(".message.agent")).toHaveText([
      "Shipped it",
      "Notes written",
      "Clamped quote",
      "Reviewed in thread",
      "Tagged myself",
      "Still open after removal",
    ]);
    await goneThread.getByRole("button", { name: "Close thread" }).click();

    await page.locator(".room-header .room-threads-button").click();
    const threadsPanel = page.getByRole("complementary", { name: "Threads" });
    await expect(threadsPanel.locator(".room-threads-card")).toHaveCount(3);
    await expect(threadsPanel).not.toContainText("An agent no longer in the room");
    await threadsPanel.locator(".room-threads-card", { hasText: "Builder" }).first().click();
    await expect(goneThread).toBeVisible();
    await goneThread.getByRole("button", { name: "Close thread" }).click();

    await removeAgent("Reviewer");
    await expect(page.locator('.room-event-entry[data-agent-event="removed"]')).toHaveCount(2);
    await roomEntries(page).filter({ hasText: "@Builder SAY Shipped it" }).locator(".room-thread-summary-main").click();
    await expect(goneThread).toBeVisible();
    await expect(goneThread.locator(".message.agent")).toHaveText([
      "Shipped it",
      "Notes written",
      "Clamped quote",
      "Reviewed in thread",
      "Tagged myself",
      "Still open after removal",
    ]);
    await expect(goneThread.getByRole("textbox")).toHaveCount(0);
    await goneThread.getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("the room's settings open from its bar, and deleting the room on their General page takes it away", async () => {
    await page.locator(".room-header:visible").getByRole("button", { name: "Room settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Room settings" });
    await expect(dialog.getByRole("tab", { name: "People" })).toHaveAttribute("aria-selected", "true");
    await dialog.getByRole("tab", { name: "General" }).click();
    await dialog.getByRole("button", { name: "Delete room" }).click();
    await dialog.getByRole("button", { name: "Confirm: Delete room" }).click();
    await expect(page.locator(".sidebar .rooms li")).toHaveCount(0);
    await expect(page.getByText("No conversation selected")).toBeVisible();
  });
});

test("a workspace a room works in stays until the room moves to another, where its agent starts afresh and is introduced again", async ({ page }) => {
  const elsewhere = join(host.root, "elsewhere");
  /** The fake agent's answer to FOLDER, which names the folder as the operating system resolves it. */
  const workingIn = (folder: string) => `Working in ${realpathSync.native(folder)}`;
  const moverPrompts = join(host.root, "mover-prompts");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(moverPrompts, "");
  await signInWithWorkspace(page, host);
  await addWorkspaceFromSidebar(page, elsewhere);
  const profiles = await createProfile(page, "Mover", `OPENCODE_FAKE_ACP_PROMPTS=${moverPrompts}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await test.step("New room shows the workspace under the name before More options opens", async () => {
    const dialog = await openNewRoom(page);
    await expect(dialog.getByRole("combobox", { name: /^Workspace/ })).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "Ask for everything" })).toBeHidden();
    await expect(dialog.locator("form > .room-field").nth(1)).toContainText("Workspace");
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  await createRoom(page, "Moving", ["Mover"], { workspace: "elsewhere" });
  const composer = page.getByRole("textbox", { name: "Write in Moving, @ tags an agent…" });
  const tagMover = async (rest: string) => {
    await composer.fill("@Mo");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Mover" }).click();
    await composer.pressSequentially(rest);
    await composer.press("Enter");
  };

  await test.step("the room's ⋯ opens a menu that invites someone, opens its settings and deletes it once asked again, and the list has no Invited heading while there is no invited room", async () => {
    await expect(page.getByRole("heading", { name: "Invited" })).toHaveCount(0);
    const menu = await openRoomMenu(page, "Moving");
    await expect(menu.getByRole("menuitem")).toHaveText(["Invite someone", "Room settings", "Delete room"]);
    await menu.getByRole("menuitem", { name: "Invite someone" }).click();
    const invite = page.getByRole("dialog", { name: "Invite to Moving" });
    await expect(invite).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(invite).toHaveCount(0);
    await expect(menu).toHaveCount(0);

    const newRoom = await openNewRoom(page);
    const findAgent = newRoom.getByRole("combobox", { name: "Find an agent" });
    const chosen = newRoom.getByRole("list", { name: "Agents" }).getByRole("button", { name: /^Remove / });
    while ((await chosen.count()) > 0) await chosen.first().click();
    await findAgent.fill("Mov");
    await expect(newRoom.getByRole("listbox")).toBeVisible();
    await findAgent.press("Escape");
    await expect(newRoom.getByRole("listbox")).toHaveCount(0);
    await expect(newRoom).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(newRoom).toHaveCount(0);

    await createRoom(page, "Brief", ["Mover"]);
    await openRoomMenu(page, "Brief");
    await page.getByRole("menuitem", { name: "Delete room" }).click();
    await expect(page.getByRole("menuitem", { name: "Confirm: Delete room" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: "Confirm: Delete room" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Delete room" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: "Delete room" })).toHaveCount(0);
    await expect(roomCard(page, "Brief")).toBeVisible();
    await openRoomMenu(page, "Brief");
    await page.getByRole("menuitem", { name: "Delete room" }).click();
    await page.getByRole("menuitem", { name: "Confirm: Delete room" }).click();
    await expect(roomCard(page, "Brief")).toHaveCount(0);
    await roomCard(page, "Moving").click();
  });

  await test.step("the empty room offers its agents to tag, says only tags reach them, and invites people", async () => {
    const empty = page.getByRole("region", { name: "Nothing written yet" });
    await expect(empty.locator("p")).toHaveText(["Tag an agent to give it a task.", "A message reaches an agent only when it tags it with @."]);
    await expect(empty.getByRole("list", { name: "Tag an agent to give it a task." }).getByRole("button")).toHaveAccessibleName("@Mover");
    await empty.getByRole("button", { name: "Invite people" }).click();
    const invite = page.getByRole("dialog", { name: "Invite to Moving" });
    await expect(invite.getByRole("alert")).toHaveText("Peer to peer is off on this machine. No other machine reaches this one yet. Give it an address in Settings → Devices.");
    await expect(invite.getByRole("button", { name: "Copy invite" })).toBeDisabled();
    await invite.getByRole("button", { name: "Cancel" }).click();
    await expect(invite).toHaveCount(0);
    await composer.fill("first ");
    await empty.getByRole("button", { name: "@Mover" }).click();
    await expect(composer).toHaveValue("first @Mover ");
    await expect(composer).toBeFocused();
    await composer.fill("");
    await empty.getByRole("button", { name: "@Mover" }).click();
    await expect(composer).toHaveValue("@Mover ");
    await expect(composer).toBeFocused();
    await composer.pressSequentially("FOLDER");
    await composer.press("Enter");
    await expect(roomEntries(page).first().locator(".room-thread-summary")).toContainText(workingIn(elsewhere));
    await expect(empty).toHaveCount(0);
  });

  await test.step("removing the room's workspace is refused, naming the room", async () => {
    await removeWorkspace(workspaceCard(page, elsewhere));
    await expect(page.locator(".notices .notice")).toContainText("Rooms work in this workspace: Moving. Give each another workspace in its settings, or delete it, before you remove this one.");
    await expect(workspaceCard(page, elsewhere)).toBeVisible();
  });

  await test.step("the room moves to another workspace, and its old one can go", async () => {
    const settings = await openRoomSettings(page, "Moving", "General");
    await settings.getByRole("combobox", { name: /^Workspace/ }).selectOption({ label: "project" });
    await settings.getByRole("button", { name: "Close" }).click();
    await removeWorkspace(workspaceCard(page, elsewhere));
    await expect(workspaceCard(page, elsewhere)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "# Moving" })).toBeVisible();
  });

  await test.step("its agent starts afresh in the new workspace, introduced to the room again with its scoped history", async () => {
    const promptsBefore = readFileSync(moverPrompts, "utf8").length;
    await tagMover("FOLDER");
    await expect(roomEntries(page).last().locator(".room-thread-summary")).toContainText(workingIn(host.projectDir));
    const sentAfresh = readFileSync(moverPrompts, "utf8").slice(promptsBefore);
    expect(sentAfresh).toContain('You are an attendee of the room "Moving"');
    expect(sentAfresh).toMatch(new RegExp(`> @Mover FOLDER\\n#\\d+ \\[owner\\] Owner, [^\\n]*\\n> @Mover FOLDER\\n$`));
  });
});

test("while an agent works in a room thread, the room shows its live progress inline, at the bottom with its task, and in the Threads panel", async ({ page }) => {
  const holdFile = join(host.root, "hold-live-tool");
  const checkerPrompts = join(host.root, "checker-prompts");
  writeFileSync(checkerPrompts, "");
  await signInWithWorkspace(page, host);
  const profiles = await createProfile(page, "Checker", `OPENCODE_FAKE_ACP_PROMPTS=${checkerPrompts}`, "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, "Clusters", ["Checker"]);
  const composer = page.getByRole("textbox", { name: "Write in Clusters, @ tags an agent…" });

  await test.step("a working agent shows its current tool and tool count in the working row and in the Threads header button", async () => {
    await composer.fill("@Ch");
    await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Checker" }).click();
    await composer.pressSequentially(`check Tomi's clusters HOLDTOOL Check_clusters ${holdFile} SAY All green`);
    await composer.press("Enter");

    const dock = page.locator(".room-active-dock");
    await expect(dock.locator(".room-active-dock-title")).toHaveText("1 active task in this room");
    const workingRow = dock.locator(".room-thread-line");
    await expect(workingRow.locator("> span")).toHaveText("Checker is working…");
    await expect(workingRow.locator(".room-working-origin")).toHaveText("on #1");
    await expect(workingRow.locator(".room-working-progress")).toHaveText("Check clusters · 2 tool calls");
    await expect(workingRow.locator(".room-thread-count")).toHaveText("1 message");
    await expect(workingRow.locator(".room-working-task")).toHaveCount(0);
    await expect(page.locator(".room-header .room-threads-button")).toHaveText("Threads (1 active)");
  });

  await test.step("once another message arrives, the prompt gets an inline active thread chip and the pinned dock names and links back to the task", async () => {
    await composer.fill("Meanwhile in the room");
    await composer.press("Enter");

    const promptEntry = roomEntries(page).filter({ hasText: "check Tomi's clusters" });
    const inlineChip = promptEntry.locator(".room-inline-thread");
    await expect(inlineChip).toBeVisible();
    await expect(inlineChip).toContainText("Checker");
    await expect(inlineChip).toContainText("Check clusters · 2 tool calls");
    await expect(inlineChip).toContainText("1 message");

    const workingRow = page.locator(".room-active-dock .room-thread-line");
    await expect(workingRow.locator(".room-working-task")).toContainText("check Tomi's clusters");
    const origin = workingRow.locator(".room-working-origin");
    await expect(origin).toHaveText("on #1");
    await origin.click();
    await expect(promptEntry).toHaveClass(/\bhighlighted\b/);

    await inlineChip.click();
    await expect(thread(page, "Checker")).toBeVisible();
    await expect(inlineChip).toContainText("Thread open");
    await thread(page, "Checker").getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("the Threads panel lists active threads first, shows message counts on answers and cards, and moves threads to Recent once answered", async () => {
    await page.locator(".room-header .room-threads-button").click();
    const panel = page.getByRole("complementary", { name: "Threads" });
    await expect(panel.getByRole("region", { name: "Active" }).locator(".room-threads-card")).toHaveCount(1);
    await expect(panel.getByRole("region", { name: "Active" })).toContainText("check Tomi's clusters");
    await expect(panel.getByRole("region", { name: "Active" })).toContainText("Check clusters · 2 tool calls");
    await expect(panel.getByRole("region", { name: "Active" })).toContainText("1 message");

    writeFileSync(holdFile, "");
    const promptEntry = roomEntries(page).filter({ hasText: "check Tomi's clusters" });
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("All green");
    await expect(promptEntry.locator(".room-thread-count")).toHaveText("2 messages");
    await expect(page.locator(".room-header .room-threads-button")).toHaveText("Threads (1)");
    await expect(panel.getByRole("region", { name: "Active" })).toHaveCount(0);
    await expect(panel.getByRole("region", { name: "Recent" }).locator(".room-threads-card")).toHaveCount(1);
    await expect(panel.getByRole("region", { name: "Recent" })).toContainText("2 messages");

    await panel.getByRole("region", { name: "Recent" }).locator(".room-threads-card").click();
    await expect(thread(page, "Checker")).toBeVisible();
    await expect(thread(page, "Checker").locator(".message.agent")).toHaveText(["All green"]);
    const checkerThread = thread(page, "Checker");
    await checkerThread.locator(".room-thread-tag-chip", { hasText: "@Checker" }).click();
    const followUp = checkerThread.getByRole("textbox", { name: "Reply in thread — tag @Checker to ask it…" });
    await followUp.pressSequentially("SAY Checked again");
    await followUp.press("Enter");
    await expect(promptEntry.locator(".room-thread-count")).toHaveText("4 messages");
    await checkerThread.getByRole("button", { name: "Close thread" }).click();
  });

  await test.step("follow-ups after an answer show working and queued indicators under their own turns, in the thread header, on the agent chip, and in the Threads panel", async () => {
    const holdFollowUp = join(host.root, "hold-follow-up");
    const promptEntry = roomEntries(page).filter({ hasText: "check Tomi's clusters" });
    await promptEntry.locator(".room-thread-summary-main").click();
    const checkerThread = thread(page, "Checker");
    const followUp = checkerThread.getByRole("textbox", { name: "Reply in thread — tag @Checker to ask it…" });
    await checkerThread.locator(".room-thread-tag-chip", { hasText: "@Checker" }).click();
    await followUp.pressSequentially(`fix them HOLDTOOL Fix_clusters ${holdFollowUp} SAY Fixed them`);
    await followUp.press("Enter");
    await checkerThread.locator(".room-thread-tag-chip", { hasText: "@Checker" }).click();
    await followUp.pressSequentially("what else? SAY Answered second");
    await followUp.press("Enter");

    const fixTurn = checkerThread.locator(".room-thread-turn", { hasText: "fix them" });
    const queuedTurn = checkerThread.locator(".room-thread-turn", { hasText: "what else?" });
    await expect(fixTurn.locator(".working")).toHaveText("Checker is working…");
    await expect(fixTurn.locator(".room-working-progress")).toHaveText("Fix clusters · 2 tool calls");
    await expect(queuedTurn.locator(".working.queued")).toHaveText("Checker answers after its current task.");
    await expect(checkerThread.locator(".room-thread-working-pill")).toContainText("Fix clusters · 2 tool calls");
    await expect(page.locator(".room-header .agent-chip", { hasText: "Checker" }).locator(".room-working-dot")).toBeVisible();

    await page.locator(".room-header .room-threads-button").click();
    const panel = page.getByRole("complementary", { name: "Threads" });
    const activeCard = panel.getByRole("region", { name: "Active" }).locator(".room-threads-card.active");
    await expect(activeCard).toContainText("Fix clusters · 2 tool calls");

    writeFileSync(holdFollowUp, "");
    await expect(promptEntry.locator(".room-thread-summary")).toContainText("Answered second");
    await expect(page.locator(".room-header .agent-chip", { hasText: "Checker" }).locator(".room-working-dot")).toHaveCount(0);
    await panel.getByRole("button", { name: "Close threads" }).click();
  });

  await test.step("a human can start a thread on any room message, chat without waking agents, and tag an agent inside that thread", async () => {
    const promptEntry = roomEntries(page).filter({ hasText: "check Tomi's clusters" });
    await promptEntry.hover();
    const promptBodyBox = (await promptEntry.locator(".entry-body").boundingBox())!;
    const promptAuthorBox = (await promptEntry.locator(".author").boundingBox())!;
    const promptReplyBox = (await promptEntry.getByRole("button", { name: "Reply in thread" }).boundingBox())!;
    expect(promptReplyBox.y).toBeGreaterThanOrEqual(promptAuthorBox.y + promptAuthorBox.height - 1);
    expect(Math.abs(promptReplyBox.y + promptReplyBox.height - (promptBodyBox.y + promptBodyBox.height))).toBeLessThanOrEqual(2);
    expect(Math.abs(promptReplyBox.x + promptReplyBox.width - (promptBodyBox.x + promptBodyBox.width))).toBeLessThanOrEqual(2);

    await composer.fill("Let's discuss the rollout");
    await composer.press("Enter");
    const rootEntry = roomEntries(page).filter({ hasText: "Let's discuss the rollout" });
    await rootEntry.hover();
    await rootEntry.getByRole("button", { name: "Reply in thread" }).click();

    const humanThread = page.getByRole("complementary", { name: "Thread" });
    await expect(humanThread).toBeVisible();
    await expect(humanThread).toContainText("Write a reply to start this thread.");
    const replyBox = humanThread.getByRole("textbox", { name: "Reply in thread, @ tags an agent…" });
    await replyBox.fill("Can we ship Thursday?");
    await replyBox.press("Enter");

    await expect(humanThread.locator(".message.user")).toHaveText(["Let's discuss the rollout", "Can we ship Thursday?"]);
    await expect(rootEntry.locator(".room-thread-count")).toHaveText("2 messages");

    await replyBox.fill("@Ch");
    await humanThread.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Checker" }).click();
    await replyBox.pressSequentially("SAY Thursday works");
    await replyBox.press("Enter");

    await expect(humanThread.locator(".message.agent")).toHaveText(["Thursday works"]);
    await expect(rootEntry.locator(".room-thread-count")).toHaveText("4 messages");

    await page.reload();
    await expect(page.getByRole("heading", { name: "# Clusters" })).toBeVisible();
    await expect(roomEntries(page).filter({ hasText: "Let's discuss the rollout" }).locator(".room-thread-count")).toHaveText("4 messages");
    await roomEntries(page).filter({ hasText: "Let's discuss the rollout" }).locator(".room-thread-summary-main").click();
    await expect(page.getByRole("complementary", { name: "Thread" }).locator(".message.user")).toContainText(["Let's discuss the rollout", "Can we ship Thursday?"]);
    await expect(page.getByRole("complementary", { name: "Thread" }).locator(".message.agent")).toHaveText(["Thursday works"]);
  });
});
