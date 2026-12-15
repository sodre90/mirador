import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeClaudeApi, fakeClaudeEnvironment } from "./fake-claude-api.ts";
import { addWorkspace, bashPath, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, openRoomSettings, openSettings, reachedAtOwnPort, roomCard, signIn, whatItMeans, workspaceCard } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

test.describe.configure({ mode: "serial" });

const api = new FakeClaudeApi();
/** Ann's machine, with the room and its workspace. */
const owners = new TestHost({ environment: (port) => ({ ...reachedAtOwnPort(port), ...fakeClaudeEnvironment(api) }) });
/** Mia's own Mirador, which joins Ann's room and brings a Claude agent of hers to work in the room's workspace. */
const mias = new TestHost({ environment: (port) => ({ ...reachedAtOwnPort(port), ...fakeClaudeEnvironment(api) }), fakePrograms: true });
/** Where the spec leaves its screenshots of the bring dialog, the cards and the thread, when asked to. */
const screenshotsDir = process.env.ROOMS_BROUGHT_SCREENSHOTS;

const MIAS_SECRET = "SECRET-ON-MIAS-COMPUTER";
const inRoomsWorkspace = (...path: string[]) => join(owners.projectDir, ...path);
/** The end of a folder's path, which `pwd` prints alike everywhere: Git Bash on Windows starts it /c/Users/runneradmin, not C:\Users\RUNNER~1. */
const folderAsTheShellEndsIt = (folder: string) => `${basename(dirname(folder))}/${basename(folder)}`;
const coderFolders = () => readdirSync(join(mias.dataDir, "brought-agents"));

let ann: Page;
let mia: Page;
/** Those Ann let into her machine before; none is in the room yet. */
let admitted: Record<"Pat" | "Gus" | "Max", ReturnType<TestHost["admitPerson"]>>;

test.beforeAll(async ({ browser }) => {
  writeBunProgram(mias.fakeProgramsDir, "codex", join(import.meta.dirname, "fake-acp-agent.ts"));
  api.limited = false;
  await api.start();
  await Promise.all([owners.start(), mias.start()]);
  admitted = { Pat: owners.admitPerson("Pat"), Gus: owners.admitPerson("Gus"), Max: owners.admitPerson("Max") };
  writeFileSync(inRoomsWorkspace("notes.txt"), "Sow the beets\n");
  writeFileSync(join(mias.projectDir, "secret.txt"), `${MIAS_SECRET}\n`);
  if (screenshotsDir) mkdirSync(screenshotsDir, { recursive: true });
  ann = await (await browser.newContext()).newPage();
  mia = await (await browser.newContext()).newPage();
});
test.afterAll(async () => {
  await Promise.all([owners.stop(), mias.stop()]);
  await Promise.all([owners.cleanUp(), mias.cleanUp()]);
  api.stop();
});

const screenshot = async (page: Page, name: string) => {
  if (screenshotsDir) await page.screenshot({ path: join(screenshotsDir, `${name}.png`) });
};

const composer = (page: Page) => page.getByRole("textbox", { name: "Write in Garden, @ tags an agent…" });
const agentChip = (page: Page) => page.locator(".room-header .agent-chip", { hasText: "Coder (Mia)" });
const answersOfCoder = (page: Page) => page.locator(".room-timeline .room-entry").filter({ has: page.locator(".room-thread-summary", { hasText: "Coder (Mia)" }) });
const accessCard = (page: Page) => page.locator("[data-workspace-access-asked]");
const callCard = (page: Page) => page.locator("[data-workspace-call-asked]");
const thread = (page: Page) => page.locator(".room-thread");
const callsInThread = (page: Page) => thread(page).locator("[data-workspace-call]");

const joinedCard = () => roomCard(mia, "Garden").and(mia.locator(".joined-room"));

async function chooseInMenuOfJoinedRoom(item: string) {
  await joinedCard().hover();
  await joinedCard().getByRole("button", { name: "More for Garden" }).click();
  await mia.getByRole("menuitem", { name: item, exact: true }).click();
}

async function takeOutOfJoinedRoom(agent: string) {
  await chooseInMenuOfJoinedRoom(`Take out ${agent}`);
  await mia.getByRole("menuitem", { name: `Confirm: Take out ${agent}` }).click();
}

async function bringDialog(profile: string) {
  await chooseInMenuOfJoinedRoom("Bring an agent…");
  const dialog = mia.getByRole("dialog", { name: "Bring an agent into Garden" });
  await dialog.getByRole("combobox", { name: /^Agent/ }).selectOption({ label: profile });
  await dialog.getByRole("combobox", { name: /^Workspace/ }).selectOption({ label: "The room's workspace, on Ann's machine" });
  await dialog.getByLabel("Any time").check();
  return dialog;
}

async function bringCoder() {
  const dialog = await bringDialog("Coder");
  await dialog.getByRole("button", { name: "Bring", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Ann gives Mia's agent a task, which its model answers by calling the tools of these `CALL ` lines. */
async function giveTask(words: string, calls: string) {
  api.callsWhenSaid.set(words, calls);
  await composer(ann).fill("@Co");
  await ann.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Coder (Mia)" }).click();
  await composer(ann).fill(`@Coder (Mia) ${words}`);
  await composer(ann).press("Enter");
}

const openThreadOf = (page: Page, task: string) =>
  page.locator(".room-timeline .room-entry", { hasText: task }).last().locator(".room-thread-summary-main").click();

const lastAnswer = (page: Page) => answersOfCoder(page).last().locator(".room-thread-summary-preview");

async function makeProfile(page: Page, name: string, agent?: string) {
  const profiles = await createProfile(page, name, "", "", agent);
  await profiles.getByRole("button", { name: "Close" }).click();
}

test("Mia brings her Claude agent to work in the room's workspace, and nothing of her computer comes with it", async () => {
  await signIn(ann, owners);
  await nameOwnProfile(ann, "Ann");
  await addWorkspace(ann, owners.projectDir);
  await nameMachine(ann, "Ann's machine");
  await makeProfile(ann, "Claude");
  await createRoom(ann, "Garden", ["Claude"]);
  const invite = await inviteIntoRoom(ann, "Garden", { role: "Member" });

  await signIn(mia, mias);
  await nameOwnProfile(mia, "Mia");
  await addWorkspace(mia, mias.projectDir);
  await makeProfile(mia, "Other", "Codex");
  await makeProfile(mia, "Coder");
  await expect(await joinRoom(mia, invite)).toHaveCount(0);

  await test.step("the dialog defaults to the room's workspace and a profile that works there, and says what it means", async () => {
    await chooseInMenuOfJoinedRoom("Bring an agent…");
    const dialog = mia.getByRole("dialog", { name: "Bring an agent into Garden" });
    await expect(dialog.getByRole("combobox", { name: /^Workspace/ })).toHaveValue("");
    await expect(dialog.getByRole("combobox", { name: /^Agent/ }).locator("option:checked")).toHaveText("Claude Code");
    await expect(dialog.getByRole("button", { name: "Bring", exact: true })).toBeEnabled();
    await dialog.getByRole("combobox", { name: /^Agent/ }).selectOption({ label: "Other" });
    await expect(dialog).not.toContainText("Only Claude Code, pi and opencode profiles");
    await expect(dialog.getByRole("button", { name: "Bring", exact: true })).toBeEnabled();
    await dialog.getByRole("combobox", { name: /^Agent/ }).selectOption({ label: "Coder" });
    await dialog.getByLabel("Any time").check();
    await expect(dialog).not.toContainText("Only Claude Code, pi and opencode profiles");
    const meaning = (await whatItMeans(mia, dialog)).join("\n");
    expect(meaning).toContain("has nothing else of this computer: no files, no commands");
    expect(meaning).toContain("tells the agent your account's email address");
    expect(meaning).toContain("they allow each change and each command");
    await screenshot(mia, "workspace-bring-dialog");
    await dialog.getByRole("button", { name: "Bring", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(joinedCard()).toContainText("Coder (room's workspace)");
  });

  await test.step("its conversation is in a workspace of its own with an empty folder, which no list shows, as the room is where it works", async () => {
    await expect(mia.locator(".sidebar .workspace", { hasText: "Garden · Ann's machine" })).toHaveCount(0);
    await expect.poll(() => coderFolders()).toHaveLength(1);
    expect(readdirSync(join(mias.dataDir, "brought-agents", coderFolders()[0]!))).toEqual([]);
  });

  await test.step("which is no workspace of hers to bring another agent to work in", async () => {
    const dialog = await bringDialog("Coder");
    await expect(dialog.getByRole("combobox", { name: /^Workspace/ }).locator("option")).toHaveText(["The room's workspace, on Ann's machine", basename(mias.projectDir)]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test("Ann lets it in, and it reads the room's workspace, changes a file and runs a command there, each only after her OK", async () => {
  await test.step("before she does, its call is refused", async () => {
    await roomCard(ann, "Garden").click();
    await expect(accessCard(ann)).toContainText("Coder (Mia) asks to work in this room's workspace");
    await expect(accessCard(ann)).toContainText("each change and each command asks first");
    await expect(agentChip(ann)).toHaveAttribute("data-hint", "On Mia's computer · Waits to be let into this room's workspace");
    await ann.locator(".room-here-count").click();
    await expect(ann.locator(".room-people .room-people-agent-workspace")).toHaveText("Waits to be let into this room's workspace");
    await ann.keyboard.press("Escape");
    await screenshot(ann, "workspace-access-card");
    await giveTask("COUNT THE BEDS", 'CALL mcp__canvas__room_read {"path":"notes.txt"}');
    await expect(lastAnswer(ann)).toContainText("has not let you work in its workspace", { timeout: 60_000 });
    await expect(agentChip(ann)).toHaveAttribute("data-workspace-scope", "pending");
    await openThreadOf(ann, "COUNT THE BEDS");
    await expect(thread(ann).locator('.room-entry .author .workspace-scope-pill[data-workspace-scope="pending"]')).toHaveText("Waiting for room workspace");
    await thread(ann).getByRole("button", { name: "Close thread" }).click();
    await expect(mia.locator('.invited-room-bar .brought-agent-capsule[data-workspace-scope="room"] .brought-work-toggle')).toHaveAttribute("data-hint", /\nRoom workspace$/);
  });

  await test.step("the model is offered the canvas and the room's workspace, and nothing else", async () => {
    const [, offered] = [...api.tools].find(([typed]) => typed.includes("COUNT THE BEDS"))!;
    expect(offered.toSorted()).toEqual(["ask", "room_edit", "room_read", "room_run", "show"].map((tool) => `mcp__canvas__${tool}`));
  });

  await test.step("let in, it reads a file", async () => {
    await accessCard(ann).getByRole("button", { name: "Let it work here" }).click();
    await expect(accessCard(ann)).toHaveCount(0);
    const allowedNotice = ann.locator('.room-event-entry[data-workspace-decision="allowed"]');
    await expect(allowedNotice).toContainText("Ann let Coder (Mia) work in this room's workspace");
    await expect(allowedNotice.locator(".room-message-seq")).toHaveCount(0);
    const noticeLayout = await allowedNotice.evaluate((entry) => {
      const icon = entry.querySelector(".room-event-mark .line-icon");
      const body = entry.querySelector(".room-event-body");
      const text = entry.querySelector(".room-event-text");
      const time = entry.querySelector(".timestamp");
      if (!icon || !body || !text || !time) return null;
      const iconBox = icon.getBoundingClientRect();
      const textBox = text.getBoundingClientRect();
      const timeBox = time.getBoundingClientRect();
      return {
        iconVisible: iconBox.width > 0 && iconBox.height > 0,
        flexDirection: getComputedStyle(body).flexDirection,
        sameRow: Math.abs(textBox.top - timeBox.top) < 8 && timeBox.left >= textBox.right,
      };
    });
    expect(noticeLayout).toEqual({ iconVisible: true, flexDirection: "row", sameRow: true });
    await expect(mia.frameLocator('iframe[title="Ann\'s machine"]').locator('.room-event-entry[data-workspace-decision="allowed"]')).toContainText("Ann let Coder (Mia) work in this room's workspace");
    await expect(agentChip(ann)).toHaveAttribute("data-workspace-scope", "room");
    await expect(agentChip(ann)).toHaveAttribute("data-hint", "On Mia's computer · Works in this room's workspace");
    await ann.locator(".room-here-count").click();
    await expect(ann.locator(".room-people .room-people-agent-workspace")).toHaveText("Works in this room's workspace");
    await expect(ann.locator(".room-people .room-people-agent-workspace")).toHaveAttribute("data-workspace-scope", "room");
    await ann.keyboard.press("Escape");
    await giveTask("READ THE NOTES", 'CALL mcp__canvas__room_read {"path":"notes.txt"}');
    await expect(lastAnswer(ann)).toContainText("Sow the beets", { timeout: 60_000 });
    await openThreadOf(ann, "READ THE NOTES");
    await expect(thread(ann).locator('.room-entry .author .workspace-scope-pill[data-workspace-scope="room"]')).toHaveText("Room workspace");
    await thread(ann).getByRole("button", { name: "Close thread" }).click();
    await expect(callCard(ann)).toHaveCount(0);
  });

  await test.step("a change shows as a diff to Ann, and is made once she allows it", async () => {
    await giveTask(
      "CHANGE THE NOTES",
      'THINK I should replace beets with peas in notes.txt.\nSAY Updating notes.txt now.\nCALL mcp__canvas__room_edit {"path":"notes.txt","old":"beets","new":"peas"}\nTHEN Peas it is.',
    );
    await expect(callCard(ann)).toContainText("Coder (Mia) asks to change a file", { timeout: 60_000 });
    await expect(callCard(ann).locator(".workspace-call-path")).toHaveText("notes.txt");
    await expect(callCard(ann).locator(".diff-removed")).toHaveText("-Sow the beets");
    await expect(callCard(ann).locator(".diff-added")).toHaveText("+Sow the peas");
    await expect(callCard(ann)).toContainText("Your task: “@Coder (Mia) CHANGE THE NOTES”");
    await expect(ann.locator(".room-active-dock")).toContainText("Coder (Mia) is waiting for approval");
    await screenshot(ann, "workspace-change-card");
    expect(readFileSync(inRoomsWorkspace("notes.txt"), "utf8")).toBe("Sow the beets\n");
    await callCard(ann).getByRole("button", { name: "Allow" }).click();
    await expect(callCard(ann)).toHaveCount(0);
    await expect(lastAnswer(ann)).toHaveText("Peas it is.", { timeout: 60_000 });
    expect(readFileSync(inRoomsWorkspace("notes.txt"), "utf8")).toBe("Sow the peas\n");
    const changeEntry = answersOfCoder(ann).last();
    await expect(changeEntry.locator(".room-workspace-line")).toContainText("In workspace: changed 1");
    await expect(changeEntry.locator(".room-workspace-file-chip")).toHaveText("notes.txt");
  });

  await test.step("a command shows whole, with what it runs as, and runs in the room's workspace once she allows it", async () => {
    const copyTheNotes = { command: `cat notes.txt > copy.txt\npwd\ncat ${bashPath(join(mias.projectDir, "nothing-here.txt"))} || true` };
    await giveTask("COPY THE NOTES", `CALL mcp__canvas__room_run ${JSON.stringify(copyTheNotes)}\nTHEN Copied.`);
    await expect(callCard(ann)).toContainText("Coder (Mia) asks to run a command", { timeout: 60_000 });
    await expect(callCard(ann).locator(".workspace-call-text")).toContainText("cat notes.txt > copy.txt");
    await expect(callCard(ann).locator(".workspace-call-text .token.function").first()).toHaveText("cat");
    await expect(callCard(ann)).toContainText("3 lines");
    await expect(callCard(ann)).toContainText("It runs on the room's machine with all its owner may do there, not only in the workspace.");
    await screenshot(ann, "workspace-command-card");
    expect(existsSync(inRoomsWorkspace("copy.txt"))).toBe(false);
    await callCard(ann).getByRole("button", { name: "Allow" }).click();
    await expect(lastAnswer(ann)).toHaveText("Copied.", { timeout: 60_000 });
    expect(readFileSync(inRoomsWorkspace("copy.txt"), "utf8")).toBe("Sow the peas\n");
    expect(existsSync(join(mias.projectDir, "copy.txt"))).toBe(false);
  });

  await test.step("a denied command does not run, and the agent is told", async () => {
    await giveTask("DROP THE NOTES", 'CALL mcp__canvas__room_run {"command":"rm notes.txt"}');
    await expect(callCard(ann)).toContainText("rm notes.txt", { timeout: 60_000 });
    await callCard(ann).getByRole("button", { name: "Deny" }).click();
    await expect(lastAnswer(ann)).toContainText("Whoever approves in the room said no.", { timeout: 60_000 });
    expect(existsSync(inRoomsWorkspace("notes.txt"))).toBe(true);
  });
});

test("a task's thread shows what it did there and who allowed it; Ann takes the workspace away from there, and a call that waits ends with it", async () => {
  await test.step("a read, a change, a command and a denied command each show in the thread of their task", async () => {
    const shownFor = async (task: string) => {
      await openThreadOf(ann, task);
      await expect(callsInThread(ann)).toHaveCount(1);
      await callsInThread(ann).locator("summary").click();
      return callsInThread(ann);
    };
    const summaryOf = (call: Locator) => call.locator("summary");
    const readCall = await shownFor("READ THE NOTES");
    await expect(readCall).toHaveClass(/\btool\b/);
    await expect(readCall).toHaveAttribute("data-state", "done");
    await expect(summaryOf(readCall)).toContainText("Read notes.txt");
    const changed = await shownFor("CHANGE THE NOTES");
    await expect(changed).toHaveClass(/\btool\b/);
    await expect(summaryOf(changed)).toContainText("Change notes.txt");
    await expect(changed).toContainText("Allowed by Ann");
    await expect(changed.locator(".diff-added")).toHaveText("+Sow the peas");
    const thought = thread(ann).locator(".brought-step-thought");
    await expect(thought).toHaveCount(1);
    await expect(thread(ann).locator(".timeline-entry.group-start .author", { hasText: "Coder (Mia)" }).first()).toBeVisible();
    await thought.locator("summary").click();
    await expect(thought).toContainText("I should replace beets with peas in notes.txt.");
    await expect(thread(ann).locator(".brought-step-text")).toHaveText("Updating notes.txt now.");
    const ran = await shownFor("COPY THE NOTES");
    await expect(ran).toHaveClass(/\bshell\b/);
    await expect(summaryOf(ran).locator(".shell-typed .token.function").first()).toHaveText("cat");
    await expect(ran).toContainText("It exited with 0.");
    await expect(ran.locator(".shell-output")).toContainText(folderAsTheShellEndsIt(owners.projectDir));
    await screenshot(ann, "workspace-thread");
    const denied = await shownFor("DROP THE NOTES");
    await expect(summaryOf(denied)).toContainText("denied");
    await expect(denied).toContainText("Denied by Ann");
    await expect(thread(ann).locator(".workspace-access")).toContainText("Works in this room's workspace");
    const activityButton = ann.locator(".room-workspace-activity-button");
    await expect(activityButton).toHaveText("Workspace (4)");
    await activityButton.click();
    const activityPanel = ann.locator(".workspace-activity-panel");
    await expect(activityPanel).toBeVisible();
    await expect(activityPanel.locator(".workspace-activity-item")).toHaveCount(4);
    await activityPanel.locator(".workspace-activity-item").last().getByRole("button", { name: "Open thread" }).click();
    await expect(thread(ann)).toBeVisible();
    await expect(callsInThread(ann)).toHaveCount(1);
    await expect(callsInThread(ann).locator("summary")).toContainText("Read notes.txt");
  });

  await test.step("taken away, what waits stops, and its next call is refused", async () => {
    await giveTask("DROP THEM AGAIN", 'CALL mcp__canvas__room_run {"command":"rm notes.txt"}');
    await expect(callCard(ann).first()).toBeVisible({ timeout: 60_000 });
    const takeAway = thread(ann).getByRole("button", { name: "Take this room's workspace away from Coder (Mia)" });
    await takeAway.click();
    await takeAway.click();
    await expect(callCard(ann)).toHaveCount(0);
    await expect(ann.locator('.room-event-entry[data-workspace-decision="revoked"]')).toContainText("Ann took this room's workspace away from Coder (Mia)");
    await expect(thread(ann).locator(".workspace-access")).toContainText("Not let into this room's workspace");
    await expect(lastAnswer(ann)).toContainText("It was stopped.", { timeout: 60_000 });
    await giveTask("READ THEM AGAIN", 'CALL mcp__canvas__room_read {"path":"notes.txt"}');
    await expect(lastAnswer(ann)).toContainText("has not let you work in its workspace", { timeout: 60_000 });
  });

  await test.step("let in again from the room's settings", async () => {
    const settings = await openRoomSettings(ann, "Garden", "Agents");
    const brought = settings.getByRole("list", { name: "Agents people brought" });
    await expect(brought).toContainText("Not let into this room's workspace");
    await brought.getByRole("button", { name: "Let Coder (Mia) work in this room's workspace" }).click();
    await expect(brought).toContainText("Works in this room's workspace");
    await screenshot(ann, "workspace-in-settings");
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(ann.locator('.room-event-entry[data-workspace-decision="allowed"]')).toHaveCount(2);
    await giveTask("READ THEM ONCE MORE", 'CALL mcp__canvas__room_read {"path":"notes.txt"}');
    await expect(lastAnswer(ann)).toContainText("Sow the peas", { timeout: 60_000 });
  });

  await test.step("brought agents follow the room's permissions when the owner enables it in room settings", async () => {
    const settings = await openRoomSettings(ann, "Garden", "Permissions");
    await settings.getByRole("radio", { name: "Work freely inside the workspace" }).click();
    const followToggle = settings.getByRole("switch", { name: "Brought agents in the workspace follow this room's permissions" });
    await expect(followToggle).not.toBeChecked();
    await followToggle.check();
    await settings.getByRole("button", { name: "Close" }).click();

    await giveTask("EDIT WITHOUT ASKING", 'CALL mcp__canvas__room_edit {"path":"notes.txt","old":"peas","new":"leeks"}\nTHEN Leeks it is.');
    await expect(lastAnswer(ann)).toHaveText("Leeks it is.", { timeout: 60_000 });
    await expect(callCard(ann)).toHaveCount(0);
    expect(readFileSync(inRoomsWorkspace("notes.txt"), "utf8")).toBe("Sow the leeks\n");

    await giveTask("RUN STILL ASKS", 'CALL mcp__canvas__room_run {"command":"echo still-asks"}');
    await expect(callCard(ann)).toContainText("echo still-asks", { timeout: 60_000 });
    await callCard(ann).getByRole("button", { name: "Deny" }).click();
    await expect(lastAnswer(ann)).toContainText("Whoever approves in the room said no.", { timeout: 60_000 });

    const neverAsks = await openRoomSettings(ann, "Garden", "Permissions");
    await neverAsks.getByRole("radio", { name: "Never ask, anywhere on this computer" }).click();
    await neverAsks.getByRole("button", { name: "Close" }).click();

    await giveTask("RUN WITHOUT ASKING", 'CALL mcp__canvas__room_run {"command":"printf \'Sow the peas\\n\' > notes.txt"}\nTHEN Restored.');
    await expect(lastAnswer(ann)).toHaveText("Restored.", { timeout: 60_000 });
    await expect(callCard(ann)).toHaveCount(0);
    expect(readFileSync(inRoomsWorkspace("notes.txt"), "utf8")).toBe("Sow the peas\n");

    const reset = await openRoomSettings(ann, "Garden", "Permissions");
    await reset.getByRole("switch", { name: "Brought agents in the workspace follow this room's permissions" }).uncheck();
    await reset.getByRole("radio", { name: "Reading the workspace is free, the rest asks" }).click();
    await reset.getByRole("button", { name: "Close" }).click();
  });
});

test("an approver allows its calls too, a guest sees none of them, and a member's task for it waits", async ({ browser }) => {
  const pageOf = async ({ cookie }: ReturnType<TestHost["admitPerson"]>) => {
    const context = await browser.newContext();
    await context.addCookies([cookie]);
    const page = await context.newPage();
    await page.goto(owners.origin);
    await roomCard(page, "Garden").click();
    return page;
  };
  const settings = await openRoomSettings(ann, "Garden", "People");
  for (const [name, role] of [["Pat", "Approver"], ["Gus", "Guest"], ["Max", "Member"]] as const) {
    await settings.getByRole("combobox", { name: "Add someone you let in before" }).selectOption({ label: name });
    await settings.getByLabel(`Role of ${name}`).selectOption({ label: role });
  }
  await settings.getByRole("button", { name: "Close" }).click();
  const [pat, gus, max] = await Promise.all([pageOf(admitted.Pat), pageOf(admitted.Gus), pageOf(admitted.Max)]);

  await test.step("Max's task waits for an approver, and opens the workspace once Pat allows it", async () => {
    api.callsWhenSaid.set(
      "WEED THE NOTES",
      'THINK Replacing peas with beans for Max.\nSAY Changing peas to beans.\nCALL mcp__canvas__room_edit {"path":"notes.txt","old":"peas","new":"beans"}\nTHEN Beans it is.',
    );
    await composer(max).fill("@Co");
    await max.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: "@Coder (Mia)" }).click();
    await composer(max).fill("@Coder (Mia) WEED THE NOTES");
    await composer(max).press("Enter");
    const task = pat.locator(".room-task-approval");
    await expect(task).toContainText("WEED THE NOTES");
    await task.getByRole("button", { name: "Allow" }).click();
    await expect(callCard(pat)).toContainText("Task of Max (Member): “@Coder (Mia) WEED THE NOTES”", { timeout: 60_000 });
    await expect(callCard(pat).locator(".diff-added")).toHaveText("+Sow the beans");
  });

  await test.step("neither Gus nor Max is asked, and Pat allows it", async () => {
    await expect(callCard(gus)).toHaveCount(0);
    await expect(callCard(max)).toHaveCount(0);
    await callCard(pat).getByRole("button", { name: "Allow" }).click();
    await expect(lastAnswer(pat)).toHaveText("Beans it is.", { timeout: 60_000 });
    expect(readFileSync(inRoomsWorkspace("notes.txt"), "utf8")).toBe("Sow the beans\n");
  });

  await test.step("its thread shows what it did to Pat, and to Gus and Max only its answers", async () => {
    await expect(pat.locator(".room-workspace-activity-button")).toBeVisible();
    await openThreadOf(pat, "WEED THE NOTES");
    await callsInThread(pat).locator("summary").click();
    await expect(callsInThread(pat)).toContainText("Allowed by Pat");
    await expect(thread(pat).locator(".brought-step-text")).toHaveText("Changing peas to beans.");
    await expect(thread(pat).getByRole("button", { name: "Take this room's workspace away from Coder (Mia)" })).toBeVisible();
    for (const page of [gus, max]) {
      await expect(page.locator(".room-workspace-activity-button")).toHaveCount(0);
      await openThreadOf(page, "WEED THE NOTES");
      await expect(thread(page)).toContainText("Beans it is.");
      await expect(callsInThread(page)).toHaveCount(0);
      await expect(thread(page).locator("[data-brought-step]")).toHaveCount(0);
      await expect(thread(page).getByRole("button", { name: "Take this room's workspace away from Coder (Mia)" })).toHaveCount(0);
    }
  });
  await Promise.all([pat, gus, max].map((page) => page.context().close()));
});

test("nothing of Mia's computer went to the model, and once she takes it out it is gone from the room and its empty folder is cleaned up", async () => {
  expect(api.history.map((messages) => messages.join("\n")).filter((sent) => sent.includes(MIAS_SECRET))).toEqual([]);
  await takeOutOfJoinedRoom("Coder");
  await expect(agentChip(ann)).toHaveCount(0);
  await expect.poll(() => coderFolders()).toEqual([]);
  await bringCoder();
  await expect(accessCard(ann)).toContainText("Coder (Mia) asks to work in this room's workspace");
  expect(coderFolders()).toHaveLength(1);
});

test("brought to work in a workspace of hers, she can switch its mode to bypass and toggle YOLO; in the room's workspace it stays on default without YOLO", async ({ browser }) => {
  await joinedCard().click();
  await mia.locator(".invited-room-bar").getByRole("button", { name: "Settings of Coder" }).click();
  const inRoomsDialog = mia.getByRole("dialog", { name: "Settings of Coder" });
  const inRoomsMode = inRoomsDialog.getByLabel("Mode", { exact: true });
  await expect(inRoomsMode).toHaveValue("default", { timeout: 60_000 });
  const inRoomsOffered = await inRoomsMode.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(inRoomsOffered).toEqual(["default"]);
  await expect(inRoomsDialog.getByLabel("YOLO", { exact: true })).toHaveCount(0);
  await mia.keyboard.press("Escape");

  await takeOutOfJoinedRoom("Coder");
  await expect(agentChip(ann)).toHaveCount(0);
  await expect.poll(() => coderFolders()).toEqual([]);
  const dialog = await bringDialog("Coder");
  await dialog.getByRole("combobox", { name: /^Workspace/ }).selectOption({ label: basename(mias.projectDir) });
  await dialog.getByRole("button", { name: "Bring", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(agentChip(ann)).toBeVisible();
  expect(coderFolders()).toEqual([]);

  const hers = mia.getByRole("region", { name: basename(mias.projectDir), exact: true });
  await expect(hers.locator(".conversation-title", { hasText: "Garden · Ann's machine" })).toHaveCount(0);
  await joinedCard().click();
  await mia.locator(".invited-room-bar").getByRole("button", { name: "Settings of Coder" }).click();
  const ownDialog = mia.getByRole("dialog", { name: "Settings of Coder" });
  const mode = ownDialog.getByLabel("Mode", { exact: true });
  await expect(mode).toBeVisible({ timeout: 60_000 });
  const offered = await mode.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(offered).toContain("bypassPermissions");
  await mode.selectOption("bypassPermissions");
  await expect(mode).toHaveValue("bypassPermissions", { timeout: 60_000 });
  const yolo = ownDialog.getByLabel("YOLO", { exact: true });
  await expect(yolo).not.toBeChecked();
  await yolo.click();
  await expect(yolo).toBeChecked();
  await expect(mia.locator(".invited-room-bar .yolo-on")).toHaveText("YOLO");
  await mia.keyboard.press("Escape");
  await expect(mia.locator(".invited-room-bar").getByRole("button", { name: "Show the work of Coder, YOLO" })).toBeVisible();
  await screenshot(mia, "line-above-room-yolo");

  await test.step("a joined device of Mia's sees neither the brought-agent conversation nor any synthetic room workspace", async () => {
    const settings = await openSettings(mia, "Devices");
    await settings.getByRole("button", { name: "Invite a device" }).click();
    const link = (await settings.locator(".invite-link").textContent())!;
    await mia.keyboard.press("Escape");

    const phoneContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const phone = await phoneContext.newPage();
    const snapshots: { workspaces: { name: string }[]; conversations: { title: string }[] }[] = [];
    phone.on("websocket", (socket) => {
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string") return;
        const message = JSON.parse(payload) as { type: string; workspaces?: { name: string }[]; conversations?: { title: string }[] };
        if (message.type === "snapshot") snapshots.push({ workspaces: message.workspaces ?? [], conversations: message.conversations ?? [] });
      });
    });
    await phone.goto(link);
    await expect(workspaceCard(phone, mias.projectDir)).toBeVisible();
    await expect(phone.locator(".sidebar .workspace", { hasText: "Garden · Ann's machine" })).toHaveCount(0);
    await expect(phone.locator(".sidebar .conversation-title", { hasText: "Garden · Ann's machine" })).toHaveCount(0);
    expect(snapshots.at(-1)?.workspaces.map(({ name }) => name)).toEqual([basename(mias.projectDir)]);
    expect(snapshots.at(-1)?.conversations.filter(({ title }) => title.includes("Garden"))).toEqual([]);
    await phoneContext.close();
  });
});
