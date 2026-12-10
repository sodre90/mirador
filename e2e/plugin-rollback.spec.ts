import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openPluginDetail, openPlugins, pluginTile, reloadFromRestartedHost, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host: TestHost = new TestHost({ environment: () => ({ MIRADOR_PLUGIN_UPDATE_CHECK: "on", MIRADOR_PLUGIN_CATALOG: `file://${catalogFile()}` }) });
const catalogFile = () => join(host.root, "official-plugins.json");
const repo = () => join(host.root, "counter-repo");

const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();

const commitOf = (release: string) => git(repo(), "rev-parse", `v${release}^{commit}`);

/** Commits plugin.json at the version and tags it v<version>. */
function release(version: string) {
  const manifest = join(repo(), "plugin.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), version }));
  git(repo(), "commit", "--quiet", "-am", `Release ${version}`);
  git(repo(), "tag", `v${version}`);
}

function publishCatalog(pinned: string, revoked: { commit: string; reason: string }[] = []) {
  const counter = { name: "counter", title: "Counter", description: "The counter.", recommendWhen: "the user wants a counter", repo: repo(), release: pinned, commit: commitOf(pinned) };
  writeFileSync(catalogFile(), JSON.stringify({ plugins: [counter], revoked }));
}

const KEYSTROKES = "It counts your keystrokes.";

/** Counter, official, installed and running at its pinned release 1.1.0, with 1.2.0 released since; the catalog revokes nothing yet. */
test.beforeAll(async () => {
  cpSync(join(import.meta.dirname, "..", "tests", "fixtures", "apps", "counter"), repo(), { recursive: true });
  git(repo(), "init", "--quiet", "-b", "main");
  git(repo(), "add", ".");
  git(repo(), "commit", "--quiet", "-m", "Count by one");
  git(repo(), "tag", "v1.0.0");
  release("1.1.0");
  const plugins = join(host.dataDir, "plugins");
  mkdirSync(plugins, { recursive: true });
  git(plugins, "-c", "advice.detachedHead=false", "clone", "--quiet", "--branch=v1.1.0", repo(), "counter");
  publishCatalog("1.1.0");
  release("1.2.0");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const revokedBanner = (page: Page) => page.getByRole("alert", { name: "Plugins revoked while they run" });

test("a plugin at a revoked release is offered the release the catalog pins instead, and rolls back to it only once the user agrees", async ({ page }) => {
  await signIn(page, host);
  const plugins = await openPlugins(page);
  const tile = pluginTile(plugins, "Installed", "Counter");
  await expect(tile).not.toContainText("Revoked");
  await expect(tile.getByRole("button", { name: "Roll back Counter" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await test.step("once the catalog revokes the installed release and pins a newer one, the tile and the banner offer to update to it", async () => {
    publishCatalog("1.2.0", [{ commit: commitOf("1.1.0"), reason: KEYSTROKES }]);
    await openPlugins(page);
    await expect(tile, "opening Plugins fetches the catalog").toContainText("Revoked");
    await expect(tile.getByRole("button", { name: "Update Counter" }), "the revocation sends Mirador looking for news").toBeVisible();
    await page.keyboard.press("Escape");
    await expect(revokedBanner(page).locator("li")).toHaveText(`The list of official plugins revoked the Counter release you run: ${KEYSTROKES} Update it to 1.2.0 in Plugins, or restart Mirador to stop it.`);
  });

  await test.step("once the catalog revokes that one too, and then moves only its pin to an older release without revoking anything new, Plugins offers to roll back to it right away", async () => {
    const bothRevoked = [
      { commit: commitOf("1.1.0"), reason: KEYSTROKES },
      { commit: commitOf("1.2.0"), reason: KEYSTROKES },
    ];
    publishCatalog("1.2.0", bothRevoked);
    await revokedBanner(page).getByRole("button", { name: "Open Plugins" }).click();
    await expect(tile.getByRole("button", { name: "Update Counter" })).toHaveCount(0);
    await expect(tile.getByRole("button", { name: "Roll back Counter" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Pin-only change: revocations stay identical, only the pin moves to 1.0.0.
    publishCatalog("1.0.0", bothRevoked);
    await openPlugins(page);
    await expect(tile.getByRole("button", { name: "Roll back Counter" })).toBeVisible();
    await expect(tile, "a rollback is no update").not.toContainText("Update available");
    await expect(plugins.getByRole("button", { name: /^Update all/ })).toHaveCount(0);
    const counter = await openPluginDetail(plugins, "Counter");
    await expect(counter.locator(".plugin-release")).toHaveText("1.1.0 → 1.0.0");
    await expect(counter.getByRole("button", { name: "Roll back", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    const banner = revokedBanner(page);
    await expect(banner.locator("li")).toHaveText(`The list of official plugins revoked the Counter release you run: ${KEYSTROKES} Roll it back to 1.0.0 in Plugins, or restart Mirador to stop it.`);
    await banner.getByRole("button", { name: "Open Plugins" }).click();
    await expect(plugins, "the banner opens Plugins").toBeVisible();
  });

  await test.step("the tile's Roll back asks first, then puts the pinned release in for the next start, and the banner only asks for the restart", async () => {
    await tile.getByRole("button", { name: "Roll back Counter" }).click();
    const asked = plugins.getByRole("group", { name: "Roll Counter back?" });
    await expect(asked.locator(".plugin-version")).toHaveText("1.0.0");
    await expect(asked.locator(".plugin-source")).toContainText("release 1.0.0");
    await asked.getByRole("button", { name: "Roll back", exact: true }).click();
    await expect(tile).toContainText("used from the next start");
    await expect(tile.getByRole("button", { name: "Roll back Counter" }), "nothing is left to roll back").toHaveCount(0);
    await page.keyboard.press("Escape");
    const banner = revokedBanner(page);
    await expect(banner.locator("li")).toHaveText(`The list of official plugins revoked the Counter release you run: ${KEYSTROKES} Restart Mirador to stop it.`);
    await expect(banner.getByRole("button", { name: "Open Plugins" })).toHaveCount(0);
  });

  await test.step("after the restart the pinned release runs: no banner, and Plugins shows it as fine", async () => {
    await host.restart();
    await reloadFromRestartedHost(page);
    await expect(revokedBanner(page)).toHaveCount(0);
    await openPlugins(page);
    await expect(tile).not.toContainText("Revoked");
    await expect(tile).not.toContainText("Didn't load");
    const counter = await openPluginDetail(plugins, "Counter");
    await counter.getByText("Details", { exact: true }).click();
    await expect(counter.locator(".plugin-upkeep dl")).toContainText("Version1.0.0");
  });
});
