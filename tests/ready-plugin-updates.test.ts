import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_PLUGIN_API, catalogPluginsOf, latestCatalogPluginsOf, type PluginManifest } from "../shared/apps.ts";

setDefaultTimeout(60_000);
import { InstalledPlugins, type Revocations } from "../host/apps/installed-plugins.ts";
import { isPlainFolderName, settleCutShortSwaps, swapPlugin } from "../host/apps/plugin-swaps.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import {
  appliesAtThisStart,
  applyReadyUpdatesAtStart,
  buildRetryWaitMs,
  heldBackBecause,
  mayUpdateByItself,
  miradorIdentity,
  miradorUpdated,
  officialness,
  pinOf,
  pinOfRepo,
  previousFolderOf,
  ReadyPluginUpdates,
  readyFolderOf,
  type OfficialPlugin,
} from "../host/apps/ready-plugin-updates.ts";
import { Store } from "../host/store.ts";
import { resolvedGit } from "../host/git-environment.ts";
import { MIRADOR_VERSION } from "../shared/version.ts";

const COUNTER = join(import.meta.dir, "fixtures", "apps", "counter");
const root = mkdtempSync(join(tmpdir(), "mirador-ready-plugin-updates-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
/** Renames once, then fails, as a host that stops between the two renames of a swap leaves it: the swap's rollback fails too. */
function renameOnlyOnce() {
  let renamed = 0;
  return async (from: string, to: string) => {
    if (renamed++ > 0) throw new Error("the host stopped here");
    renameSync(from, to);
  };
}

/** A source folder without .git, as a release's copy of Mirador is. */
const releaseSource = join(root, "mirador-release");
const NONE_REVOKED: Revocations = { revocationOf: () => null };
mkdirSync(releaseSource);

function git(folder: string, ...args: string[]) {
  const done = Bun.spawnSync(
    [resolvedGit(), "-C", folder, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { stderr: "pipe" },
  );
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return done.stdout.toString().trim();
}

const counterManifest = { name: "counter", title: "Counter", version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" }, build: "bun build.ts" };

/** The counter plugin, released as v1.0.0, whose view only exists once its build ran. */
function counterRepo(name: string) {
  const repo = join(root, name, "repo");
  cpSync(COUNTER, repo, { recursive: true });
  mkdirSync(join(repo, "src"));
  cpSync(join(COUNTER, "view.js"), join(repo, "src", "view.js"));
  rmSync(join(repo, "view.js"));
  writeFileSync(join(repo, ".gitignore"), "/view.js\n");
  writeFileSync(join(repo, "build.ts"), 'await Bun.write("view.js", Bun.file("src/view.js"));\n');
  writeFileSync(join(repo, "plugin.json"), JSON.stringify(counterManifest));
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "Count by one");
  git(repo, "tag", "v1.0.0");
  return repo;
}

/** Commits plugin.json at the version, with what else changes, and tags it v<version>. */
function release(repo: string, version: string, manifest: Partial<PluginManifest> = {}, files: Record<string, string> = {}) {
  const file = join(repo, "plugin.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...manifest, version }));
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", `Release ${version}`);
  git(repo, "tag", `v${version}`);
}

const versionIn = (folder: string) => JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8")).version;

/** A plugins folder with the counter installed at its newest release, which updates by itself, at any restart. */
async function installedCounter(name: string, official: OfficialPlugin[] = []) {
  const repo = counterRepo(name);
  const pluginsFolder = join(root, name, "plugins");
  mkdirSync(pluginsFolder, { recursive: true });
  const store = new Store(":memory:");
  store.setPluginUpdateMode("any-restart");
  const plugins = new InstalledPlugins(pluginsFolder, []);
  const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
  plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
  plugins.followsPinsWith(ready.pins);
  await plugins.add(repo, null);
  if (official.length === 0) store.setPluginUpdatesByItself("counter", true);
  return { repo, pluginsFolder, store, plugins, ready };
}

/** As the host starts again: the ready updates go in, the plugins load, and the plugins folder is listed anew. */
async function restarted(
  pluginsFolder: string,
  store: Store,
  revocations: Revocations = NONE_REVOKED,
  official: OfficialPlugin[] = [],
  latestOfficial: OfficialPlugin[] = official,
  maxApi = APP_PLUGIN_API,
) {
  const applied = await applyReadyUpdatesAtStart(pluginsFolder, store, releaseSource, revocations, official, { latestOfficial, maxApi });
  const loaded = await loadPlugins(pluginsFolder);
  const plugins = new InstalledPlugins(pluginsFolder, loaded.problems, [], maxApi);
  const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official, { latestOfficial: () => latestOfficial });
  ready.refusesRevokedFrom(revocations);
  plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
  plugins.followsPinsWith(ready.pins);
  await ready.started(applied, loaded.problems);
  return { applied, loaded, plugins, ready };
}

describe("heldBackBecause", () => {
  const installed = counterManifest as PluginManifest;
  const decided = { release: "1.0.1", undone: undefined, name: "counter", remote: "https://github.com/me/counter.git", official: [] };
  const officialCounter = [{ name: "counter", repo: "https://github.com/me/counter.git", release: "1.0.0", commit: "a".repeat(40) }];

  test("a release from the plugin's own remote, with the same build command and host modules, goes in by itself", () => {
    expect(heldBackBecause(decided)).toBeNull();
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, version: "1.0.1" } })).toBeNull();
  });

  test("a plugin that follows a branch, and a release the user undid, wait for the user", () => {
    expect(heldBackBecause({ ...decided, release: null })).toBe("not-a-release");
    expect(heldBackBecause({ ...decided, undone: "1.0.1" })).toBe("undone");
    expect(heldBackBecause({ ...decided, undone: "1.0.0" })).toBeNull();
    expect(heldBackBecause({ ...decided, undone: "1.0.1", didntLoad: "1.0.1" }), "one taken back because it didn't load").toBe("didnt-load");
    expect(heldBackBecause({ ...decided, undone: "1.0.1", didntLoad: "1.0.0" }), "an earlier release that didn't load").toBe("undone");
  });

  test("a plugin whose installed plugin.json can't be read waits, as it can't be told official or not", () => {
    expect(heldBackBecause({ ...decided, name: null, official: officialCounter })).toBe("unreadable-manifest");
    expect(heldBackBecause({ ...decided, installed: null, update: installed })).toBe("unreadable-manifest");
  });

  test("a plugin with an official one's name but cloned from another repo waits, whatever credentials or .git the remote has", () => {
    expect(heldBackBecause({ ...decided, official: [{ name: "counter", repo: "https://github.com/sodre90/counter.git", release: "1.0.0", commit: "a".repeat(40) }] })).toBe("remote-changed");
    expect(
      heldBackBecause({
        ...decided,
        official: [{ name: "counter", repo: "https://github.com/getmirador/counter.git", previousRepos: ["https://github.com/me/counter.git"], release: "1.0.0", commit: "a".repeat(40) }],
      }),
      "a clone from a former official repo stays official",
    ).toBeNull();
    expect(heldBackBecause({ ...decided, remote: "https://me:token@github.com/me/counter", official: officialCounter })).toBeNull();
    expect(heldBackBecause({ ...decided, remote: null, official: officialCounter })).toBe("remote-changed");
  });

  test("a checkout with uncommitted changes waits for the user", () => {
    expect(heldBackBecause({ ...decided, uncommittedChanges: true })).toBe("uncommitted-changes");
    expect(heldBackBecause({ ...decided, uncommittedChanges: false })).toBeNull();
  });

  test("a release that renames the plugin, changes its build command or names other host modules waits for the user", () => {
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, name: "counter-two" } })).toBe("renamed");
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, build: "bun install && bun build.ts" } })).toBe("build-changed");
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, build: undefined } })).toBe("build-changed");
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, app: { host: "dist/host.js", view: "view.js" } } })).toBe("host-code-changed");
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, canvas: { host: "canvas.ts", view: "canvas.js" } } })).toBe("host-code-changed");
    expect(heldBackBecause({ ...decided, installed, update: { ...installed, app: { host: "host.ts", view: "dist/view.js" } } }), "a view in another file runs in the canvas frame, not in Mirador").toBeNull();
  });
});

describe("which plugins update by themselves", () => {
  const official = [{ name: "review", repo: "https://github.com/sodre90/mirador-review.git", release: "1.0.0", commit: "a".repeat(40) }];
  const review = { folder: "review", name: "review", remote: "https://github.com/sodre90/mirador-review", atRelease: true };
  const counter = { folder: "counter", name: "counter", remote: "/repos/counter", atRelease: true };

  test("official plugins, by name and repo, do until the user turns it off; any other only once the user turns it on", () => {
    expect(mayUpdateByItself(review, {}, official)).toBe(true);
    expect(mayUpdateByItself(review, { review: false }, official)).toBe(false);
    expect(mayUpdateByItself(counter, {}, official)).toBe(false);
    expect(mayUpdateByItself(counter, { counter: true }, official)).toBe(true);
  });

  test("a plugin that only shares an official one's name, or whose name can't be read, isn't on by default", () => {
    expect(mayUpdateByItself({ ...review, remote: "https://github.com/someone/review.git" }, {}, official)).toBe(false);
    expect(mayUpdateByItself({ ...review, remote: null }, {}, official)).toBe(false);
    expect(mayUpdateByItself({ ...review, name: null }, {}, official)).toBe(false);
  });

  test("an official plugin cloned at a branch isn't on by default, as every push would go in unread", () => {
    expect(mayUpdateByItself({ ...review, atRelease: false }, {}, official)).toBe(false);
    expect(mayUpdateByItself({ ...review, atRelease: false }, { review: true }, official)).toBe(true);
  });
});

describe("pins of official plugins", () => {
  const official = [
    { name: "review", repo: "https://github.com/getmirador/mirador-review.git", previousRepos: ["https://github.com/sodre90/mirador-review.git"], release: "1.0.14", commit: "b".repeat(40) },
    { name: "review", repo: "https://github.com/sodre90/mirador-review.git", release: "1.0.6", commit: "c".repeat(40) },
  ];

  test("an official plugin's pin is the first listed, by name and repo or previousRepos, whatever credentials or .git the remote has", () => {
    const expected = { repo: "https://github.com/getmirador/mirador-review.git", release: "1.0.14", commit: "b".repeat(40) };
    expect(pinOf({ name: "review", remote: "https://me:token@github.com/getmirador/mirador-review" }, official)).toEqual(expected);
    expect(pinOf({ name: "review", remote: "https://me:token@github.com/sodre90/mirador-review" }, official)).toEqual(expected);
    expect(pinOf({ name: "review", remote: "https://github.com/someone/mirador-review.git" }, official)).toBeNull();
    expect(pinOf({ name: "other", remote: "https://github.com/sodre90/mirador-review.git" }, official)).toBeNull();
    expect(pinOf({ name: "review", remote: null }, official)).toBeNull();
  });

  test("an install from an official plugin's repo or previousRepos takes its canonical pin", () => {
    const expected = { repo: "https://github.com/getmirador/mirador-review.git", release: "1.0.14", commit: "b".repeat(40) };
    expect(pinOfRepo("https://github.com/getmirador/mirador-review", official)).toEqual(expected);
    expect(pinOfRepo("https://github.com/sodre90/mirador-review", official)).toEqual(expected);
    expect(pinOfRepo("https://github.com/someone/mirador-review.git", official)).toBeNull();
  });

  test("a remote over SSH names the same repo as its https address", () => {
    const expected = { repo: "https://github.com/getmirador/mirador-review.git", release: "1.0.14", commit: "b".repeat(40) };
    for (const remote of [
      "git@github.com:getmirador/mirador-review.git",
      "git@github.com:/getmirador/mirador-review.git",
      "github.com:getmirador/mirador-review.git",
      "git@GitHub.com:getmirador/mirador-review.git/",
      "git@github.com:getmirador/mirador-review/",
      "ssh://git@github.com/getmirador/mirador-review",
      "ssh://git@github.com:22/getmirador/mirador-review.git",
      "git+ssh://git@github.com/getmirador/mirador-review.git",
      "ssh+git://git@github.com/getmirador/mirador-review.git",
      "https://github.com:443/getmirador/mirador-review.git/",
      "https://GitHub.com/getmirador/mirador-review",
      "https://user:p%40ss@github.com/getmirador/mirador-review.git",
      "git@github.com:sodre90/mirador-review.git",
      "ssh://git@github.com/sodre90/mirador-review.git",
    ]) {
      expect(pinOf({ name: "review", remote }, official), remote).toEqual(expected);
      expect(pinOfRepo(remote, official), remote).toEqual(expected);
      expect(officialness({ name: "review", remote }, official), remote).toBe("official");
    }
    for (const remote of [
      "git@github.com:someone/mirador-review.git",
      "git@gitlab.com:getmirador/mirador-review.git",
      "ssh://git@github.com:2222/getmirador/mirador-review",
      "https://github.com:22/getmirador/mirador-review.git",
      "ssh://git@github.com:443/getmirador/mirador-review.git",
      "evil.example:x@github.com:getmirador/mirador-review.git",
      "[evil.example]:x@github.com:getmirador/mirador-review.git",
      "[evil.example]@github.com:getmirador/mirador-review.git",
      "ssh://[evil.example]@github.com/getmirador/mirador-review.git",
      "ssh://[evil.example]:2222@github.com/getmirador/mirador-review.git",
      "ssh://[evil.example]github.com/getmirador/mirador-review.git",
      "ssh://evil.example%2f@github.com/getmirador/mirador-review.git",
      "git+ssh://evil.example%2f@github.com/getmirador/mirador-review.git",
      "ssh+git://%5bevil.example%5d@github.com/getmirador/mirador-review.git",
      "ssh://evil.example%3a2222%2f@github.com/getmirador/mirador-review.git",
      "a@b@github.com:getmirador/mirador-review.git",
      "https://a@b@github.com/getmirador/mirador-review.git",
      "ssh://a@b@github.com/getmirador/mirador-review.git",
      "https://evil.example?@github.com/getmirador/mirador-review.git",
      "https://evil.example#@github.com/getmirador/mirador-review.git",
      "https://evil.example\\@github.com/getmirador/mirador-review.git",
      "github.com/getmirador/mirador-review",
      "github.com/getmirador/mirador-review.git",
      "http://github.com/getmirador/mirador-review.git",
      "git://github.com/getmirador/mirador-review.git",
      "file://github.com/getmirador/mirador-review.git",
      "custom-helper://github.com/getmirador/mirador-review.git",
      "SSH://git@github.com/getmirador/mirador-review.git",
      "GIT+SSH://git@github.com/getmirador/mirador-review.git",
      "SSH+GIT://git@github.com/getmirador/mirador-review.git",
      "HTTPS://github.com/getmirador/mirador-review.git",
      "toString://github.com/getmirador/mirador-review.git",
    ]) {
      expect(pinOfRepo(remote, official), remote).toBeNull();
      expect(officialness({ name: "review", remote }, official), remote).toBe("name-only");
    }
  });

  test("bracketed IPv6 remotes match across https and SSH", () => {
    const ipv6 = [{ name: "review", repo: "https://[::1]/getmirador/mirador-review.git", release: "1.0.0", commit: "e".repeat(40) }];
    const expected = { repo: "https://[::1]/getmirador/mirador-review.git", release: "1.0.0", commit: "e".repeat(40) };
    expect(pinOfRepo("git@[::1]:getmirador/mirador-review.git", ipv6)).toEqual(expected);
    expect(pinOfRepo("ssh://git@[::1]/getmirador/mirador-review", ipv6)).toEqual(expected);
    expect(pinOfRepo("ssh://git@[::1]extra/getmirador/mirador-review", ipv6)).toBeNull();
  });

  test("a local path or non-https/ssh scheme stays in its own namespace without authority spoofing", () => {
    const local = [
      { name: "counter", repo: "C:/repos/counter", release: "1.0.0", commit: "d".repeat(40) },
      { name: "win", repo: "C:\\repos\\win", release: "1.0.0", commit: "d".repeat(40) },
      { name: "posix", repo: "/repos/posix", release: "1.0.0", commit: "d".repeat(40) },
      { name: "plain", repo: "http://host/repo", release: "1.0.0", commit: "d".repeat(40) },
      { name: "gitproto", repo: "git://host/repo.git", release: "1.0.0", commit: "d".repeat(40) },
      { name: "bb", repo: "https://bitbucket.org/org/repo.git", release: "1.0.0", commit: "d".repeat(40) },
    ];
    expect(pinOfRepo("C:/repos/counter.git", local)).toEqual({ repo: "C:/repos/counter", release: "1.0.0", commit: "d".repeat(40) });
    expect(pinOfRepo("C:/repos/other", local)).toBeNull();
    expect(pinOfRepo("/repos/counter", local)).toBeNull();
    expect(pinOfRepo("C:\\repos\\win.git", local)).toEqual({ repo: "C:\\repos\\win", release: "1.0.0", commit: "d".repeat(40) });
    expect(pinOfRepo("file:///repos/posix", local)).toBeNull();
    expect(pinOfRepo("http://me:tok@host/repo.git", local)).toEqual({ repo: "http://host/repo", release: "1.0.0", commit: "d".repeat(40) });
    expect(pinOfRepo("http://evil.example\\@host/repo", local)).toBeNull();
    expect(pinOfRepo("http://a@b@host/repo", local)).toBeNull();
    expect(pinOfRepo("http://[evil.example]@host/repo", local)).toBeNull();
    expect(pinOfRepo("git://evil.example%2f@host/repo.git", local)).toBeNull();
    expect(pinOfRepo("git@bitbuc\u212Aet.org:org/repo.git", local)).toBeNull();
  });
});

describe("plugin folder names", () => {
  test("only a plain name of a folder right inside the plugins folder counts as one", () => {
    expect(["counter", "my-plugin.v2"].every(isPlainFolderName)).toBe(true);
    expect(["", ".", "..", "../data", "a/b", "/etc", "a\\b"].some(isPlainFolderName)).toBe(false);
  });
});

describe("a plugin swap cut short", () => {
  test("is finished at the next start when it put back an earlier version, which is then remembered as undone", async () => {
    const pluginsFolder = join(root, "swap-finish", "plugins");
    const [plugin, replacement, parked] = [join(pluginsFolder, "counter"), join(root, "swap-finish", "previous"), join(root, "swap-finish", "parked", "counter")];
    cpSync(COUNTER, plugin, { recursive: true });
    cpSync(COUNTER, replacement, { recursive: true });
    writeFileSync(join(replacement, "plugin.json"), JSON.stringify({ ...counterManifest, version: "0.9.0" }));
    await expect(swapPlugin(pluginsFolder, { folder: "counter", movedOutTo: parked, movingIn: replacement, whenCutShort: "finish", undoneRelease: "1.0.0", undoneBecause: "didnt-load" }, renameOnlyOnce())).rejects.toThrow();
    expect(existsSync(plugin), "the swap stopped halfway").toBe(false);

    const undone: [string, string, string][] = [];
    await settleCutShortSwaps(pluginsFolder, (folder, release, because) => undone.push([folder, release, because]));
    expect(versionIn(plugin)).toBe("0.9.0");
    expect(undone, "with why it was taken back").toEqual([["counter", "1.0.0", "didnt-load"]]);
  });

  test("refuses a folder name that leads out of the plugins folder", async () => {
    const pluginsFolder = join(root, "swap-refuses", "plugins");
    await expect(swapPlugin(pluginsFolder, { folder: "..", movedOutTo: join(root, "x"), movingIn: join(root, "y"), whenCutShort: "finish" })).rejects.toThrow("isn't the name of a folder");
  });

  test("a swap that fails before moving the plugin out leaves no journal to settle", async () => {
    const pluginsFolder = join(root, "swap-first-fails", "plugins");
    const plugin = join(pluginsFolder, "counter");
    cpSync(COUNTER, plugin, { recursive: true });
    const stopsAtOnce = async () => {
      throw new Error("the host stopped here");
    };
    await expect(swapPlugin(pluginsFolder, { folder: "counter", movedOutTo: join(root, "swap-first-fails", "parked"), movingIn: join(root, "swap-first-fails", "replacement"), whenCutShort: "finish" }, stopsAtOnce)).rejects.toThrow();
    expect(existsSync(plugin)).toBe(true);
    expect(existsSync(join(`${pluginsFolder}-swaps`, "counter.json")), "nothing was cut short to settle").toBe(false);
  });

  test("a swap that finished before its journal was removed is remembered as undone at the next start", async () => {
    const base = join(root, "swap-finished-before-journal");
    const pluginsFolder = join(base, "plugins");
    const plugin = join(pluginsFolder, "counter");
    const [movedOutTo, movingIn] = [join(base, "parked", "counter-1"), join(base, "previous", "counter")];
    cpSync(COUNTER, plugin, { recursive: true });
    mkdirSync(join(base, "parked"), { recursive: true });
    cpSync(COUNTER, movedOutTo, { recursive: true });
    writeFileSync(join(movedOutTo, "plugin.json"), JSON.stringify({ ...counterManifest, version: "1.0.1" }));
    const journal = join(`${pluginsFolder}-swaps`, "counter.json");
    mkdirSync(join(`${pluginsFolder}-swaps`), { recursive: true });
    writeFileSync(journal, JSON.stringify({ folder: "counter", movedOutTo, movingIn, whenCutShort: "finish", undoneRelease: "1.0.1", undoneBecause: "didnt-load" }));

    const undone: [string, string, string][] = [];
    await settleCutShortSwaps(pluginsFolder, (folder, release, because) => undone.push([folder, release, because]));
    expect(undone).toEqual([["counter", "1.0.1", "didnt-load"]]);
    expect(versionIn(plugin), "the finished swap is left as it put it").toBe("1.0.0");
    expect(existsSync(journal)).toBe(false);
  });
});

describe("the Mirador-updated check", () => {
  test("a different version or commit than at the last start is an update; the first start that records one isn't", () => {
    expect(miradorUpdated("version 0.11.0", "version 0.12.0")).toBe(true);
    expect(miradorUpdated("commit abc", "commit def")).toBe(true);
    expect(miradorUpdated("version 0.12.0", "version 0.12.0")).toBe(false);
    expect(miradorUpdated(null, "version 0.12.0")).toBe(false);
  });

  test("ready updates go in at every start at any restart, only at a newer Mirador with Mirador updates, and never while asking", () => {
    expect(appliesAtThisStart("any-restart", "version 0.12.0", "version 0.12.0")).toBe(true);
    expect(appliesAtThisStart("with-mirador", "version 0.12.0", "version 0.12.0")).toBe(false);
    expect(appliesAtThisStart("with-mirador", "version 0.11.0", "version 0.12.0")).toBe(true);
    expect(appliesAtThisStart("ask", "version 0.11.0", "version 0.12.0")).toBe(false);
  });

  test("a release is its version, a checkout its commit", async () => {
    expect(await miradorIdentity(releaseSource)).toBe(`version ${MIRADOR_VERSION}`);
    const checkout = join(root, "mirador-checkout");
    mkdirSync(checkout);
    git(checkout, "init", "--quiet", "-b", "main");
    git(checkout, "commit", "--quiet", "--allow-empty", "-m", "Mirador");
    expect(await miradorIdentity(checkout)).toBe(`commit ${git(checkout, "rev-parse", "HEAD")}`);
  });
});

describe("ready plugin updates", () => {
  test("a release found is cloned and built in the ready folder, and goes in at the next start, keeping the plugin it replaced", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("applies");
    release(repo, "1.0.1", {}, { "src/view.js": "document.body.textContent = 'Counting by two';\n" });
    const found = await plugins.updatesFound(null);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: false, heldBack: null }]);

    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: true, heldBack: null }]);
    expect(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "plugin", "view.js"), "utf8"), "its build ran in the ready folder").toBe("document.body.textContent = 'Counting by two';\n");
    expect(versionIn(join(pluginsFolder, "counter")), "the plugin itself stays as it is until the next start").toBe("1.0.0");
    expect(readdirSync(`${pluginsFolder}-staging`)).toEqual([]);

    const { applied, loaded } = await restarted(pluginsFolder, store);
    expect(applied).toEqual([{ folder: "counter", title: "Counter", from: "1.0.0", to: "1.0.1", restoredBecause: null }]);
    expect(loaded.problems).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    expect(readFileSync(join(pluginsFolder, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
    expect(versionIn(join(previousFolderOf(pluginsFolder), "counter"))).toBe("1.0.0");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
    expect(await restarted(pluginsFolder, store).then(({ applied }) => applied), "it goes in once").toEqual([]);
  });

  test("a newer release found later replaces the ready one", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("replaces");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    release(repo, "1.0.2");
    const found = await plugins.updatesFound(null);
    expect(ready.marked(found), "the ready release is no longer the one found").toMatchObject([{ release: "1.0.2", ready: false }]);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ release: "1.0.2", ready: true }]);
    expect((await restarted(pluginsFolder, store)).applied).toMatchObject([{ from: "1.0.0", to: "1.0.2" }]);
  });

  test("a ready update goes from disk when a later release is held back, so it can't go in at the next start", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("held-back-after-ready");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin")), "the ready update is on disk").toBe(true);

    release(repo, "1.0.2");
    store.rememberPluginUpdateUndone("counter", "1.0.2");
    const found = await plugins.updatesFound(null);
    expect(found).toMatchObject([{ release: "1.0.2" }]);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ release: "1.0.2", ready: false, heldBack: "undone" }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter")), "the stale ready update goes").toBe(false);
    expect((await restarted(pluginsFolder, store)).applied).toEqual([]);
  });

  test("a changed build command waits for the user, and its build never runs", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("build-changed");
    release(repo, "1.0.1", { build: "bun build.ts && touch ran" });
    const found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: "build-changed" }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin"))).toBe(false);
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8"))).toMatchObject({ folder: "counter", to: "1.0.1", heldBack: "build-changed" });

    const { applied, ready: afterRestart } = await restarted(pluginsFolder, store);
    expect(applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(afterRestart.marked(found), "what held it back is remembered across starts").toMatchObject([{ heldBack: "build-changed" }]);
  });

  /** A counter plugin whose 1.0.1 builds only once `comeOnline` ran, and says in `builds` each time its build ran. */
  async function counterBuildingOnlyOnline(name: string) {
    const installed = await installedCounter(name);
    const online = join(root, name, "online");
    const buildLog = join(root, name, "builds");
    const build = `(await import("node:fs")).appendFileSync(${JSON.stringify(buildLog)}, "built\\n");\nif (!(await Bun.file(${JSON.stringify(online)}).exists())) process.exit(1);\nawait Bun.write("view.js", Bun.file("src/view.js"));\n`;
    release(installed.repo, "1.0.1", {}, { "build.ts": build });
    let now = 1_000_000;
    const ready = new ReadyPluginUpdates(installed.pluginsFolder, installed.plugins, installed.store, () => [], { now: () => now });
    return {
      ...installed,
      ready,
      found: await installed.plugins.updatesFound(null),
      comeOnline: () => writeFileSync(online, ""),
      builds: () => (existsSync(buildLog) ? readFileSync(buildLog, "utf8").trim().split("\n").length : 0),
      timePasses: (ms: number) => (now += ms),
    };
  }

  test("a release whose build fails waits for the user, and its build is tried again once an hour has passed, not at every look", async () => {
    const { pluginsFolder, ready, found, comeOnline, builds, timePasses } = await counterBuildingOnlyOnline("build-fails");
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: "build-failed" }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin"))).toBe(false);

    comeOnline();
    await ready.prepare(found);
    await ready.prepare(found);
    expect(builds(), "the looks an install, a removal or an undo start don't build again").toBe(1);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: "build-failed" }]);

    timePasses(buildRetryWaitMs(1));
    await ready.prepare(found);
    expect(builds()).toBe(2);
    expect(ready.marked(found), "a build that failed for a passing reason, offline for one, goes in once it builds").toMatchObject([{ ready: true, heldBack: null }]);
  });

  test("a build that keeps failing waits twice as long before each new try, up to a day", async () => {
    const { ready, found, builds, timePasses } = await counterBuildingOnlyOnline("build-keeps-failing");
    await ready.prepare(found);
    timePasses(buildRetryWaitMs(1));
    await ready.prepare(found);
    expect(builds()).toBe(2);

    timePasses(buildRetryWaitMs(1));
    await ready.prepare(found);
    expect(builds(), "the second failure waits longer than the first").toBe(2);
    timePasses(buildRetryWaitMs(1));
    await ready.prepare(found);
    expect(builds()).toBe(3);

    expect([1, 2, 3, 20].map(buildRetryWaitMs)).toEqual([3_600_000, 7_200_000, 14_400_000, 86_400_000]);
  });

  test("a build an earlier host saw fail is tried again at the next host's first look", async () => {
    const { pluginsFolder, store, ready, found, comeOnline } = await counterBuildingOnlyOnline("build-failed-before-restart");
    await ready.prepare(found);
    comeOnline();

    const { ready: afterRestart } = await restarted(pluginsFolder, store);
    expect(afterRestart.marked(found)).toMatchObject([{ ready: false, heldBack: "build-failed" }]);
    await afterRestart.prepare(found);
    expect(afterRestart.marked(found)).toMatchObject([{ ready: true, heldBack: null }]);
  });

  test("a plugin that follows a branch waits for the user; a third-party plugin not turned on, and every plugin while asking, aren't prepared", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("not-prepared");
    release(repo, "1.0.1");
    store.setPluginUpdatesByItself("counter", false);
    let found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: null }]);
    expect(existsSync(readyFolderOf(pluginsFolder))).toBe(false);

    store.setPluginUpdatesByItself("counter", true);
    store.setPluginUpdateMode("ask");
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: null }]);
    expect(existsSync(readyFolderOf(pluginsFolder))).toBe(false);

    store.setPluginUpdateMode("any-restart");
    await plugins.remove("counter");
    await plugins.add(repo, "main");
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "Count on main");
    found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ release: null, ready: false, heldBack: "not-a-release" }]);
  });

  test("an official plugin updates by itself without being turned on, only to the release the catalog pins", async () => {
    const repo = counterRepo("official");
    const pluginsFolder = join(root, "official", "plugins");
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    let official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") }];
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);
    expect((await plugins.list())[0]?.updatesByItself).toBe(true);

    release(repo, "1.0.1");
    expect(await plugins.updatesFound(null), "a release the catalog doesn't pin yet").toEqual([]);

    official = [{ ...official[0]!, release: "1.0.1", commit: git(repo, "rev-parse", "HEAD") }];
    const found = await plugins.updatesFound(null);
    expect(found).toMatchObject([{ release: "1.0.1" }]);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: true }]);
  });

  test("a rollback from a revoked release is never prepared, and the plugin's ready update goes, so only the user rolls it back", async () => {
    const repo = counterRepo("rolls-back");
    const pluginsFolder = join(root, "rolls-back", "plugins");
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const firstRelease = { release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") };
    release(repo, "1.0.1");
    const installedRelease = { release: "1.0.1", commit: git(repo, "rev-parse", "HEAD") };
    let official: OfficialPlugin[] = [{ name: "counter", repo, ...installedRelease }];
    const revoked = new Map<string, string>();
    const revocations: Revocations = { revocationOf: (commit) => (commit === null ? null : (revoked.get(commit) ?? null)) };
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    plugins.refusesRevokedFrom(revocations);
    await plugins.add(repo, null);
    release(repo, "1.0.2");
    official = [{ name: "counter", repo, release: "1.0.2", commit: git(repo, "rev-parse", "HEAD") }];
    await ready.prepare(await plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin")), "1.0.2 is ready").toBe(true);

    revoked.set(installedRelease.commit, "It counts your keystrokes.");
    official = [{ name: "counter", repo, ...firstRelease }];
    const found = await plugins.updatesFound(null);
    expect(found).toMatchObject([{ release: "1.0.0", rollsBack: true }]);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ release: "1.0.0", ready: false, heldBack: null }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter")), "the catalog no longer pins the ready 1.0.2").toBe(false);
    expect((await restarted(pluginsFolder, store, revocations)).applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
  }, 60_000);

  test("a pinned release whose tag moved since is neither found, offered nor prepared", async () => {
    const repo = counterRepo("moved");
    const pluginsFolder = join(root, "moved", "plugins");
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const plugins = new InstalledPlugins(pluginsFolder, []);
    let official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") }];
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);
    release(repo, "1.0.1");
    official = [{ ...official[0]!, release: "1.0.1", commit: git(repo, "rev-parse", "HEAD") }];
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "Something nobody read");
    git(repo, "tag", "--force", "v1.0.1");

    expect(await plugins.updatesFound(null)).toEqual([]);
    await expect(plugins.news("counter")).rejects.toMatchObject({ problem: { code: "plugin-release-moved", release: "1.0.1", pinned: official[0]!.commit } });
    await expect(plugins.offerUpdate("counter")).rejects.toMatchObject({ problem: { code: "plugin-release-moved" } });
    await expect(plugins.cloneRelease("counter", "1.0.1")).rejects.toMatchObject({ problem: { code: "plugin-release-moved", found: git(repo, "rev-parse", "HEAD") } });
  });

  test("switching to asking, or turning a plugin off, discards its ready update", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("discards");
    release(repo, "1.0.1");
    const found = await plugins.updatesFound(null);
    await ready.prepare(found);
    ready.discard("counter");
    expect(ready.marked(found)).toMatchObject([{ ready: false }]);
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);

    await ready.prepare(found);
    ready.discardAll();
    store.setPluginUpdateMode("ask");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
    store.setPluginUpdateMode("any-restart");
    expect((await restarted(pluginsFolder, store)).applied).toEqual([]);
  });

  test("with Mirador updates, a ready update waits for a start of another Mirador", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("with-mirador");
    store.setPluginUpdateMode("with-mirador");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    expect((await restarted(pluginsFolder, store)).applied, "the first start records which Mirador it is").toEqual([]);
    expect((await restarted(pluginsFolder, store)).applied, "the same Mirador again").toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    store.rememberMiradorStartedAs("version 0.0.1");
    expect((await restarted(pluginsFolder, store)).applied).toMatchObject([{ folder: "counter", to: "1.0.1" }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
  });

  test("a ready update the catalog revoked since it was prepared doesn't go in, and goes", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("revoked-ready");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const revokedRelease = git(repo, "rev-parse", "v1.0.1^{commit}");
    const revocations: Revocations = { revocationOf: (commit) => (commit === revokedRelease ? "It sends your files away." : null) };
    expect((await restarted(pluginsFolder, store, revocations)).applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
  });

  test("a ready update doesn't go in at restart once the catalog moved the plugin's pin back, even when nothing was revoked", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("pin-moved-back");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const pinnedBack: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];

    expect((await restarted(pluginsFolder, store, NONE_REVOKED, pinnedBack)).applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
  });

  test("a ready update is discarded while running once the catalog moves the plugin's pin back to what is installed", async () => {
    let official: OfficialPlugin[] = [];
    const repo = counterRepo("pin-moved-back-live");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    release(repo, "1.0.1");
    const commit101 = git(repo, "rev-parse", "v1.0.1^{commit}");
    official = [{ name: "counter", repo, release: "1.0.1", commit: commit101 }];
    const pluginsFolder = join(root, "pin-moved-back-live", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, "v1.0.0");

    await ready.prepare(await plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(true);

    official = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];
    const found = await plugins.updatesFound(null);
    expect(found).toEqual([]);
    await ready.prepare(found);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);
  });

  test("a ready update no longer fits a plugin the user updated by hand meanwhile, and goes", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("updated-by-hand");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    release(repo, "1.0.2");
    await plugins.update("counter");
    expect((await restarted(pluginsFolder, store)).applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.2");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
  });

  test("an update that doesn't load puts the plugin it replaced back from the next start, and doesn't go in by itself again", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("restores");
    release(repo, "1.0.1", {}, { "host.ts": 'throw new Error("the counter broke");\n' });
    await ready.prepare(await plugins.updatesFound(null));

    const { applied, loaded, plugins: afterRestart, ready: readyAfterRestart } = await restarted(pluginsFolder, store);
    expect(applied).toMatchObject([{ folder: "counter", to: "1.0.1" }]);
    expect(loaded.problems.map(({ message }) => message)).toEqual([expect.stringContaining("the counter broke")]);
    expect(readyAfterRestart.appliedAtStart).toEqual([{ folder: "counter", title: "Counter", from: "1.0.0", to: "1.0.1", restoredBecause: expect.stringContaining("the counter broke") }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(afterRestart.restartNeeded).toBe(true);
    expect(store.pluginUpdatesUndone()).toEqual({ counter: "1.0.1" });
    expect(store.pluginUpdatesThatDidntLoad()).toEqual({ counter: "1.0.1" });

    const { plugins: nextPlugins, ready: nextReady } = await restarted(pluginsFolder, store);
    const found = await nextPlugins.updatesFound(null);
    await nextReady.prepare(found);
    expect(nextReady.marked(found), "the user is told it didn't load, not that they undid it").toMatchObject([{ release: "1.0.1", ready: false, heldBack: "didnt-load" }]);
  });

  test("undo puts back the plugin an update replaced at this start, once, and remembers the release", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("undo");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const { plugins: afterRestart, ready: readyAfterRestart } = await restarted(pluginsFolder, store);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    expect(afterRestart.restartNeeded).toBe(false);

    await readyAfterRestart.undo("counter");
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(afterRestart.restartNeeded).toBe(true);
    expect(store.pluginUpdatesUndone()).toEqual({ counter: "1.0.1" });
    expect(readyAfterRestart.appliedAtStart).toMatchObject([{ folder: "counter", undone: true }]);
    await expect(readyAfterRestart.undo("counter")).rejects.toThrow("can't be undone");
    await expect(readyAfterRestart.undo("other")).rejects.toThrow("other");
  });

  test("undo refuses to put back a previous release the catalog revoked since the update went in", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("undo-revoked");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const revocations: Revocations = { revocationOf: (commit) => (commit === commit100 ? "It leaks your keys." : null) };
    const { plugins: afterRestart, ready: readyAfterRestart } = await restarted(pluginsFolder, store, revocations);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");

    await expect(readyAfterRestart.undo("counter")).rejects.toMatchObject({ problem: { code: "plugin-release-revoked", reason: "It leaks your keys." } });
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    expect(afterRestart.restartNeeded).toBe(false);
    expect(store.pluginUpdatesUndone()).toEqual({});
    expect(readyAfterRestart.appliedAtStart[0]?.undone).toBeUndefined();
  });

  test("a folder name from the page is refused unless it is an installed plugin's, and nothing outside the ready folder goes", async () => {
    const { pluginsFolder, ready } = await installedCounter("refuses-folders");
    const dataFolder = join(pluginsFolder, "..");
    writeFileSync(join(dataFolder, "state.sqlite"), "the user's data");
    for (const folder of ["..", ".", "", "../plugins", "/"]) {
      expect(() => ready.discard(folder), JSON.stringify(folder)).toThrow("isn't the name of a folder");
      await expect(ready.setUpdatesByItself(folder, false), JSON.stringify(folder)).rejects.toThrow();
      await expect(ready.undo(folder), JSON.stringify(folder)).rejects.toThrow();
    }
    await expect(ready.setUpdatesByItself("not-installed", true)).rejects.toThrow("not-installed");
    ready.discardAll();
    expect(readFileSync(join(dataFolder, "state.sqlite"), "utf8")).toBe("the user's data");
    expect(existsSync(join(pluginsFolder, "counter"))).toBe(true);
  });

  for (const [label, handUpdate] of [
    ["a newer release", "1.0.2"],
    ["the same release", "1.0.1"],
  ] as const) {
    test(`an update found before the user updated by hand isn't prepared once they turn updating by itself on (${label})`, async () => {
      const { repo, pluginsFolder, store, plugins, ready } = await installedCounter(`hand-update-${handUpdate}`);
      store.setPluginUpdatesByItself("counter", false);
      release(repo, "1.0.1");
      const foundBefore = await plugins.updatesFound(null);
      if (handUpdate === "1.0.2") release(repo, "1.0.2");
      await plugins.update("counter");
      await ready.setUpdatesByItself("counter", true);
      await ready.prepare(foundBefore);
      expect(ready.marked(foundBefore), handUpdate).toMatchObject([{ ready: false, heldBack: null }]);
      expect(existsSync(join(readyFolderOf(pluginsFolder), "counter")), handUpdate).toBe(false);
      await restarted(pluginsFolder, store);
      expect(versionIn(join(pluginsFolder, "counter")), "never a downgrade").toBe(handUpdate);
    });
  }

  test("removing a plugin forgets its choices, so another one added in its folder starts afresh", async () => {
    const { store, plugins, ready } = await installedCounter("forgets");
    store.rememberPluginUpdateUndone("counter", "1.0.1", "didnt-load");
    expect(store.pluginUpdatesByItself()).toEqual({ counter: true });
    await plugins.remove("counter");
    ready.forget("counter");
    expect(store.pluginUpdatesByItself()).toEqual({});
    expect(store.pluginUpdatesUndone()).toEqual({});
    expect(store.pluginUpdatesThatDidntLoad()).toEqual({});
  });

  test("a renamed release waits for the user", async () => {
    const renamed = await installedCounter("renamed");
    release(renamed.repo, "1.0.1", { name: "counter-two" });
    const foundRenamed = await renamed.plugins.updatesFound(null);
    await renamed.ready.prepare(foundRenamed);
    expect(renamed.ready.marked(foundRenamed)).toMatchObject([{ ready: false, heldBack: "renamed" }]);
  });

  test("a clone that failed is tried again at the next look", async () => {
    const { repo, plugins, ready } = await installedCounter("retried");
    release(repo, "1.0.1");
    const found = await plugins.updatesFound(null);
    renameSync(repo, `${repo}-away`);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: false, heldBack: null }]);
    renameSync(`${repo}-away`, repo);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ ready: true }]);
  });

  test("a swap cut short at a start is rolled back at the next, and the update then goes in", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("cut-short");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.0.1");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const clone = join(readyFolderOf(pluginsFolder), "counter", "plugin");
    const previous = join(previousFolderOf(pluginsFolder), "counter");
    await expect(swapPlugin(pluginsFolder, { folder: "counter", movedOutTo: previous, movingIn: clone, whenCutShort: "roll-back" }, renameOnlyOnce())).rejects.toThrow();
    expect(existsSync(join(pluginsFolder, "counter")), "the host stopped with the plugin moved out").toBe(false);

    const { applied } = await restarted(pluginsFolder, store);
    expect(applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.1" }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    expect(versionIn(previous)).toBe("1.0.0");
    expect(store.miradorStartedAs()).toBe(`version ${MIRADOR_VERSION}`);
  });

  test("a swap whose rollback fails too loses no plugin: the next start puts it back", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("swap-fails");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    expect(await applyReadyUpdatesAtStart(pluginsFolder, store, releaseSource, NONE_REVOKED, [], { rename: renameOnlyOnce() })).toEqual([]);
    await restarted(pluginsFolder, store);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
  });

  test("a cleanup that fails or a corrupt note never keeps what went in from being told", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("cleanup-fails");
    release(repo, "1.0.1");
    await ready.prepare(await plugins.updatesFound(null));
    const locked = join(readyFolderOf(pluginsFolder), "counter", "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "held"), "held open");
    chmodSync(locked, 0o500);
    mkdirSync(join(readyFolderOf(pluginsFolder), "corrupt"));
    writeFileSync(join(readyFolderOf(pluginsFolder), "corrupt", "update.json"), "{ not json");
    try {
      expect(() => new ReadyPluginUpdates(pluginsFolder, plugins, store, () => [])).not.toThrow();
      const { applied } = await restarted(pluginsFolder, store);
      expect(applied).toMatchObject([{ folder: "counter", to: "1.0.1" }]);
      expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    } finally {
      // Windows ignores the mode, so there the cleanup succeeds and takes the folder with it.
      if (existsSync(locked)) chmodSync(locked, 0o700);
    }
  });

  test("an official plugin moved to a new repo with previousRepos keeps updating by itself from the new repo and heals its origin", async () => {
    const oldRepo = counterRepo("migrated-old");
    const newRepo = join(root, "migrated-new", "repo");
    cpSync(oldRepo, newRepo, { recursive: true });
    const pluginsFolder = join(root, "migrated", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const plugins = new InstalledPlugins(pluginsFolder, []);
    let official: OfficialPlugin[] = [{ name: "counter", repo: oldRepo, release: "1.0.0", commit: git(oldRepo, "rev-parse", "HEAD") }];
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(oldRepo, null);
    expect((await plugins.list())[0]).toMatchObject({ updatesByItself: true, official: true, source: { kind: "git", remote: oldRepo } });

    release(newRepo, "1.0.1");
    official = [{ name: "counter", repo: newRepo, previousRepos: [oldRepo], release: "1.0.1", commit: git(newRepo, "rev-parse", "HEAD") }];
    expect((await plugins.list())[0], "stays official and auto-updating before the clone moves").toMatchObject({ updatesByItself: true, official: true });

    const found = await plugins.updatesFound(null);
    expect(found).toMatchObject([{ folder: "counter", release: "1.0.1" }]);
    expect(git(join(pluginsFolder, "counter"), "remote", "get-url", "origin"), "origin heals on the check").toBe(newRepo);

    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", ready: true, heldBack: null }]);

    const { applied, plugins: afterStart } = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.1" }]);
    expect((await afterStart.list())[0]).toMatchObject({ version: "1.0.1", updatesByItself: true, official: true, source: { kind: "git", remote: newRepo } });
  });

  test("a spoofed remote never looks official to updatesByItself, official or prepare even when withoutCredentials alters it", async () => {
    const repo = counterRepo("spoofed-remote");
    const pluginsFolder = join(root, "spoofed-remote", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const official: OfficialPlugin[] = [{ name: "counter", repo: "https://github.com/getmirador/mirador-counter.git", release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") }];
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);

    const installedFolder = join(pluginsFolder, "counter");
    const listed = (await plugins.list())[0]!;
    const from = listed.source.kind === "git" ? listed.source.commit : "";
    for (const spoofed of [
      "https://evil.example\\@github.com/getmirador/mirador-counter.git",
      "https://a@b@github.com/getmirador/mirador-counter.git",
      "ssh://a@b@github.com/getmirador/mirador-counter.git",
      "ssh://[evil.example]@github.com/getmirador/mirador-counter.git",
      "ssh://evil.example%2f@github.com/getmirador/mirador-counter.git",
    ]) {
      git(installedFolder, "remote", "set-url", "origin", spoofed);
      ready.forget("counter");
      expect((await plugins.list())[0], spoofed).toMatchObject({ updatesByItself: false, official: false });
      store.setPluginUpdatesByItself("counter", true);
      const found = [{ folder: "counter", title: "Counter", from, release: "1.0.1", commits: [], rollsBack: false, ready: false, heldBack: null }];
      expect(ready.marked(found), `${spoofed} before prepare`).toMatchObject([{ folder: "counter", ready: false, heldBack: null }]);
      await ready.prepare(found);
      expect(ready.marked(found), spoofed).toMatchObject([{ folder: "counter", ready: false, heldBack: "remote-changed" }]);
    }
  });

  test("an official plugin's future-API release is pre-staged ahead of a Mirador update, kept across older-Mirador restarts, and goes in immediately when the newer Mirador starts", async () => {
    const repo = counterRepo("future-official");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    const pluginsFolder = join(root, "future-official", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");

    const rawCatalog = {
      plugins: [
        {
          name: "counter",
          title: "Counter",
          description: "Counts.",
          recommendWhen: "the user counts",
          repo,
          release: "2.0.0",
          commit: "",
          api: 38,
          older: [{ release: "1.0.0", commit: commit100, api: 1 }],
        },
      ],
    };
    const api38Settings = [
      { id: "mode", label: "Mode", choices: [{ value: "fast", label: "Fast" }, { value: "slow", label: "Slow" }], default: "fast", display: "segmented" as const },
      { id: "note", label: "Note", kind: "text" as const, shownWhen: { setting: "mode", is: "slow" } },
    ];
    release(repo, "2.0.0", { api: 38, profileSettings: api38Settings }, { "src/view.js": "document.body.textContent = 'Counting by 38';\n" });
    rawCatalog.plugins[0]!.commit = git(repo, "rev-parse", "v2.0.0^{commit}");

    const oldOfficial = catalogPluginsOf(rawCatalog, 34)!;
    const latestOfficial = latestCatalogPluginsOf(rawCatalog)!;
    expect(oldOfficial[0]!.release, "older Mirador sees the compatible older pin").toBe("1.0.0");
    expect(latestOfficial[0]!.release, "latest pins preserve the top-level future-API release").toBe("2.0.0");

    const oldPlugins = new InstalledPlugins(pluginsFolder, [], [], 34);
    const oldReady = new ReadyPluginUpdates(pluginsFolder, oldPlugins, store, () => oldOfficial, { latestOfficial: () => latestOfficial });
    oldPlugins.decidesUpdatesByItselfWith(oldReady.updatesByItself);
    oldPlugins.followsPinsWith(oldReady.pins);
    await oldPlugins.add(repo, null);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");

    const { found, checked } = await oldPlugins.findUpdates(null);
    expect(found, "future-API release is never offered on the older Mirador").toEqual([]);
    await oldReady.prepare(found, { checked, catalogRefreshed: true });
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin")), "kept away from an older Mirador's ready clone path").toBe(false);
    expect(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin", "view.js"), "utf8"), "built ahead of time").toBe("document.body.textContent = 'Counting by 38';\n");
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8"))).toMatchObject({ to: "2.0.0", heldBack: null, forNewerMirador: true });

    // Even a Mirador update or any-restart that still speaks API 34 keeps the pre-staged update on disk without installing it.
    store.setPluginUpdateMode("any-restart");
    const stillOld = await restarted(pluginsFolder, store, NONE_REVOKED, oldOfficial, latestOfficial, 34);
    expect(stillOld.applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin")), "kept for the Mirador that speaks API 38").toBe(true);

    // When a newer Mirador speaking API 39 starts in with-mirador mode, 2.0.0 swaps in immediately on its very first boot.
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");
    const newOfficial = catalogPluginsOf(rawCatalog, APP_PLUGIN_API)!;
    expect(newOfficial[0]!.release).toBe("2.0.0");
    const upgraded = await restarted(pluginsFolder, store, NONE_REVOKED, newOfficial, latestOfficial, APP_PLUGIN_API);
    expect(upgraded.applied).toEqual([{ folder: "counter", title: "Counter", from: "1.0.0", to: "2.0.0", restoredBecause: null }]);
    expect(upgraded.loaded.problems).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("2.0.0");
    expect(readdirSync(readyFolderOf(pluginsFolder))).toEqual([]);
  });

  test("a future-API release with unknown manifest fields beyond this Mirador's API can still be pre-staged, and goes if revoked or unpinned", async () => {
    const repo = counterRepo("future-unknown-fields");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    const pluginsFolder = join(root, "future-unknown-fields", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");

    release(repo, "2.0.0", {
      api: APP_PLUGIN_API + 1,
      profileSettings: [{ id: "role", label: "Role", display: "future-dial", shownWhen: { future: true } }],
    } as unknown as Partial<PluginManifest>);
    const commit200 = git(repo, "rev-parse", "v2.0.0^{commit}");
    const official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];
    let latestOfficial: OfficialPlugin[] = [{ name: "counter", repo, release: "2.0.0", commit: commit200 }];

    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official, { latestOfficial: () => latestOfficial });
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);

    const found = await plugins.updatesFound(null);
    expect(found).toEqual([]);
    await ready.prepare(found);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin")), "pre-staged despite unknown future fields").toBe(true);

    // Revoking the future-API release without moving the pin discards it while running on the next check.
    const revoked = new Map<string, string>();
    const revocations: Revocations = { revocationOf: (commit) => (commit === null ? null : (revoked.get(commit) ?? null)) };
    ready.refusesRevokedFrom(revocations);
    plugins.refusesRevokedFrom(revocations);
    revoked.set(commit200, "Bad release.");
    await ready.prepare(await plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter")), "discarded while running once revoked").toBe(false);
    revoked.clear();

    // Re-stage, then move the catalog pin back -> discarded on restart.
    await ready.prepare(await plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(true);
    store.setPluginUpdateMode("any-restart");
    latestOfficial = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];
    const afterUnpin = await restarted(pluginsFolder, store, NONE_REVOKED, official, latestOfficial);
    expect(afterUnpin.applied).toEqual([]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);

    // Re-stage and verify revoking the future-API commit also discards it at restart.
    latestOfficial.splice(0, latestOfficial.length, { name: "counter", repo, release: "2.0.0", commit: commit200 });
    await afterUnpin.ready.prepare(await afterUnpin.plugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(true);
    revoked.set(commit200, "Bad release.");
    expect((await restarted(pluginsFolder, store, revocations, official, latestOfficial)).applied).toEqual([]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);
  });

  test("a pre-staged future-API release whose full manifest fails validation on the newer Mirador is discarded instead of going in", async () => {
    const repo = counterRepo("future-bad-manifest");
    const pluginsFolder = join(root, "future-bad-manifest", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");

    release(repo, "2.0.0", {
      api: 38,
      profileSettings: [{ id: "bad", label: "Bad", display: "not-a-display" }],
    } as unknown as Partial<PluginManifest>);
    const commit200 = git(repo, "rev-parse", "v2.0.0^{commit}");
    const official: OfficialPlugin[] = [{ name: "counter", repo, release: "2.0.0", commit: commit200 }];

    const oldPlugins = new InstalledPlugins(pluginsFolder, [], [], 34);
    const oldReady = new ReadyPluginUpdates(pluginsFolder, oldPlugins, store, () => official);
    oldPlugins.decidesUpdatesByItselfWith(oldReady.updatesByItself);
    oldPlugins.followsPinsWith(oldReady.pins);
    await oldPlugins.add(repo, "v1.0.0");

    await oldReady.prepare(await oldPlugins.updatesFound(null));
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(true);

    const upgraded = await restarted(pluginsFolder, store, NONE_REVOKED, official, official, APP_PLUGIN_API);
    expect(upgraded.applied).toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);
  });

  test("a future-API release with a changed build command never builds on the older Mirador and waits for approval on the newer one", async () => {
    const repo = counterRepo("future-build-changed");
    const pluginsFolder = join(root, "future-build-changed", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");

    const marker = join(root, "future-build-changed", "ran");
    release(repo, "2.0.0", { api: 38, build: `bun build.ts && touch ${JSON.stringify(marker)}` });
    const official: OfficialPlugin[] = [{ name: "counter", repo, release: "2.0.0", commit: git(repo, "rev-parse", "v2.0.0^{commit}") }];

    const oldPlugins = new InstalledPlugins(pluginsFolder, [], [], 34);
    const oldReady = new ReadyPluginUpdates(pluginsFolder, oldPlugins, store, () => official);
    oldPlugins.decidesUpdatesByItselfWith(oldReady.updatesByItself);
    oldPlugins.followsPinsWith(oldReady.pins);
    await oldPlugins.add(repo, "v1.0.0");

    await oldReady.prepare(await oldPlugins.updatesFound(null));
    expect(existsSync(marker), "changed build command never runs").toBe(false);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(false);
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8"))).toMatchObject({ to: "2.0.0", heldBack: "build-changed", forNewerMirador: true });

    const upgraded = await restarted(pluginsFolder, store, NONE_REVOKED, official, official, APP_PLUGIN_API);
    expect(upgraded.applied).toEqual([]);
    const { found, checked } = await upgraded.plugins.findUpdates(null);
    await upgraded.ready.prepare(found, { checked, catalogRefreshed: true });
    expect(upgraded.ready.marked(found)).toMatchObject([{ release: "2.0.0", ready: false, heldBack: "build-changed" }]);
    expect(store.pluginUpdatesCatchingUp(), "user-consent hold-back retires catch-up").toEqual([]);
  });

  test("a future-API release whose build failed on the older Mirador retries on the newer one and catches up at the next restart", async () => {
    const repo = counterRepo("future-build-fails");
    const online = join(root, "future-build-fails", "online");
    const build = `if (!(await Bun.file(${JSON.stringify(online)}).exists())) process.exit(1);\nawait Bun.write("view.js", Bun.file("src/view.js"));\n`;
    release(repo, "2.0.0", { api: 38 }, { "build.ts": build });
    const official: OfficialPlugin[] = [{ name: "counter", repo, release: "2.0.0", commit: git(repo, "rev-parse", "v2.0.0^{commit}") }];
    const pluginsFolder = join(root, "future-build-fails", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");

    const oldPlugins = new InstalledPlugins(pluginsFolder, [], [], 34);
    const oldReady = new ReadyPluginUpdates(pluginsFolder, oldPlugins, store, () => official);
    oldPlugins.decidesUpdatesByItselfWith(oldReady.updatesByItself);
    oldPlugins.followsPinsWith(oldReady.pins);
    await oldPlugins.add(repo, "v1.0.0");

    await oldReady.prepare(await oldPlugins.updatesFound(null));
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8"))).toMatchObject({ to: "2.0.0", heldBack: "build-failed", forNewerMirador: true });

    writeFileSync(online, "");
    const upgraded = await restarted(pluginsFolder, store, NONE_REVOKED, official, official, APP_PLUGIN_API);
    expect(upgraded.applied).toEqual([]);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);
    const { found, checked } = await upgraded.plugins.findUpdates(null);
    await upgraded.ready.prepare(found, { checked, catalogRefreshed: true });
    expect(upgraded.ready.marked(found)).toMatchObject([{ release: "2.0.0", ready: true, appliesAtNextStart: true, heldBack: null }]);
    expect(store.pluginUpdatesCatchingUp(), "stays catching up until the update actually goes in").toEqual(["counter"]);

    const afterNextRestart = await restarted(pluginsFolder, store, NONE_REVOKED, official, official, APP_PLUGIN_API);
    expect(afterNextRestart.applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "2.0.0" }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("2.0.0");
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);
  });

  test("for a non-official auto-updating plugin, a compatible release wins while on the older Mirador, then the lowest future-API release is pre-staged", async () => {
    const repo = counterRepo("future-third-party");
    const pluginsFolder = join(root, "future-third-party", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const oldPlugins = new InstalledPlugins(pluginsFolder, [], [], 1);
    const oldReady = new ReadyPluginUpdates(pluginsFolder, oldPlugins, store, () => []);
    oldPlugins.decidesUpdatesByItselfWith(oldReady.updatesByItself);
    await oldPlugins.add(repo, null);
    store.setPluginUpdatesByItself("counter", true);

    release(repo, "1.1.0", { api: 1 });
    release(repo, "2.0.0", { api: 2 });
    release(repo, "3.0.0", { api: 5 });
    const found = await oldPlugins.updatesFound(null);
    expect(found).toMatchObject([{ release: "1.1.0" }]);
    await oldReady.prepare(found);
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8"))).toMatchObject({ to: "1.1.0", heldBack: null });

    const after110 = await restarted(pluginsFolder, store, NONE_REVOKED, [], [], 1);
    expect(after110.applied).toMatchObject([{ from: "1.0.0", to: "1.1.0" }]);

    const foundAfter110 = await after110.plugins.updatesFound(null);
    expect(foundAfter110).toEqual([]);
    await after110.ready.prepare(foundAfter110);
    expect(JSON.parse(readFileSync(join(readyFolderOf(pluginsFolder), "counter", "update.json"), "utf8")), "pre-stages the lowest future API rather than jumping to API 5").toMatchObject({ to: "2.0.0", heldBack: null, forNewerMirador: true });

    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.20.0");
    const upgraded = await restarted(pluginsFolder, store, NONE_REVOKED, [], [], 3);
    expect(upgraded.applied).toMatchObject([{ from: "1.1.0", to: "2.0.0" }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("2.0.0");
  });

  test("with Mirador updates, an update prepared in the first check after a Mirador update goes in at the next restart, while a later release waits for another Mirador update", async () => {
    const { repo, pluginsFolder, store } = await installedCounter("with-mirador-catchup");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.0.1");

    const onNewMirador = await restarted(pluginsFolder, store);
    expect(onNewMirador.applied).toEqual([]);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    release(repo, "1.0.1");
    const firstLook = await onNewMirador.plugins.findUpdates(null);
    await onNewMirador.ready.prepare(firstLook.found, { checked: firstLook.checked, catalogRefreshed: true });
    expect(onNewMirador.ready.marked(firstLook.found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: true, appliesAtNextStart: true, heldBack: null }]);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    // If the swap fails at restart, the catch-up obligation stays so the next look prepares it due at next start again.
    expect(await applyReadyUpdatesAtStart(pluginsFolder, store, releaseSource, NONE_REVOKED, [], { rename: renameOnlyOnce() })).toEqual([]);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);
    const afterFailedSwap = await restarted(pluginsFolder, store);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.0");
    const retryLook = await afterFailedSwap.plugins.findUpdates(null);
    await afterFailedSwap.ready.prepare(retryLook.found, { checked: retryLook.checked, catalogRefreshed: true });
    expect(afterFailedSwap.ready.marked(retryLook.found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: true, appliesAtNextStart: true }]);

    const afterCatchupRestart = await restarted(pluginsFolder, store);
    expect(afterCatchupRestart.applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.1" }]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);

    // A release arriving later on the same Mirador is NOT catching up and waits for the next Mirador update.
    release(repo, "1.0.2");
    const laterLook = await afterCatchupRestart.plugins.findUpdates(null);
    await afterCatchupRestart.ready.prepare(laterLook.found, { checked: laterLook.checked, catalogRefreshed: true });
    const markedLater = afterCatchupRestart.ready.marked(laterLook.found);
    expect(markedLater).toMatchObject([{ folder: "counter", release: "1.0.2", ready: true, heldBack: null }]);
    expect(markedLater[0]?.appliesAtNextStart).toBeUndefined();

    expect((await restarted(pluginsFolder, store)).applied, "plain restart leaves the mid-cycle release waiting").toEqual([]);
    expect(versionIn(join(pluginsFolder, "counter"))).toBe("1.0.1");

    store.rememberMiradorStartedAs("version 0.0.1");
    expect((await restarted(pluginsFolder, store)).applied, "the next Mirador update installs it").toMatchObject([{ folder: "counter", from: "1.0.1", to: "1.0.2" }]);
  });

  test("with Mirador updates, catch-up survives offline checks and restarts until an online check settles it, and a newer patch keeps appliesAtNextStart", async () => {
    const repo = counterRepo("with-mirador-offline");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    const pluginsFolder = join(root, "with-mirador-offline", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.0.1");
    const official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];

    const initialPlugins = new InstalledPlugins(pluginsFolder, []);
    const initialReady = new ReadyPluginUpdates(pluginsFolder, initialPlugins, store, () => official);
    initialPlugins.decidesUpdatesByItselfWith(initialReady.updatesByItself);
    initialPlugins.followsPinsWith(initialReady.pins);
    await initialPlugins.add(repo, null);

    const onNewMirador = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    // Offline look: catalog not refreshed yet, so NO_NEWS must NOT retire an official plugin's catch-up.
    await onNewMirador.ready.prepare([], { checked: new Set(["counter"]), catalogRefreshed: false });
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    // Restart before coming online preserves catch-up.
    const stillOffline = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    // Come online: catalog now pins 1.0.1 -> prepared with appliesAtNextStart.
    release(repo, "1.0.1");
    official.splice(0, official.length, { name: "counter", repo, release: "1.0.1", commit: git(repo, "rev-parse", "v1.0.1^{commit}") });
    const onlineLook = await stillOffline.plugins.findUpdates(null);
    await stillOffline.ready.prepare(onlineLook.found, { checked: onlineLook.checked, catalogRefreshed: true });
    expect(stillOffline.ready.marked(onlineLook.found)).toMatchObject([{ release: "1.0.1", ready: true, appliesAtNextStart: true }]);

    // Before restarting, 1.0.2 arrives and replaces 1.0.1, keeping appliesAtNextStart.
    release(repo, "1.0.2");
    official.splice(0, official.length, { name: "counter", repo, release: "1.0.2", commit: git(repo, "rev-parse", "v1.0.2^{commit}") });
    const patchLook = await stillOffline.plugins.findUpdates(null);
    await stillOffline.ready.prepare(patchLook.found, { checked: patchLook.checked, catalogRefreshed: true });
    expect(stillOffline.ready.marked(patchLook.found)).toMatchObject([{ release: "1.0.2", ready: true, appliesAtNextStart: true }]);

    const afterRestart = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(afterRestart.applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.2" }]);
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);
  });

  test("with Mirador updates, an up-to-date online check, turning updates-by-itself off, or switching to ask clears catch-up without resurrecting cleared folders", async () => {
    const { repo, pluginsFolder, store } = await installedCounter("with-mirador-retires");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.0.1");

    const onNewMirador = await restarted(pluginsFolder, store);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);
    const look = await onNewMirador.plugins.findUpdates(null);
    expect(look.found).toEqual([]);
    await onNewMirador.ready.prepare(look.found, { checked: look.checked, catalogRefreshed: true });
    expect(store.pluginUpdatesCatchingUp(), "settled online as up-to-date").toEqual([]);

    store.setPluginUpdatesCatchingUp(["counter"]);
    await onNewMirador.ready.setUpdatesByItself("counter", false);
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);

    // Switching to ask while a prepare is running must not be overwritten by retiring another folder.
    await onNewMirador.ready.setUpdatesByItself("counter", true);
    release(repo, "1.0.1", { build: "bun build.ts && true" });
    const changedLook = await onNewMirador.plugins.findUpdates(null);
    store.setPluginUpdatesCatchingUp(["counter", "other"]);
    const preparing = onNewMirador.ready.prepare(changedLook.found, { checked: changedLook.checked, catalogRefreshed: true });
    onNewMirador.ready.discardAll();
    store.setPluginUpdateMode("ask");
    await preparing;
    expect(store.pluginUpdatesCatchingUp(), "discardAll is never undone by an in-flight prepare").toEqual([]);
  });

  test("official is false for plain folders and links to other repos or non-git folders, and true for links to an official checkout without auto-updating", async () => {
    const officialRepo = counterRepo("official-link-source");
    const forkRepo = counterRepo("official-link-fork");
    const official: OfficialPlugin[] = [{ name: "counter", repo: officialRepo, release: "1.0.0", commit: git(officialRepo, "rev-parse", "HEAD") }];

    const listedOfficialFor = async (name: string, install: (pluginsFolder: string) => void) => {
      const pluginsFolder = join(root, `official-kind-${name}`, "plugins");
      mkdirSync(pluginsFolder, { recursive: true });
      install(pluginsFolder);
      const store = new Store(":memory:");
      const plugins = new InstalledPlugins(pluginsFolder, []);
      const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
      plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
      plugins.followsPinsWith(ready.pins);
      return (await plugins.list())[0]!;
    };

    const plain = await listedOfficialFor("plain", (folder) => cpSync(COUNTER, join(folder, "counter"), { recursive: true }));
    expect(plain).toMatchObject({ source: { kind: "folder" }, official: false, updatesByItself: false });

    const linkedPlainTarget = join(root, "official-kind-linked-plain-target");
    cpSync(COUNTER, linkedPlainTarget, { recursive: true });
    const linkedPlain = await listedOfficialFor("linked-plain", (folder) => symlinkSync(linkedPlainTarget, join(folder, "counter")));
    expect(linkedPlain).toMatchObject({ source: { kind: "linked" }, official: false, updatesByItself: false });

    const linkedOfficialTarget = join(root, "official-kind-linked-official-target");
    git(root, "clone", "--quiet", officialRepo, linkedOfficialTarget);
    const linkedOfficial = await listedOfficialFor("linked-official", (folder) => symlinkSync(linkedOfficialTarget, join(folder, "counter")));
    expect(linkedOfficial).toMatchObject({ source: { kind: "linked" }, official: true, updatesByItself: false });

    const linkedForkTarget = join(root, "official-kind-linked-fork-target");
    git(root, "clone", "--quiet", forkRepo, linkedForkTarget);
    const linkedFork = await listedOfficialFor("linked-fork", (folder) => symlinkSync(linkedForkTarget, join(folder, "counter")));
    expect(linkedFork).toMatchObject({ source: { kind: "linked" }, official: false, updatesByItself: false });
  });

  test("a checkout with modified tracked files holds back its auto-update, never swaps on restart, and resumes once clean", async () => {
    const repo = counterRepo("dirty-checkout");
    const pluginsFolder = join(root, "dirty-checkout", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    let official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") }];
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);

    const installedFolder = join(pluginsFolder, "counter");
    const editedHost = `${readFileSync(join(installedFolder, "host.ts"), "utf8")}\n// local edit\n`;
    writeFileSync(join(installedFolder, "host.ts"), editedHost);

    release(repo, "1.0.1");
    official = [{ name: "counter", repo, release: "1.0.1", commit: git(repo, "rev-parse", "HEAD") }];
    const found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: false, heldBack: "uncommitted-changes" }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);

    const stillDirty = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(stillDirty.applied).toEqual([]);
    expect(versionIn(installedFolder)).toBe("1.0.0");
    expect(readFileSync(join(installedFolder, "host.ts"), "utf8"), "local edits stay in place").toBe(editedHost);

    // Cleaning the checkout lets the next check prepare and the next restart apply it.
    git(installedFolder, "checkout", "--", "host.ts");
    const foundClean = await stillDirty.plugins.updatesFound(null);
    await stillDirty.ready.prepare(foundClean);
    expect(stillDirty.ready.marked(foundClean)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: true, heldBack: null }]);

    const updated = await restarted(pluginsFolder, store, NONE_REVOKED, official);
    expect(updated.applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.1" }]);
    expect(versionIn(installedFolder)).toBe("1.0.1");
  });

  test("local edits made after an update was already prepared stop it at restart and flip its status on the next check", async () => {
    const { repo, pluginsFolder, store, plugins, ready } = await installedCounter("dirtied-after-ready");
    release(repo, "1.0.1");
    const found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", ready: true, heldBack: null }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin"))).toBe(true);

    // Case 1: edited right before a restart, without another check in between -> applyReadyUpdates refuses to swap.
    const installedFolder = join(pluginsFolder, "counter");
    const editedHost = `${readFileSync(join(installedFolder, "host.ts"), "utf8")}\n// edited after prepare\n`;
    writeFileSync(join(installedFolder, "host.ts"), editedHost);
    const afterRestart = await restarted(pluginsFolder, store);
    expect(afterRestart.applied).toEqual([]);
    expect(versionIn(installedFolder)).toBe("1.0.0");
    expect(readFileSync(join(installedFolder, "host.ts"), "utf8")).toBe(editedHost);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter")), "discarded ready update").toBe(false);

    // Case 2: prepared again once clean, then dirtied while running -> next prepare discards ready clone and marks heldBack.
    git(installedFolder, "checkout", "--", "host.ts");
    const foundAgain = await afterRestart.plugins.updatesFound(null);
    await afterRestart.ready.prepare(foundAgain);
    expect(afterRestart.ready.marked(foundAgain)).toMatchObject([{ folder: "counter", ready: true, heldBack: null }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "plugin"))).toBe(true);

    writeFileSync(join(installedFolder, "host.ts"), editedHost);
    await afterRestart.ready.prepare(foundAgain);
    expect(afterRestart.ready.marked(foundAgain)).toMatchObject([{ folder: "counter", ready: false, heldBack: "uncommitted-changes" }]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter"))).toBe(false);

    // Cleaning again while the same host runs resumes preparation without needing a restart.
    git(installedFolder, "checkout", "--", "host.ts");
    await afterRestart.ready.prepare(foundAgain);
    expect(afterRestart.ready.marked(foundAgain)).toMatchObject([{ folder: "counter", ready: true, heldBack: null }]);
  });

  test("untracked non-ignored files hold back auto-updates and future-API pre-staging, while gitignored build outputs do not", async () => {
    const repo = counterRepo("untracked-files");
    const pluginsFolder = join(root, "untracked-files", "plugins");
    mkdirSync(pluginsFolder, { recursive: true });
    const store = new Store(":memory:");
    store.setPluginUpdateMode("any-restart");
    const commit100 = git(repo, "rev-parse", "v1.0.0^{commit}");
    let official: OfficialPlugin[] = [{ name: "counter", repo, release: "1.0.0", commit: commit100 }];
    const plugins = new InstalledPlugins(pluginsFolder, []);
    const ready = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => official);
    plugins.decidesUpdatesByItselfWith(ready.updatesByItself);
    plugins.followsPinsWith(ready.pins);
    await plugins.add(repo, null);

    const installedFolder = join(pluginsFolder, "counter");
    // Built gitignored view.js exists after add(), yet the checkout is clean and prepares 1.0.1.
    expect(existsSync(join(installedFolder, "view.js"))).toBe(true);
    release(repo, "1.0.1");
    official = [{ name: "counter", repo, release: "1.0.1", commit: git(repo, "rev-parse", "v1.0.1^{commit}") }];
    const found = await plugins.updatesFound(null);
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", ready: true, heldBack: null }]);

    // Adding a new untracked source file outside .gitignore holds back the update so it isn't lost on swap.
    const newFile = join(installedFolder, "local-helper.ts");
    writeFileSync(newFile, "export const x = 1;\n");
    await ready.prepare(found);
    expect(ready.marked(found)).toMatchObject([{ folder: "counter", ready: false, heldBack: "uncommitted-changes" }]);

    // Future-API pre-staging also holds back while dirty, and stages next-plugin once clean.
    release(repo, "2.0.0", { api: APP_PLUGIN_API + 1 });
    const latestOfficial: OfficialPlugin[] = [{ name: "counter", repo, release: "2.0.0", commit: git(repo, "rev-parse", "v2.0.0^{commit}") }];
    const futureReady = new ReadyPluginUpdates(pluginsFolder, plugins, store, () => [{ name: "counter", repo, release: "1.0.0", commit: commit100 }], { latestOfficial: () => latestOfficial });
    plugins.followsPinsWith(futureReady.pins);
    await futureReady.prepare([]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(false);

    rmSync(newFile);
    await futureReady.prepare([]);
    expect(existsSync(join(readyFolderOf(pluginsFolder), "counter", "next-plugin"))).toBe(true);
  });

  test("with Mirador updates, being temporarily dirty keeps catch-up so cleaning lets the update go in at the next restart", async () => {
    const { repo, pluginsFolder, store } = await installedCounter("dirty-catchup");
    store.setPluginUpdateMode("with-mirador");
    store.rememberMiradorStartedAs("version 0.0.1");

    const onNewMirador = await restarted(pluginsFolder, store);
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    const installedFolder = join(pluginsFolder, "counter");
    const hostFile = join(installedFolder, "host.ts");
    writeFileSync(hostFile, `${readFileSync(hostFile, "utf8")}\n// temporary edit\n`);
    release(repo, "1.0.1");
    const look = await onNewMirador.plugins.findUpdates(null);
    await onNewMirador.ready.prepare(look.found, { checked: look.checked, catalogRefreshed: true });
    expect(onNewMirador.ready.marked(look.found)).toMatchObject([{ folder: "counter", ready: false, heldBack: "uncommitted-changes" }]);
    expect(store.pluginUpdatesCatchingUp(), "temporary dirtiness does not retire catch-up").toEqual(["counter"]);

    // Repeated look while still dirty keeps catch-up too.
    await onNewMirador.ready.prepare(look.found, { checked: look.checked, catalogRefreshed: true });
    expect(store.pluginUpdatesCatchingUp()).toEqual(["counter"]);

    // Once cleaned, catch-up prepares the release as due at the next restart rather than waiting for another Mirador update.
    git(installedFolder, "checkout", "--", "host.ts");
    await onNewMirador.ready.prepare(look.found, { checked: look.checked, catalogRefreshed: true });
    expect(onNewMirador.ready.marked(look.found)).toMatchObject([{ folder: "counter", release: "1.0.1", ready: true, appliesAtNextStart: true, heldBack: null }]);

    const afterRestart = await restarted(pluginsFolder, store);
    expect(afterRestart.applied).toMatchObject([{ folder: "counter", from: "1.0.0", to: "1.0.1" }]);
    expect(store.pluginUpdatesCatchingUp()).toEqual([]);
  });
});
