import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openPluginDetail, openPlugins, pluginTile, reloadFromRestartedHost, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const OFFICIAL_REPO = "https://github.com/getmirador/mirador-counter.git";
const SSH_REMOTE = "git@github.com:getmirador/mirador-counter.git";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const host: TestHost = new TestHost({
  environment: () => ({
    MIRADOR_PLUGIN_UPDATE_CHECK: "on",
    MIRADOR_PLUGIN_CATALOG: `file://${catalogFile()}`,
    GIT_SSH_COMMAND: shellQuote(fakeSsh()),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  }),
});
const catalogFile = () => join(host.root, "official-plugins.json");
const servedRepos = () => join(host.root, "ssh-served");
const counterRepo = () => join(servedRepos(), "getmirador", "mirador-counter.git");
const fakeSsh = () => join(host.root, "fake-ssh", "ssh");

const git = (folder: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } },
  ).trim();

/** Stands in for ssh as git runs it, `ssh [options] git@host "git-upload-pack 'owner/repo.git'"`, serving the repo from servedRepos(). */
function writeFakeSsh() {
  mkdirSync(dirname(fakeSsh()), { recursive: true });
  writeFileSync(fakeSsh(), `#!/bin/sh\nfor command; do :; done\ncd ${shellQuote(servedRepos())} && exec sh -c "git \${command#git-}"\n`, { mode: 0o755 });
}

/** The counter app the unit tests use, released as 1.0.0 and then 1.0.1, where the SSH address reaches it. */
function releasedCounter() {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), counterRepo(), { recursive: true });
  writeFileSync(join(counterRepo(), "plugin.json"), JSON.stringify({ name: "counter", title: "Counter", version: "1.0.0", api: 2, app: { host: "host.ts", view: "view.js" } }));
  git(counterRepo(), "init", "--quiet", "-b", "main");
  git(counterRepo(), "add", ".");
  git(counterRepo(), "commit", "--quiet", "-m", "Count by one");
  git(counterRepo(), "tag", "v1.0.0");
  const manifest = join(counterRepo(), "plugin.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), version: "1.0.1" }));
  git(counterRepo(), "commit", "--quiet", "-am", "Release 1.0.1");
  git(counterRepo(), "tag", "v1.0.1");
}

/** The catalog, which names Counter by its https address and pins it at `release`. */
function publishCatalog(release: string) {
  const counter = { name: "counter", title: "Counter", description: "The counter.", recommendWhen: "the user wants a counter", repo: OFFICIAL_REPO, release, commit: git(counterRepo(), "rev-parse", `v${release}^{commit}`) };
  writeFileSync(catalogFile(), JSON.stringify({ plugins: [counter] }));
}

test.skip(process.platform === "win32", "the stand-in for ssh is a shell script");

test.beforeAll(async () => {
  writeFakeSsh();
  releasedCounter();
  publishCatalog("1.0.0");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

type Locator = ReturnType<Page["getByRole"]>;
const updatedNotice = (page: Page) => page.getByRole("status", { name: "Plugins updated when Mirador started" });

async function counterDetails(plugins: Locator) {
  const counter = await openPluginDetail(plugins, "Counter");
  await counter.getByText("Details", { exact: true }).click();
  return counter;
}

async function restartAndReload(page: Page) {
  await host.restart();
  await reloadFromRestartedHost(page);
}

test("a plugin added from the SSH address of an official repo is the official plugin, pinned and updating by itself", async ({ page }) => {
  await signIn(page, host);

  await test.step("adding it by its SSH address installs the release the catalog pins, not its newest tag", async () => {
    const plugins = await openPlugins(page);
    await plugins.getByRole("button", { name: "Add from git…" }).click();
    await plugins.getByLabel("Git URL or path").fill(SSH_REMOTE);
    await plugins.getByRole("button", { name: "Add" }).click();
    const asked = plugins.getByRole("group", { name: "Install Counter?" });
    await expect(asked.locator(".plugin-version"), "1.0.1 is tagged, but the catalog pins 1.0.0").toHaveText("1.0.0");
    await expect(asked.locator(".plugin-source")).toContainText(SSH_REMOTE);
    await asked.getByRole("button", { name: "Install", exact: true }).click();
    await expect(asked).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("it counts as official: it updates by itself, and no update waits for approval as from another repo", async () => {
    await restartAndReload(page);
    const pluginsAfterInstall = await openPlugins(page);
    await expect(pluginTile(pluginsAfterInstall, "Installed", "Counter").locator(".plugin-official")).toHaveText("Official");
    const counter = await counterDetails(pluginsAfterInstall);
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText(SSH_REMOTE);
    await page.keyboard.press("Escape");

    publishCatalog("1.0.1");
    await restartAndReload(page);
    const plugins = await openPlugins(page);
    await plugins.getByLabel("Plugin updates").selectOption({ label: "At any restart" });
    await expect(plugins.getByLabel("Plugin updates")).toHaveValue("any-restart");
    const moved = await counterDetails(plugins);
    await expect(moved.getByLabel("Update by itself"), "an official plugin is on by default").toBeChecked();
    await expect(moved.getByText("Installs at the next restart."), "the catalog's new pin goes in by itself").toBeVisible({ timeout: 60_000 });
    await expect(moved.getByText("Needs your approval: it comes from a repo other than the official one.")).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("the update comes over SSH and keeps the address the user gave", async () => {
    await restartAndReload(page);
    await expect(updatedNotice(page).getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Updated Counter 1.0.0 → 1.0.1 Undo");
    const counter = await counterDetails(await openPlugins(page));
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.1");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText(SSH_REMOTE);
  });
});
