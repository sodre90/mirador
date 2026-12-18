import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createProfile, openSettings, signIn } from "./helpers.ts";
import { TestHost, writeCompiledBunProgram } from "./test-host.ts";

const OLD_CODEX_VERSION = "0.1.0";
const NEW_CODEX_VERSION = "999.0.0";
const OLD_CLAUDE_VERSION = "2.1.400";
const NEW_CLAUDE_VERSION = "2.1.999";

const releases = createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: NEW_CODEX_VERSION })));
/** The fake npm registry's port is known only once it listens, which is before the host starts and reads this. */
const hostEnvironment: Record<string, string> = {};
const host = new TestHost({ environment: hostEnvironment });

let updatableCodex: string;
let slowCodex: string;
let slowCodexGate: string;
let slowCodexVersion: string;
let updatableClaude: string;
test.beforeAll(async () => {
  await new Promise<void>((resolve) => releases.listen(0, "127.0.0.1", resolve));
  const { port } = releases.address() as { port: number };
  hostEnvironment.MIRADOR_CODEX_RELEASE_URL = `http://127.0.0.1:${port}/@openai/codex/latest`;
  updatableCodex = writeCompiledBunProgram(host.root, "updatable-codex", join(import.meta.dirname, "updatable-codex.ts"), {
    OLD_CODEX_VERSION,
    NEW_CODEX_VERSION,
    VERSION_FILE: join(host.root, "updatable-codex-version"),
  });
  slowCodexGate = join(host.root, "slow-codex-gate");
  slowCodexVersion = join(host.root, "slow-codex-version");
  slowCodex = writeCompiledBunProgram(host.root, "slow-codex", join(import.meta.dirname, "updatable-codex.ts"), {
    OLD_CODEX_VERSION,
    NEW_CODEX_VERSION,
    VERSION_FILE: slowCodexVersion,
    GATE_FILE: slowCodexGate,
  });
  updatableClaude = writeCompiledBunProgram(host.root, "updatable-claude", join(import.meta.dirname, "updatable-claude.ts"), {
    OLD_CLAUDE_VERSION,
    NEW_CLAUDE_VERSION,
    VERSION_FILE: join(host.root, "updatable-claude-version"),
  });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  releases.close();
});

test("Settings › Host lists the agent program a profile runs with its newer release, and updates it in a terminal", async ({ page }) => {
  await signIn(page, host);
  const profiles = await createProfile(page, "updatable codex", `CODEX_PATH=${updatableCodex}`, "", "Codex");
  await profiles.getByRole("button", { name: "Close" }).click();

  const settings = await openSettings(page, "Host");
  const row = settings.locator(".agent-program", { hasText: updatableCodex });
  await expect(row.locator(".agent-program-version")).toHaveText(`Codex ${OLD_CODEX_VERSION}`);
  await expect(row.locator(".agent-program-newer")).toHaveText(`${NEW_CODEX_VERSION} is out`);

  await test.step("Update runs the program's own updater in a terminal that stays to read once it ends", async () => {
    await row.getByRole("button", { name: "Update" }).click();
    const panel = settings.locator(".agent-update-panel");
    await expect(panel.getByRole("region", { name: "Codex update" }).locator(".xterm-rows")).toContainText(`Updated Codex to ${NEW_CODEX_VERSION}`);
    await expect(panel.getByRole("status")).toHaveText("The update finished.");
    await expect(settings.locator(".agent-program button", { hasText: "Update" }).first()).toBeDisabled();
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
  });

  await test.step("closing it looks the versions up again, and the program is now the newest", async () => {
    await expect(row.locator(".agent-program-version")).toHaveText(`Codex ${NEW_CODEX_VERSION}`);
    await expect(row.locator(".agent-program-newer")).toHaveCount(0);
  });
});

test("updating Claude Code from Settings › Host shows the new version it runs", async ({ page }) => {
  await signIn(page, host);
  const settings = await openSettings(page, "Host");
  await settings.getByLabel("Program").fill(updatableClaude);
  await settings.getByLabel("Program").press("Enter");
  const found = settings.locator(".claude-program-found");
  await expect(found).toHaveText(`Runs ${updatableClaude}, ${OLD_CLAUDE_VERSION} (Claude Code)`);
  await settings.getByRole("button", { name: "Close" }).click();

  const reopened = await openSettings(page, "Host");
  await reopened.locator(".agent-program", { hasText: updatableClaude }).getByRole("button", { name: "Update" }).click();
  const panel = reopened.locator(".agent-update-panel");
  await expect(panel.getByRole("status")).toHaveText("The update finished.");
  await expect(reopened.locator(".claude-program-found")).toHaveText(`Runs ${updatableClaude}, ${NEW_CLAUDE_VERSION} (Claude Code)`);
});

test("reloading or reconnecting keeps a running agent update alive and Settings › Host follows it to its end", async ({ page }) => {
  let dropConnection: (() => void) | null = null;
  let blockReconnect = false;
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    if (blockReconnect) return void socket.close();
    const server = socket.connectToServer();
    socket.onMessage((message) => server.send(message));
    server.onMessage((message) => socket.send(message));
    dropConnection = () => {
      server.close();
      socket.close();
    };
  });

  await signIn(page, host);
  const profiles = await createProfile(page, "slow codex", `CODEX_PATH=${slowCodex}`, "", "Codex");
  await profiles.getByRole("button", { name: "Close" }).click();

  let settings = await openSettings(page, "Host");
  let row = settings.locator(".agent-program", { hasText: slowCodex });
  await expect(row.locator(".agent-program-version")).toHaveText(`Codex ${OLD_CODEX_VERSION}`);
  await row.getByRole("button", { name: "Update" }).click();

  let panel = settings.locator(".agent-update-panel");
  await expect(panel.getByRole("region", { name: "Codex update" }).locator(".xterm-rows")).toContainText("Downloading Codex…");
  await expect(panel.getByRole("status")).toHaveText("Updating Codex…");

  await test.step("closing and reopening Settings keeps following the running update", async () => {
    await settings.getByRole("button", { name: "Close" }).first().click();
    settings = await openSettings(page, "Host");
    panel = settings.locator(".agent-update-panel");
    await expect(panel.getByRole("region", { name: "Codex update" }).locator(".xterm-rows")).toContainText("Downloading Codex…");
    await expect(panel.getByRole("status")).toHaveText("Updating Codex…");
    await expect(panel.getByRole("button", { name: "Close" })).toBeDisabled();
  });

  await test.step("reloading the page keeps the updater running and reopening Settings › Host replays and follows it", async () => {
    await page.reload();
    settings = await openSettings(page, "Host");
    panel = settings.locator(".agent-update-panel");
    await expect(panel.getByRole("region", { name: "Codex update" }).locator(".xterm-rows")).toContainText("Downloading Codex…");
    await expect(panel.getByRole("status")).toHaveText("Updating Codex…");
    await expect(settings.locator(".agent-program button", { hasText: "Update" }).first()).toBeDisabled();
  });

  await test.step("dropping and reconnecting the socket while the updater finishes still replays its output and exit in the open panel", async () => {
    blockReconnect = true;
    dropConnection?.();
    writeFileSync(slowCodexGate, "go");
    await expect.poll(() => existsSync(slowCodexVersion), "the updater finished on the host while the socket was down").toBe(true);
    blockReconnect = false;

    await expect(panel.getByRole("region", { name: "Codex update" }).locator(".xterm-rows")).toContainText(`Updated Codex to ${NEW_CODEX_VERSION}`);
    await expect(panel.getByRole("status")).toHaveText("The update finished.");
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);

    row = settings.locator(".agent-program", { hasText: slowCodex });
    await expect(row.locator(".agent-program-version")).toHaveText(`Codex ${NEW_CODEX_VERSION}`);
    await expect(row.locator(".agent-program-newer")).toHaveCount(0);
  });
});
