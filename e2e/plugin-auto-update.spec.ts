import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openPluginDetail, openPlugins, pluginTile, reloadFromRestartedHost, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host: TestHost = new TestHost({ environment: () => ({ MIRADOR_PLUGIN_UPDATE_CHECK: "on", MIRADOR_PLUGIN_CATALOG: `file://${catalogFile()}` }) });
const catalogFile = () => join(host.root, "official-plugins.json");
const repoOf = (name: string) => join(host.root, `${name}-repo`);

const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();

/** The counter app the unit tests use, as `name` and `title`, in a repo of its own that releases 1.0.0. */
function releasedRepo(name: string, title: string) {
  const repo = repoOf(name);
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), repo, { recursive: true });
  writeFileSync(join(repo, "plugin.json"), JSON.stringify({ name, title, version: "1.0.0", api: 2, app: { host: "host.ts", view: "view.js" } }));
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "Count by one");
  git(repo, "tag", "v1.0.0");
}

/** Commits plugin.json at the version, with what else changes, and tags the commit v<version>. */
function release(name: string, version: string, manifest: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const file = join(repoOf(name), "plugin.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...manifest, version }));
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repoOf(name), path), content);
  git(repoOf(name), "add", ".");
  git(repoOf(name), "commit", "--quiet", "-m", `Release ${version}`);
  git(repoOf(name), "tag", `v${version}`);
}

const official = (name: string, title: string, release: string, repo = repoOf(name), previousRepos?: string[]) => ({
  name,
  title,
  description: `The ${name}.`,
  recommendWhen: `the user wants a ${name}`,
  repo,
  ...(previousRepos ? { previousRepos } : {}),
  release,
  commit: git(repo, "rev-parse", `v${release}^{commit}`),
});

/** The catalog of official plugins, pinning Counter at the release given and each at the commit its tag points at now. */
function publishCatalog(counterRelease: string, counterRepo = repoOf("counter"), counterPreviousRepos?: string[]) {
  writeFileSync(
    catalogFile(),
    JSON.stringify({
      plugins: [official("counter", "Counter", counterRelease, counterRepo, counterPreviousRepos), official("gauge", "Gauge", "1.0.1"), official("dial", "Dial", "1.0.0")],
    }),
  );
}

/**
 * Four plugins installed at their release 1.0.0 as Mirador installs one, each with a 1.0.1 since: Counter and Gauge are
 * official, through the catalog, which pins Gauge at its 1.0.1, which doesn't load, and Counter still at its 1.0.0; Tally and
 * Meter aren't, and Meter's 1.0.1 brings a build command. Dial, official too, follows its main branch, so it never updates by itself.
 */
test.beforeAll(async () => {
  const plugins = join(host.dataDir, "plugins");
  mkdirSync(plugins, { recursive: true });
  const titles = { counter: "Counter", gauge: "Gauge", tally: "Tally", meter: "Meter" };
  for (const [name, title] of Object.entries(titles)) {
    releasedRepo(name, title);
    git(plugins, "-c", "advice.detachedHead=false", "clone", "--quiet", "--branch=v1.0.0", repoOf(name), name);
  }
  releasedRepo("dial", "Dial");
  git(plugins, "clone", "--quiet", "--branch=main", repoOf("dial"), "dial");
  release("counter", "1.0.1");
  release("tally", "1.0.1");
  release("meter", "1.0.1", { build: "echo built > built.txt" });
  release("gauge", "1.0.1", {}, { "host.ts": 'throw new Error("the gauge broke");\n' });
  publishCatalog("1.0.0");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test.describe.configure({ mode: "serial" });

type Locator = ReturnType<Page["getByRole"]>;
const updatedNotice = (page: Page) => page.getByRole("status", { name: "Plugins updated when Mirador started" });
const pluginsButton = (page: Page) => page.getByRole("button", { name: "Plugins…" });

/** The plugin's own view, with its Details open. */
async function detailsOf(plugins: Locator, title: string) {
  const plugin = await openPluginDetail(plugins, title);
  await plugin.getByText("Details", { exact: true }).click();
  return plugin;
}

async function backToAll(plugin: Locator) {
  await plugin.getByRole("button", { name: "← All plugins" }).click();
}

async function restartAndReload(page: Page) {
  await host.restart();
  await reloadFromRestartedHost(page);
}

test("plugins ask before each update until the user lets them update by themselves at any restart, and what went in can be undone", async ({ page }) => {
  await signIn(page, host);

  await test.step("an official plugin's newer release waits until the catalog pins it, however it is tagged", async () => {
    let plugins = await openPlugins(page);
    await expect(plugins.getByRole("button", { name: "Update all (3)" }), "Counter's 1.0.1 is tagged, but the catalog still pins 1.0.0").toBeVisible({ timeout: 60_000 });
    const counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(counter.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    publishCatalog("1.0.1");
    await restartAndReload(page);
    plugins = await openPlugins(page);
    await expect(plugins.getByRole("button", { name: "Update all (4)" }), "the catalog pins Counter's 1.0.1 now").toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");
  });

  await test.step("by default Mirador asks: the updates it finds wait for Update all, also across a restart", async () => {
    let plugins = await openPlugins(page);
    await expect(plugins.getByLabel("Plugin updates")).toHaveValue("ask");
    await expect(plugins.getByRole("button", { name: "Update all (4)" })).toBeVisible({ timeout: 60_000 });
    let counter = await detailsOf(plugins, "Counter");
    await expect(counter.getByLabel("Update by itself"), "the choice for each plugin shows only once plugins may update by themselves").toHaveCount(0);
    await expect(counter.locator(".plugin-release")).toHaveText("1.0.0 → 1.0.1");

    await restartAndReload(page);
    plugins = await openPlugins(page);
    await expect(plugins.getByRole("button", { name: "Update all (4)" })).toBeVisible({ timeout: 60_000 });
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(updatedNotice(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("with Mirador updates, a ready update waits for a newer Mirador, so restarting the same one installs nothing", async () => {
    let plugins = await openPlugins(page);
    await plugins.getByLabel("Plugin updates").selectOption({ label: "With Mirador updates" });
    let counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByText("Installs with the next Mirador update."), "the host has cloned and built it").toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    await restartAndReload(page);
    await expect(updatedNotice(page)).toHaveCount(0);
    plugins = await openPlugins(page);
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(counter.getByText("Installs with the next Mirador update."), "it stays ready").toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("at any restart, official plugins update by themselves, others once the user turns them on, and each says when it goes in or why it waits", async () => {
    const plugins = await openPlugins(page);
    await plugins.getByLabel("Plugin updates").selectOption({ label: "At any restart" });
    await expect(plugins.getByLabel("Plugin updates")).toHaveValue("any-restart");

    const counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByLabel("Update by itself"), "an official plugin is on by default").toBeChecked();
    await expect(counter.getByText("Installs at the next restart."), "the host has cloned and built it").toBeVisible({ timeout: 60_000 });
    await backToAll(counter);
    await expect(pluginTile(plugins, "Installed", "Counter")).toContainText("Ready");

    const meter = await openPluginDetail(plugins, "Meter");
    const meterByItself = meter.getByLabel("Update by itself");
    await expect(meterByItself, "a plugin that isn't official waits for the user to turn it on").not.toBeChecked();
    await meterByItself.click();
    await expect(meterByItself, "checked once the host has the choice").toBeChecked();
    await expect(meter.getByText("Needs your approval: its build command changed.")).toBeVisible({ timeout: 60_000 });
    await expect(meter.getByRole("button", { name: "Update", exact: true }), "it keeps today's Update").toBeVisible();
    await backToAll(meter);

    const gauge = await openPluginDetail(plugins, "Gauge");
    await expect(gauge.getByText("Installs at the next restart.")).toBeVisible({ timeout: 60_000 });
    await backToAll(gauge);

    const dial = await openPluginDetail(plugins, "Dial");
    await expect(dial.getByLabel("Update by itself"), "a plugin that follows a branch never updates by itself").toHaveCount(0);
    await backToAll(dial);

    const tally = await openPluginDetail(plugins, "Tally");
    await expect(tally.getByLabel("Update by itself")).not.toBeChecked();
    await expect(tally.getByText("Installs at the next restart.")).toHaveCount(0);
    await backToAll(tally);
    await expect(plugins.getByRole("button", { name: "Update all (4)" }), "a ready update can still go in now").toBeVisible();
    await expect(pluginsButton(page).locator(".updates-waiting"), "the count still shows the ready ones").toHaveText("4");
    await page.keyboard.press("Escape");
  });

  await test.step("the restart puts the ready updates in without asking; one that didn't load is back from the next restart; the others stay as they were", async () => {
    await restartAndReload(page);
    const notice = updatedNotice(page);
    await expect(notice.getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Updated Counter 1.0.0 → 1.0.1 Undo");
    await expect(notice.getByRole("listitem").filter({ hasText: "Gauge" })).toContainText("Gauge 1.0.1 failed to load, so the previous version comes back at the next restart:");
    await expect(notice.getByRole("listitem").filter({ hasText: "Gauge" })).toContainText("the gauge broke");
    await expect(notice.getByRole("listitem")).toHaveCount(2);

    const plugins = await openPlugins(page);
    await expect(plugins.getByRole("group", { name: "Update Counter?" })).toHaveCount(0);
    await expect(plugins.getByText("Mirador uses the changed plugins from its next start."), "Gauge goes back at the next start").toBeVisible();
    const counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.1");
    await backToAll(counter);
    for (const title of ["Tally", "Meter"]) {
      const plugin = await detailsOf(plugins, title);
      await expect(plugin.locator(".plugin-upkeep dl"), title).toContainText("Version1.0.0");
      await backToAll(plugin);
    }
    await page.keyboard.press("Escape");
  });

  await test.step("Undo puts the version it replaced back from the next restart, every open page says so, and those releases then wait for the user", async () => {
    const otherPage = await page.context().newPage();
    await otherPage.goto(host.origin);
    const otherNotice = updatedNotice(otherPage);
    await expect(otherNotice.getByRole("button", { name: "Undo the update of Counter" })).toBeVisible();

    const notice = updatedNotice(page);
    await notice.getByRole("button", { name: "Undo the update of Counter" }).click();
    await expect(notice.getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Counter goes back to 1.0.0 at the next restart. Restart host");
    await expect(otherNotice.getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Counter goes back to 1.0.0 at the next restart. Restart host");
    await otherNotice.getByRole("button", { name: "Dismiss" }).click();
    await expect(otherNotice).toHaveCount(0);
    await otherPage.close();

    await restartAndReload(page);
    await expect(updatedNotice(page)).toHaveCount(0);
    const plugins = await openPlugins(page);
    const counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(counter.getByText("Needs your approval: you undid this release.")).toBeVisible({ timeout: 30_000 });
    await expect(counter.getByRole("button", { name: "Update", exact: true }), "it can still be updated by hand").toBeVisible();
    await backToAll(counter);
    const gauge = await detailsOf(plugins, "Gauge");
    await expect(gauge.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
    await expect(gauge.locator(".plugin-problem"), "the version put back loads").toHaveCount(0);
    await expect(gauge.getByText("Needs your approval: this release didn't load before.")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
  });

  await test.step("when an official plugin moves to a new repo with previousRepos, an existing install heals its remote and updates by itself from the new repo", async () => {
    const movedRepo = repoOf("counter-moved");
    cpSync(repoOf("counter"), movedRepo, { recursive: true });
    release("counter-moved", "1.0.2");
    publishCatalog("1.0.2", movedRepo, [repoOf("counter")]);

    await restartAndReload(page);
    let plugins = await openPlugins(page);
    let counter = await detailsOf(plugins, "Counter");
    await expect(counter.getByLabel("Update by itself")).toBeChecked();
    await expect(counter.getByText("Installs at the next restart."), "moves to the new repo without holding back as remote-changed").toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    plugins = await openPlugins(page);
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl"), "origin healed to the new repo on check before the restart").toContainText(movedRepo);
    await page.keyboard.press("Escape");

    await restartAndReload(page);
    await expect(updatedNotice(page).getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Updated Counter 1.0.0 → 1.0.2 Undo");
    plugins = await openPlugins(page);
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.2");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText(movedRepo);
    await page.keyboard.press("Escape");
  });

  await test.step("with Mirador updates, an update first found right after a Mirador update says it installs at the next restart and goes in then, while a later one waits for another Mirador update", async () => {
    const movedRepo = repoOf("counter-moved");
    let plugins = await openPlugins(page);
    await plugins.getByLabel("Plugin updates").selectOption({ label: "With Mirador updates" });
    await expect(plugins.getByLabel("Plugin updates")).toHaveValue("with-mirador");
    await page.keyboard.press("Escape");

    // Simulate a Mirador update arriving right alongside Counter 1.0.3 (not pre-staged yet).
    await host.stop();
    execFileSync("bun", [
      "-e",
      `import { Database } from "bun:sqlite";
       const db = new Database(process.argv[1]);
       db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('mirador_started_as', ?)", ["commit 0000000000000000000000000000000000000000"]);
       db.close();`,
      join(host.dataDir, "state.sqlite"),
    ]);
    release("counter-moved", "1.0.3");
    publishCatalog("1.0.3", movedRepo, [repoOf("counter")]);
    await host.start();
    await reloadFromRestartedHost(page);

    plugins = await openPlugins(page);
    let counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByText("Installs at the next restart."), "catches up at the next restart instead of waiting for another Mirador update").toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    await restartAndReload(page);
    await expect(updatedNotice(page).getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Updated Counter 1.0.2 → 1.0.3 Undo");

    // A release published after that catch-up settles waits for the next Mirador update again.
    release("counter-moved", "1.0.4");
    publishCatalog("1.0.4", movedRepo, [repoOf("counter")]);
    await restartAndReload(page);
    plugins = await openPlugins(page);
    counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByText("Installs with the next Mirador update.")).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    await restartAndReload(page);
    await expect(updatedNotice(page)).toHaveCount(0);
    plugins = await openPlugins(page);
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.3");
    await page.keyboard.press("Escape");
  });

  await test.step("a plugin with uncommitted edits holds back its auto-update, keeps the edits across a restart, and updates once clean", async () => {
    let plugins = await openPlugins(page);
    await plugins.getByLabel("Plugin updates").selectOption({ label: "At any restart" });
    await expect(plugins.getByLabel("Plugin updates")).toHaveValue("any-restart");
    let counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByText("Installs at the next restart."), "1.0.4 is ready on disk before the local edit").toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    const installedCounter = join(host.dataDir, "plugins", "counter");
    const hostFile = join(installedCounter, "host.ts");
    const edited = `${readFileSync(hostFile, "utf8")}\n// local edit\n`;
    writeFileSync(hostFile, edited);

    await restartAndReload(page);
    await expect(updatedNotice(page)).toHaveCount(0);
    expect(readFileSync(hostFile, "utf8"), "local edits survive the restart").toBe(edited);
    plugins = await openPlugins(page);
    counter = await detailsOf(plugins, "Counter");
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.3");
    await expect(counter.getByText("Needs your approval: its folder has uncommitted changes.")).toBeVisible({ timeout: 60_000 });
    await expect(counter.getByRole("button", { name: "Update", exact: true })).toBeVisible();
    await backToAll(counter);
    await expect(plugins.getByRole("button", { name: "Update all (3)" }), "a plugin with uncommitted edits is left out of Update all").toBeVisible();
    await page.keyboard.press("Escape");

    git(installedCounter, "checkout", "--", "host.ts");
    await restartAndReload(page);
    plugins = await openPlugins(page);
    counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.getByText("Installs at the next restart.")).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press("Escape");

    await restartAndReload(page);
    await expect(updatedNotice(page).getByRole("listitem").filter({ hasText: "Counter" })).toHaveText("Updated Counter 1.0.3 → 1.0.4 Undo");
  });
});
