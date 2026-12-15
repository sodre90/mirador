import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeClaudeApi } from "./fake-claude-api.ts";
import { addWorkspace, lastAgentMessage, literally, openSettings, sendMessage, signIn, startConversation } from "./helpers.ts";
import { OLDEST_CLAUDE_CODE } from "../shared/model.ts";
import { programOnPath, scratchPath, TestHost, writeCompiledBunProgram } from "./test-host.ts";

const api = new FakeClaudeApi();
const scratch = scratchPath("claude-program");
const installedClaude = programOnPath("claude");
const wrapperLog = join(scratch, "wrapper.log");
const wrapper = join(scratch, process.platform === "win32" ? "claude-wrapper.exe" : "claude-wrapper");
const npmShim = join(scratch, "npm-global", "claude.cmd");
const npmCli = join(scratch, "npm-global", "node_modules", "@anthropic-ai", "claude-code", "cli.js");
const npmLog = join(scratch, "npm-shim.log");
const customBatch = join(scratch, "custom-wrapper.cmd");
const oldClaude = join(scratch, process.platform === "win32" ? "old-claude.js" : "old-claude");
let host: TestHost;

/** A claude older than Mirador needs, which fails as such a claude does when started. */
function writeOldClaude() {
  if (process.platform === "win32") {
    return writeFileSync(
      oldClaude,
      `if (process.argv.includes("--version")) console.log("2.1.300 (Claude Code)");\nelse { console.error("error: unknown option '--await-initialize'"); process.exit(1); }\n`,
    );
  }
  writeFileSync(oldClaude, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.300 (Claude Code)"; exit 0; fi\necho "error: unknown option '--await-initialize'" >&2\nexit 1\n`);
  chmodSync(oldClaude, 0o755);
}

/** A claude that notes its arguments and runs the installed one. */
function writeWrapper() {
  if (process.platform === "win32") {
    writeCompiledBunProgram(scratch, "claude-wrapper", join(import.meta.dirname, "fake-claude.ts"), { FAKE_CLAUDE_REAL: installedClaude, FAKE_CLAUDE_ARGUMENTS_LOG: wrapperLog });
    mkdirSync(join(scratch, "npm-global", "node_modules", "@anthropic-ai", "claude-code"), { recursive: true });
    writeFileSync(
      npmCli,
      `import { appendFileSync } from "node:fs";\nconst args = process.argv.slice(2);\nappendFileSync(${JSON.stringify(npmLog)}, args.join(" ") + "\\n");\nconst real = Bun.spawn([${JSON.stringify(installedClaude)}, ...args], { stdio: ["inherit", "inherit", "inherit"] });\nprocess.exit(await real.exited);\n`,
    );
    writeFileSync(
      npmShim,
      [
        "@ECHO off",
        "GOTO start",
        ":find_dp0",
        "SET dp0=%~dp0",
        "EXIT /b",
        ":start",
        "SETLOCAL",
        "CALL :find_dp0",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        "  SET PATHEXT=%PATHEXT:;.JS;=;%",
        ")",
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      ].join("\r\n"),
    );
    writeFileSync(customBatch, `@echo off\r\n"${installedClaude}" %*\r\n`);
    return;
  }
  writeFileSync(wrapper, `#!/bin/sh\necho "$@" >> "${wrapperLog}"\nexec "${installedClaude}" "$@"\n`);
  chmodSync(wrapper, 0o755);
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  api.limited = false;
  await api.start();
  mkdirSync(scratch, { recursive: true });
  writeWrapper();
  writeOldClaude();
  host = new TestHost({ environment: { ANTHROPIC_BASE_URL: api.url, CLAUDE_CODE_OAUTH_TOKEN: "e2e-subscription-token", CLAUDE_CODE_MAX_RETRIES: "0" } });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  api.stop();
  rmSync(scratch, { recursive: true, force: true });
});

test("Mirador runs the Claude Code installed on the computer, or the program set in Settings, and says when there is none", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const settings = await openSettings(page, "Host");
  const program = settings.getByLabel("Program");
  const found = settings.locator(".claude-program-found");

  await test.step("with nothing set, it finds claude on PATH and shows its version", async () => {
    await expect(program).toHaveValue("");
    await expect(found).toHaveText(new RegExp(`^Runs ${literally(installedClaude)}, \\d+\\.\\d+\\.\\d+ \\(Claude Code\\)$`));
  });

  await test.step("a program set in Settings is the one conversations run", async () => {
    await program.fill(wrapper);
    await program.press("Enter");
    await expect(found).toHaveText(new RegExp(`^Runs ${literally(wrapper)}, \\d+\\.\\d+\\.\\d+ \\(Claude Code\\)$`));
    await settings.getByRole("button", { name: "Close" }).click();
    await startConversation(page);
    await sendMessage(page, "Say which program runs you");
    await expect(page.locator(".message.agent").last()).toHaveText("Answered: Say which program runs you", { timeout: 60_000 });
    expect(existsSync(wrapperLog) && readFileSync(wrapperLog, "utf8")).toContain("--output-format stream-json");
  });

  await test.step("a program that is not there is reported in Settings and in the conversation", async () => {
    const missing = join(scratch, "no-such-claude");
    const reopened = await openSettings(page, "Host");
    await reopened.getByLabel("Program").fill(missing);
    await reopened.getByLabel("Program").press("Enter");
    await expect(reopened.locator(".claude-program-found")).toHaveText("Nothing at that path can run.");
    await reopened.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page.locator(".chat-header:visible .status-detail")).toContainText(`The Claude Code program set in Settings › Host, ${missing}, does not exist or cannot run.`, { timeout: 30_000 });
  });

  await test.step("a claude older than Mirador needs is reported in Settings, and a conversation says how to update it", async () => {
    const reopened = await openSettings(page, "Host");
    await reopened.getByLabel("Program").fill(oldClaude);
    await reopened.getByLabel("Program").press("Enter");
    await expect(reopened.locator(".claude-program-found")).toHaveText(
      `Runs ${oldClaude}, 2.1.300 (Claude Code), which is too old: Mirador needs Claude Code ${OLDEST_CLAUDE_CODE} or newer. Update it with claude update.`,
    );
    await reopened.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "+ New conversation" }).click();
    await expect(page.locator(".chat-header:visible .status-detail")).toContainText(
      `Claude Code 2.1.300 (${oldClaude}) is too old: Mirador needs ${OLDEST_CLAUDE_CODE} or newer. Update it with \`claude update\`, or set a newer claude in Settings › Host.`,
      { timeout: 30_000 },
    );
  });

  if (process.platform === "win32") {
    await test.step("on Windows, an npm claude.cmd shim unwraps to its cli.js and starts a conversation", async () => {
      const reopened = await openSettings(page, "Host");
      await reopened.getByLabel("Program").fill(npmShim);
      await reopened.getByLabel("Program").press("Enter");
      await expect(reopened.locator(".claude-program-found")).toHaveText(new RegExp(`^Runs ${literally(npmCli)}, \\d+\\.\\d+\\.\\d+ \\(Claude Code\\)$`));
      await reopened.getByRole("button", { name: "Close" }).click();
      await startConversation(page);
      await sendMessage(page, "Say whether the npm shim ran you");
      await expect(lastAgentMessage(page)).toHaveText("Answered: Say whether the npm shim ran you", { timeout: 60_000 });
      expect(existsSync(npmLog) && readFileSync(npmLog, "utf8")).toContain("--output-format stream-json");
    });

    await test.step("on Windows, a custom .cmd wrapper is refused in Settings and when starting a conversation", async () => {
      const reopened = await openSettings(page, "Host");
      await reopened.getByLabel("Program").fill(customBatch);
      await reopened.getByLabel("Program").press("Enter");
      await expect(reopened.locator(".claude-program-found")).toHaveText(`Windows cannot run ${customBatch} as Claude Code. Use claude.exe or a .js file instead.`);
      await reopened.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "+ New conversation" }).click();
      await expect(page.locator(".chat-header:visible .status-detail")).toContainText(`Claude Code cannot start from ${customBatch}`, { timeout: 30_000 });
    });
  }

  await test.step("emptied, it finds claude on its own again", async () => {
    const reopened = await openSettings(page, "Host");
    await reopened.getByLabel("Program").fill("");
    await reopened.getByLabel("Program").press("Enter");
    await expect(reopened.locator(".claude-program-found")).toHaveText(new RegExp(`^Runs ${literally(installedClaude)}, `));
  });
});
