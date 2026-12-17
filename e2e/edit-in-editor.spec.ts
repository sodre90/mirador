import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, sendMessage, signIn, waitForTurnToEnd } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const bareHost = new TestHost({ fakePrograms: true });
const profileName = "edit-in-editor";
const appFile = join(host.projectDir, "src", "app.ts");
const utilFile = join(host.projectDir, "lib", "util.ts");
const goneFile = join(host.projectDir, "lib", "gone.ts");
const helperFile = join(host.projectDir, "lib", "helper.ts");
const serviceFile = join(host.projectDir, "lib", "service.ts");
const outsideFile = join(host.root, "elsewhere", "notes.md");
const appText = "export const a = 1;\nexport const b = 2;\n";
const utilText = "export const util = true;\n";
const helperText = "export function helper() {\n  return 1;\n}\n";
const serviceText = 'import { helper } from "./helper";\n\nexport function service() {\n  return helper();\n}\n';
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
const fakeOpencode = (at: TestHost) => writeBunProgram(at.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(at.root, "prompts") });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "editor-app"), join(host.dataDir, "plugins", "editor"), { recursive: true });
  fakeOpencode(host);
  mkdirSync(join(host.projectDir, "src"), { recursive: true });
  mkdirSync(join(host.projectDir, "lib"), { recursive: true });
  mkdirSync(join(host.root, "elsewhere"), { recursive: true });
  writeFileSync(appFile, "export const a = 1;\n");
  writeFileSync(utilFile, "export const util = false;\n");
  writeFileSync(goneFile, "export const gone = true;\n");
  writeFileSync(helperFile, helperText);
  writeFileSync(serviceFile, serviceText);
  git(host.projectDir, "init", "-q");
  git(host.projectDir, "add", "-A");
  git(host.projectDir, "commit", "-qm", "base");
  await host.start();

  fakeOpencode(bareHost);
  mkdirSync(join(bareHost.projectDir, "src"), { recursive: true });
  writeFileSync(join(bareHost.projectDir, "src", "app.ts"), "export const a = 1;\n");
  git(bareHost.projectDir, "init", "-q");
  git(bareHost.projectDir, "add", "-A");
  git(bareHost.projectDir, "commit", "-qm", "base");
  await bareHost.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  await bareHost.stop();
  await bareHost.cleanUp();
});

const canvasHeader = (page: Page) => page.locator(".canvas-header:visible");
const changes = (page: Page) => page.locator(".canvas-panel:visible .changes");
const fileRow = (page: Page, path: string) => changes(page).locator(`.changed-file[data-path=${JSON.stringify(path)}]`);
const editorView = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe");
const editBeside = (link: Locator) => link.locator("xpath=..").locator("button.edit-in-editor");
const rowEdit = (row: Locator) => row.locator("xpath=..").locator(".changed-file-edit");

test("Changes rows, the diff bar and the full-file view open the file in the Editor app, and no Edit shows for deleted or outside files", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, profileName, "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  await sendMessage(
    page,
    `WRITE ${JSON.stringify([
      { edit: appFile, content: appText },
      { edit: utilFile, content: utilText },
      { edit: outsideFile, content: "outside the project\n" },
    ])}`,
  );
  await waitForTurnToEnd(page);

  const appRow = fileRow(page, "src/app.ts");
  await expect(appRow).toBeVisible();
  const appEdit = rowEdit(appRow);
  await expect(appEdit).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(appEdit).toHaveCSS("opacity", "0");
  await appRow.hover();
  await expect(appEdit).toHaveCSS("opacity", "1");
  await appEdit.click();

  await expect(canvasHeader(page).locator(".app-toggle")).toHaveText("Editor");
  await expect(editorView(page).locator("#file")).toHaveText("src/app.ts");
  await expect(editorView(page).locator("#text")).toHaveText(appText);

  await test.step("the selected row keeps its pencil, and the diff bar's Edit opens that file beside Open in ...", async () => {
    await canvasHeader(page).locator(".changes-toggle").click();
    const utilRow = fileRow(page, "lib/util.ts");
    await utilRow.click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 0);
    await expect(rowEdit(utilRow)).toHaveCSS("opacity", "1");
    const bar = changes(page).locator(".changes-diff .edit-approval-bar");
    await expect(bar.getByRole("button", { name: /^Open in / })).toBeVisible();
    const edit = bar.getByRole("button", { name: "Edit", exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(canvasHeader(page).locator(".app-toggle")).toHaveText("Editor");
    await expect(editorView(page).locator("#file")).toHaveText("lib/util.ts");
    await expect(editorView(page).locator("#text")).toHaveText(utilText);
  });

  await test.step("a file outside the project has no Edit", async () => {
    await canvasHeader(page).locator(".changes-toggle").click();
    const outsideRow = changes(page).locator(".changed-file", { hasText: "notes.md" });
    await expect(outsideRow).toBeVisible();
    await expect(rowEdit(outsideRow)).toHaveCount(0);
  });

  await test.step("a deleted file has no Edit", async () => {
    rmSync(goneFile);
    await changes(page).getByRole("button", { name: "Refresh" }).click();
    const goneRow = fileRow(page, "lib/gone.ts");
    await expect(goneRow.locator(".change-status")).toHaveText("D");
    await expect(rowEdit(goneRow)).toHaveCount(0);
  });

  await test.step("the full-file view's bar has Edit too, opening the file the symbol points at", async () => {
    await changes(page).getByRole("button", { name: "All files" }).click();
    const libFolder = changes(page).locator(".changed-folder").filter({ has: page.locator(".folder-name", { hasText: /^lib$/ }) });
    if ((await libFolder.getAttribute("aria-expanded")) === "false") await libFolder.click();
    await fileRow(page, "lib/service.ts").click();
    const opened = fileRow(page, "lib/service.ts").locator("xpath=..").locator(".changes-diff");
    await expect(opened.locator(".unchanged-code-block")).toContainText("return helper();");
    await opened.locator(".unchanged-code-block .code-sym", { hasText: "helper" }).last().click({ modifiers: ["ControlOrMeta"] });
    const codeView = changes(page).locator(".code-view");
    await expect(codeView).toBeVisible();
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/helper.ts:1");
    const edit = codeView.getByRole("button", { name: "Edit", exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(canvasHeader(page).locator(".app-toggle")).toHaveText("Editor");
    await expect(editorView(page).locator("#file")).toHaveText("lib/helper.ts");
    await expect(editorView(page).locator("#text")).toHaveText(helperText);
  });
});

test("chat file links and tool-card locations open the file in the Editor app; a file outside the workspace shows a notice", async ({ page }) => {
  await signIn(page, host);
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  await sendMessage(page, "SAY See `src/app.ts`, [util](lib/util.ts), `../outside.txt` and `not a file`.");
  await waitForTurnToEnd(page);

  const markdown = page.locator(".message.agent .markdown").last();
  const codeLink = markdown.locator("button.file-link", { hasText: "src/app.ts" });
  const mdLink = markdown.locator("button.file-link", { hasText: "util" });
  const outsideLink = markdown.locator("button.file-link", { hasText: "../outside.txt" });

  const codeEdit = editBeside(codeLink);
  await expect(codeEdit).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(codeEdit).toHaveCSS("opacity", "0.45");
  await codeLink.hover();
  await expect(codeEdit).toHaveCSS("opacity", "1");
  await codeEdit.click();

  await expect(canvasHeader(page).locator(".app-toggle")).toHaveText("Editor");
  await expect(editorView(page).locator("#file")).toHaveText("src/app.ts");
  await expect(editorView(page).locator("#text")).toHaveText(appText);

  await test.step("a markdown file link's Edit opens its file", async () => {
    const utilEdit = editBeside(mdLink);
    await expect(utilEdit).toHaveCount(1);
    await mdLink.hover();
    await expect(utilEdit).toHaveCSS("opacity", "1");
    await utilEdit.click();
    await expect(editorView(page).locator("#file")).toHaveText("lib/util.ts");
    await expect(editorView(page).locator("#text")).toHaveText(utilText);
  });

  await test.step("a file outside the workspace is refused with a notice naming the workspace", async () => {
    const outsideEdit = editBeside(outsideLink);
    await expect(outsideEdit).toHaveCount(1);
    await outsideEdit.click();
    await expect(page.locator(".notices .notice", { hasText: "outside the workspace" })).toBeVisible();
  });

  await test.step("a tool card's file location has Edit too, and opens its file", async () => {
    await sendMessage(page, `WRITE ${JSON.stringify([{ read: appFile }])}`);
    await waitForTurnToEnd(page);
    const card = page.locator("details.tool").filter({ has: page.locator(".locations button.location", { hasText: appFile }) });
    await card.locator("summary").click();
    const location = card.locator(".locations button.location", { hasText: appFile });
    const locationEdit = editBeside(location);
    await expect(locationEdit).toHaveCount(1);
    await locationEdit.click();
    await expect(canvasHeader(page).locator(".app-toggle")).toHaveText("Editor");
    await expect(editorView(page).locator("#file")).toHaveText("src/app.ts");
  });
});

test("no Edit action shows when the Editor app is not installed", async ({ page }) => {
  await signIn(page, bareHost);
  await addWorkspace(page, bareHost.projectDir);
  const profiles = await createProfile(page, profileName, "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  const bareApp = join(bareHost.projectDir, "src", "app.ts");
  await sendMessage(page, `WRITE ${JSON.stringify([{ edit: bareApp, content: "export const a = 2;\n" }, { read: bareApp }])}`);
  await waitForTurnToEnd(page);
  await expect(fileRow(page, "src/app.ts")).toBeVisible();
  await expect(changes(page).locator(".changed-file-edit")).toHaveCount(0);
  await expect(changes(page).locator(".changed-file-item .edit-in-editor")).toHaveCount(0);

  await sendMessage(page, "SAY See `src/app.ts` and [app](src/app.ts).");
  await waitForTurnToEnd(page);
  const markdown = page.locator(".message.agent .markdown").last();
  await expect(markdown.locator("button.file-link")).toHaveCount(2);
  await expect(markdown.locator(".edit-in-editor")).toHaveCount(0);
});
