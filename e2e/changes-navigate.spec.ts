import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, callCanvasTool, signIn, startConversation } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

const git = (...args: string[]) => execFileSync("git", ["-C", host.projectDir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);

function writeProjectFile(rel: string, content: string) {
  const full = join(host.projectDir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

const hoverModifier = process.platform === "darwin" ? "Meta" : "Control";

async function pressMouseButton(page: Page, over: Locator, button: "back" | "forward") {
  const box = (await over.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, buttons: button === "back" ? 8 : 16, clickCount: 1 });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, buttons: 0, clickCount: 1 });
  await session.detach();
}

const changes = (page: Page) => page.locator(".canvas-panel:visible .changes");
const fileRow = (page: Page, path: string) => changes(page).locator(`.changed-file[data-path=${JSON.stringify(path)}]`);
const folderRow = (page: Page, name: string) => changes(page).locator(".changed-folder").filter({ has: page.locator(".folder-name", { hasText: new RegExp(`^${name}$`) }) });
const canvasTitle = (page: Page) => page.locator(".canvas-panel:visible .canvas-title");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  writeProjectFile(
    "core/Validator.java",
    [
      "package core;",
      "",
      "public interface Validator {",
      "    boolean check(String id);",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "impl/AwsValidator.java",
    [
      "package impl;",
      "import core.Validator;",
      "",
      "public class AwsValidator implements Validator {",
      "    @Override",
      "    public boolean check(String id) {",
      "        return id != null;",
      "    }",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "impl/GcpValidator.java",
    [
      "package impl;",
      "import core.Validator;",
      "",
      "public class GcpValidator implements Validator {",
      "    @Override",
      "    public boolean check(String id) {",
      "        return !id.isEmpty();",
      "    }",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "lib/helper.ts",
    [
      "export function leafConstant() {",
      '  return "from-leaf";',
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "lib/service.ts",
    [
      'import { leafConstant } from "./helper";',
      "",
      "export function computeAnswer() {",
      "  return leafConstant();",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "lib/entry.ts",
    [
      'import { main } from "../src/app";',
      "",
      "export function boot() {",
      "  return main();",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "src/app.ts",
    [
      'import { computeAnswer } from "../lib/service";',
      "",
      "export function main() {",
      "  return computeAnswer();",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "src/Runner.java",
    [
      "package src;",
      "import core.Validator;",
      "import java.util.List;",
      "",
      "public class Runner {",
      "    private final Validator validator;",
      "",
      "    public Runner(Validator validator) {",
      "        this.validator = validator;",
      "    }",
      "",
      "    public boolean run(List<String> ids) {",
      '        return validator.check("a");',
      "    }",
      "}",
      "",
    ].join("\n"),
  );

  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");

  // Make uncommitted modifications to src/app.ts and src/Runner.java while leaving lib/*, core/*, impl/* unchanged.
  writeProjectFile(
    "src/app.ts",
    [
      'import { computeAnswer } from "../lib/service";',
      "",
      "export function main() {",
      "  const value = computeAnswer();",
      "  return value;",
      "}",
      "",
    ].join("\n"),
  );
  writeProjectFile(
    "src/Runner.java",
    [
      "package src;",
      "import core.Validator;",
      "import java.util.List;",
      "",
      "public class Runner {",
      "    private final Validator validator;",
      "",
      "    public Runner(Validator validator) {",
      "        this.validator = validator;",
      "    }",
      "",
      "    public boolean run(List<String> ids) {",
      '        return validator.check("updated");',
      "    }",
      "}",
      "",
    ].join("\n"),
  );

  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("Changes shows unchanged files' code, underlines jumpable symbols on modifier hover, jumps across files with picker and breadcrumbs, and steps Back/Forward with mouse buttons", async ({
  page,
}) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);

  // Add two canvas pages so we can verify mouse Back hands off to canvas history once Changes code history reaches the start.
  await callCanvasTool(host, conversationId, "show", { title: "First page", html: "<p>first</p>" });
  await callCanvasTool(host, conversationId, "show", { title: "Second page", html: "<p>second</p>" });
  await expect(canvasTitle(page)).toHaveText("Second page");
  await page.locator(".canvas-panel:visible").getByRole("button", { name: "Changes" }).click();
  await changes(page).getByRole("button", { name: "Uncommitted" }).click();
  await changes(page).getByRole("button", { name: "All files" }).click();

  await test.step("opening an unchanged file shows its code inline and lets Cmd/Ctrl+Click jump from it", async () => {
    await folderRow(page, "lib").click();
    await fileRow(page, "lib/service.ts").click();
    const opened = fileRow(page, "lib/service.ts").locator("xpath=..").locator(".changes-diff");
    await expect(opened).toContainText("No changes in this file.");
    await expect(opened.getByRole("button", { name: /^Open in / })).toBeVisible();
    await expect(opened.locator(".unchanged-code-block")).toContainText("return leafConstant();");

    const leafSym = opened.locator(".unchanged-code-block .code-sym", { hasText: "leafConstant" }).last();
    await leafSym.click({ modifiers: ["ControlOrMeta"] });

    const codeView = changes(page).locator(".code-view");
    await expect(codeView).toBeVisible();
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/helper.ts:1");
    await expect(codeView.locator(".code-row.anchored")).toContainText("export function leafConstant()");
    await expect(codeView.locator(".unmodified-badge")).toHaveText("Unmodified");

    await codeView.getByRole("button", { name: "Close code view" }).click();
    await expect(codeView).toHaveCount(0);

    // Jumping from an unchanged file into a modified file shows diff markers and View diff.
    await fileRow(page, "lib/entry.ts").click();
    const entryDiff = fileRow(page, "lib/entry.ts").locator("xpath=..").locator(".changes-diff");
    await entryDiff.locator(".unchanged-code-block .code-sym", { hasText: "main" }).last().click({ modifiers: ["ControlOrMeta"] });
    await expect(codeView.locator(".code-view-path")).toHaveText("src/app.ts:3");
    await expect(codeView.locator(".code-row.added").first()).toContainText("const value = computeAnswer();");
    await codeView.getByRole("button", { name: "View diff" }).click();
    await expect(codeView).toHaveCount(0);
    await expect(fileRow(page, "src/app.ts")).toHaveAttribute("aria-pressed", "true");
  });

  await test.step("Cmd/Ctrl+hover underlines jumpable symbols and previews definitions, implementations, and external symbols", async () => {
    await fileRow(page, "src/Runner.java").click();
    const diff = fileRow(page, "src/Runner.java").locator("xpath=..").locator(".changes-diff");
    await expect(diff.locator(".code-sym", { hasText: "check" }).first()).toBeVisible();

    const checkSym = diff.locator(".code-row.added .code-sym", { hasText: "check" }).first();
    await page.keyboard.down(hoverModifier);
    await checkSym.hover();
    await expect(checkSym).toHaveClass(/code-sym-jumpable/);
    const hoverTip = changes(page).locator(".symbol-hover-tip");
    await expect(hoverTip).toBeVisible();
    await expect(hoverTip.locator(".symbol-hover-badge")).toHaveText("Interface method + 2 implementations");
    await expect(hoverTip.locator(".symbol-hover-location")).toHaveText("Validator.java:4");

    // External JDK type shows muted tooltip without jumpable underline.
    const listSym = diff.locator(".code-sym", { hasText: "List" }).first();
    await listSym.hover();
    await expect(hoverTip.locator(".symbol-hover-badge")).toHaveText("External");
    await expect(hoverTip.locator(".symbol-hover-location")).toHaveText("java.util.List");
    await expect(listSym).not.toHaveClass(/code-sym-jumpable/);
    await page.keyboard.up(hoverModifier);
    await expect(hoverTip).toHaveCount(0);
  });

  await test.step("Cmd/Ctrl+Click on an interface method opens the disambiguation picker, and external symbols show a notice", async () => {
    const diff = fileRow(page, "src/Runner.java").locator("xpath=..").locator(".changes-diff");
    const listSym = diff.locator(".code-sym", { hasText: "List" }).first();
    await listSym.click({ modifiers: ["ControlOrMeta"] });
    const popover = changes(page).locator(".symbol-popover");
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("External symbol");
    await expect(popover).toContainText("java.util.List");
    await expect(popover.getByRole("button", { name: /^Open in / })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    const checkSym = diff.locator(".code-row.added .code-sym", { hasText: "check" }).first();
    await checkSym.click({ modifiers: ["ControlOrMeta"] });
    await expect(popover).toBeVisible();
    await expect(popover.locator(".symbol-popover-header")).toContainText("Definitions of check");
    await expect(popover.locator(".symbol-popover-list li")).toHaveCount(3);
    await popover.locator(".symbol-popover-list button", { hasText: "AwsValidator.java" }).click();

    const codeView = changes(page).locator(".code-view");
    await expect(codeView.locator(".code-view-path")).toHaveText("impl/AwsValidator.java:6");
    await expect(codeView.locator(".code-row.anchored")).toContainText("public boolean check(String id)");
    await codeView.getByRole("button", { name: "Close code view" }).click();
  });

  await test.step("Cmd/Ctrl+Click works in Split diff, chains deeper with breadcrumbs, and mouse Back/Forward steps code history before handing off to canvas", async () => {
    await fileRow(page, "src/app.ts").click();
    const diff = fileRow(page, "src/app.ts").locator("xpath=..").locator(".changes-diff");
    await diff.getByRole("button", { name: "Split" }).click();
    await expect(diff.locator(".edit-code-block.split")).toBeVisible();

    const computeSym = diff.locator(".split-side.added .code-sym", { hasText: "computeAnswer" }).first();
    await computeSym.click({ modifiers: ["ControlOrMeta"] });

    const codeView = changes(page).locator(".code-view");
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/service.ts:3");

    // Chain deeper: lib/service.ts -> lib/helper.ts
    const leafSym = codeView.locator(".code-sym", { hasText: "leafConstant" }).last();
    await leafSym.click({ modifiers: ["ControlOrMeta"] });
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/helper.ts:1");
    await expect(codeView.locator(".code-breadcrumbs")).toContainText("app.ts");
    await expect(codeView.locator(".code-breadcrumbs")).toContainText("service.ts:3");
    await expect(codeView.locator(".code-breadcrumbs")).toContainText("helper.ts:1");

    // Mouse Back steps helper.ts -> service.ts
    await pressMouseButton(page, codeView.locator(".code-view-body"), "back");
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/service.ts:3");

    // Mouse Forward steps service.ts -> helper.ts
    await pressMouseButton(page, codeView.locator(".code-view-body"), "forward");
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/helper.ts:1");

    // Mouse Back twice returns to Changes list (still on Changes tab, not Notes page!)
    await pressMouseButton(page, codeView.locator(".code-view-body"), "back");
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/service.ts:3");
    await pressMouseButton(page, codeView.locator(".code-view-body"), "back");
    await expect(codeView).toHaveCount(0);
    await expect(changes(page)).toBeVisible();

    // Mouse Forward from Changes list steps back into lib/service.ts
    await pressMouseButton(page, changes(page), "forward");
    await expect(codeView.locator(".code-view-path")).toHaveText("lib/service.ts:3");

    // Mouse Back to Changes list, then switch back to Unified diff, then Back once more hands off to Mirador's canvas history (First page).
    await pressMouseButton(page, codeView.locator(".code-view-body"), "back");
    await expect(codeView).toHaveCount(0);
    await diff.getByRole("button", { name: "Unified" }).click();

    await pressMouseButton(page, changes(page), "back");
    await expect(canvasTitle(page)).toHaveText("First page");
    await expect(page.locator(".canvas-panel:visible .canvas-frame.show iframe").contentFrame().locator("p")).toHaveText("first");
  });
});
