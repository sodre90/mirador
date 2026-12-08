import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addWorkspace, callCanvasTool, openSettings, signIn, workspaceCard } from "./helpers.ts";
import { freePorts } from "./free-ports.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

let publicPort = 0;
const publicOrigin = () => `http://localhost:${publicPort}`;
const publicCanvasOrigin = () => `http://localhost:${publicPort + 1}`;

/** The remote server, which has its own fake `idea` launcher that must NEVER run when opened from another computer. */
const server = new TestHost({
  fakePrograms: true,
  environment: () => ({ MIRADOR_PUBLIC_ORIGIN: publicOrigin(), MIRADOR_PUBLIC_CANVAS_ORIGIN: publicCanvasOrigin() }),
});
/** The computer the user sits at, viewing the server through its rail. */
const laptop = new TestHost({ fakePrograms: true });

const serverEditorLog = join(server.root, "server-editor.log");
const laptopEditorLog = join(laptop.root, "laptop-editor.log");
const logLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);

function forward(fromPort: number, toPort: number) {
  const proxy = createServer((client) => {
    const upstream = connect(toPort, "127.0.0.1");
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", closeBoth);
    upstream.on("error", closeBoth);
    client.pipe(upstream).pipe(client);
  });
  return new Promise<Server>((resolve) => proxy.listen(fromPort, "127.0.0.1", () => resolve(proxy)));
}

let forwarders: Server[] = [];

const git = (directory: string, ...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);

const appFile = join(server.projectDir, "src", "app.ts");

test.beforeAll(async () => {
  publicPort = await freePorts(2);
  writeBunProgram(server.fakeProgramsDir, "idea", join(import.meta.dirname, "fake-text-editor.ts"), {
    MIRADOR_OPENED_LOG: serverEditorLog,
    MIRADOR_EDITOR_NAME: "server-idea",
  });
  for (const editor of ["code", "my-remote"]) {
    writeBunProgram(laptop.fakeProgramsDir, editor, join(import.meta.dirname, "fake-text-editor.ts"), {
      MIRADOR_OPENED_LOG: laptopEditorLog,
      MIRADOR_EDITOR_NAME: `laptop-${editor}`,
    });
  }
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "canvas-plugins", "board"), join(server.dataDir, "plugins", "board"), { recursive: true });

  mkdirSync(join(server.projectDir, "src"), { recursive: true });
  writeFileSync(appFile, ["export const first = 1;", "export const second = 2;", "export const third = 3;", "export const fourth = 4;", "export const fifth = 5;"].join("\n") + "\n");
  git(server.projectDir, "init", "-q");
  git(server.projectDir, "add", "-A");
  git(server.projectDir, "commit", "-qm", "base");
  writeFileSync(appFile, ["export const first = 1;", "export const second = 2;", "export const third = 300;", "export const fourth = 4;", "export const fifth = 5;"].join("\n") + "\n");

  await Promise.all([server.start(), laptop.start()]);
  forwarders = await Promise.all([forward(publicPort, server.port), forward(publicPort + 1, server.port + 1)]);
});

test.afterAll(async () => {
  forwarders.forEach((proxy) => proxy.close());
  await Promise.all([server.stop(), laptop.stop()]);
  await Promise.all([server.cleanUp(), laptop.cleanUp()]);
});

const conversationInFrame = (page: Page) =>
  page
    .frames()
    .map((frame) => frame.url().match(/#\/c\/(.+)$/)?.[1])
    .find(Boolean);

test("Open in editor from another machine's conversation never runs on the remote host: it falls back to the canvas at the line, or launches on this computer over SSH / custom command", async ({
  page,
  browser,
}) => {
  const serverPage = await browser.newPage();
  await signIn(serverPage, server);
  await addWorkspace(serverPage, server.projectDir);
  const serverSettings = await openSettings(serverPage, "Files and links");
  await serverSettings.getByLabel("Files open in").selectOption({ label: "IDEA" });
  await serverSettings.getByRole("button", { name: "Close" }).click();

  const devicesSettings = await openSettings(serverPage, "Devices");
  await devicesSettings.getByRole("button", { name: "Invite a device" }).click();
  const inviteLink = (await devicesSettings.locator(".invite-link").textContent())!;
  await devicesSettings.getByRole("button", { name: "Close" }).click();

  await signIn(page, laptop);
  const laptopSettings = await openSettings(page, "Files and links");
  await laptopSettings.getByLabel("Files open in").selectOption({ label: "VS Code" });
  await laptopSettings.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Machines…" }).click();
  const machines = page.getByRole("dialog", { name: "Machines" });
  await machines.getByLabel("Name").fill("Home server");
  await machines.getByLabel("Address or invite link").fill(inviteLink);
  await machines.getByRole("button", { name: "Add and join" }).click();
  await expect(machines.locator(".machine-not-joined")).toHaveCount(0);
  await machines.getByRole("button", { name: "Open", exact: true }).click();
  await expect(machines).toHaveCount(0);

  const frame = page.frameLocator('iframe[title="Home server"]');
  const card = workspaceCard(frame, server.projectDir);
  await card.getByRole("button", { name: "+ New conversation" }).click();
  await expect.poll(() => conversationInFrame(page)).toBeTruthy();
  const serverConversation = conversationInFrame(page)!;

  const shownFile = frame.locator(".canvas-panel:visible .shown-file:visible");
  const changes = frame.locator(".canvas-panel:visible .changes");
  const changesToggle = frame.locator(".canvas-panel:visible .changes-toggle");

  await test.step("without a remote editor configured, Open in editor in Changes opens the file at its line on the canvas and runs nothing on the server", async () => {
    await changes.getByRole("button", { name: "Uncommitted" }).click();
    await changes.locator('.changed-file[data-path="src/app.ts"]').click();
    const openButton = changes.getByRole("button", { name: "Open in editor", exact: true });
    await expect(openButton).toBeVisible();
    await openButton.click();

    await expect(shownFile.locator(".shown-file-name")).toHaveText("app.ts:3");
    const targetLine = shownFile.locator('.shown-file-line.target[data-line="3"]');
    await expect(targetLine).toBeVisible();
    await expect(targetLine).toContainText("export const third = 300;");
    expect(logLines(serverEditorLog)).toEqual([]);
    expect(logLines(laptopEditorLog)).toEqual([]);

    await shownFile.getByRole("button", { name: "Close" }).click();
    await expect(shownFile).toHaveCount(0);
  });

  await test.step("a plugin item calling context.openInEditor also falls back to the canvas line viewer without spawning on the server", async () => {
    await callCanvasTool(server, serverConversation, "show_card", { title: "Review card", text: "Inspect line 3" });
    const pluginFrame = frame.locator(".canvas-panel:visible .canvas-frame.plugin iframe").contentFrame();
    const pluginOpen = pluginFrame.locator("#open-in-editor");
    await expect(pluginOpen).toHaveText("Open in editor");
    await pluginOpen.click();

    await expect(shownFile.locator(".shown-file-name")).toHaveText("app.ts:3");
    await expect(shownFile.locator('.shown-file-line.target[data-line="3"]')).toContainText("export const third = 300;");
    expect(logLines(serverEditorLog)).toEqual([]);
    expect(logLines(laptopEditorLog)).toEqual([]);

    await shownFile.getByRole("button", { name: "Close" }).click();
    await expect(shownFile).toHaveCount(0);
  });

  await test.step("configuring an SSH host for the machine launches this computer's VS Code over SSH from both Changes and plugins", async () => {
    const rail = page.getByRole("navigation", { name: "Machines" });
    await rail.getByRole("button", { name: "Home server" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Editor…" }).click();
    const dialog = page.getByRole("dialog", { name: "Editor for Home server" });
    const sshInput = dialog.getByLabel("SSH host");
    await sshInput.fill("-oProxyCommand=id");
    await expect(dialog.getByRole("alert")).toContainText("not a valid SSH host");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();

    await sshInput.fill("alice@devbox");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);

    const pluginFrame = frame.locator(".canvas-panel:visible .canvas-frame.plugin iframe").contentFrame();
    const pluginOpen = pluginFrame.locator("#open-in-editor");
    await expect(pluginOpen).toHaveText("Open in VS Code");
    await pluginOpen.click();

    await expect.poll(() => logLines(laptopEditorLog)).toEqual([`laptop-code --remote ssh-remote+alice@devbox --goto ${appFile}:3`]);
    expect(logLines(serverEditorLog)).toEqual([]);
    await expect(shownFile).toHaveCount(0);

    await changesToggle.click();
    const changesOpen = changes.getByRole("button", { name: "Open in VS Code", exact: true });
    await expect(changesOpen).toBeVisible();
    await changesOpen.click();

    await expect.poll(() => logLines(laptopEditorLog)).toHaveLength(2);
    expect(logLines(laptopEditorLog)[1]).toBe(`laptop-code --remote ssh-remote+alice@devbox --goto ${appFile}:3`);
    expect(logLines(serverEditorLog)).toEqual([]);
  });

  await test.step("a per-machine custom command overrides Settings' editor, and clearing reverts to the canvas viewer", async () => {
    const rail = page.getByRole("navigation", { name: "Machines" });
    await rail.getByRole("button", { name: "Home server" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Editor…" }).click();
    const dialog = page.getByRole("dialog", { name: "Editor for Home server" });
    await dialog.getByLabel("Custom command (optional)").fill("my-remote --ssh {ssh} --root {project} {file}:{line}");
    await dialog.getByRole("button", { name: "Save" }).click();

    const customOpen = changes.getByRole("button", { name: "Open in my-remote", exact: true });
    await expect(customOpen).toBeVisible();
    await customOpen.click();

    await expect.poll(() => logLines(laptopEditorLog)).toHaveLength(3);
    expect(logLines(laptopEditorLog)[2]).toBe(`laptop-my-remote --ssh alice@devbox --root ${server.projectDir} ${appFile}:3`);
    expect(logLines(serverEditorLog)).toEqual([]);

    await rail.getByRole("button", { name: "Home server" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Editor…" }).click();
    const clearDialog = page.getByRole("dialog", { name: "Editor for Home server" });
    await clearDialog.getByRole("button", { name: "Clear" }).click();

    await expect(changes.getByRole("button", { name: "Open in editor", exact: true })).toBeVisible();
    await changes.getByRole("button", { name: "Open in editor", exact: true }).click();
    await expect(shownFile.locator(".shown-file-name")).toHaveText("app.ts:3");
    expect(logLines(serverEditorLog)).toEqual([]);
    expect(logLines(laptopEditorLog)).toHaveLength(3);
  });

  await test.step("sitting directly at the server still opens locally in the server's IDEA", async () => {
    await serverPage.goto(`${server.origin}/#/c/${serverConversation}`);
    const serverChanges = serverPage.locator(".canvas-panel:visible .changes");
    await serverPage.locator(".canvas-panel:visible .changes-toggle").click();
    await serverChanges.getByRole("button", { name: "Uncommitted" }).click();
    await serverChanges.locator('.changed-file[data-path="src/app.ts"]').click();
    await serverChanges.getByRole("button", { name: "Open in IDEA", exact: true }).click();
    await expect.poll(() => logLines(serverEditorLog)).toEqual([`server-idea --line 3 ${appFile}`]);
  });

  await serverPage.close();
});
