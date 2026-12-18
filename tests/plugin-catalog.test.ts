import { afterAll, expect, test } from "bun:test";
import { APP_PLUGIN_API, catalogPluginsOf, latestCatalogPluginsOf, revokedReleasesOf, type PluginKind } from "../shared/apps.ts";
import { offeredPluginsGuidance } from "../host/canvas/guidance.ts";
import { answerPluginsList, PluginCatalog, revokedWhileRunning } from "../host/plugin-catalog.ts";
import { HostProblemError, type HostProblem } from "../shared/host-problems.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { Store } from "../host/store.ts";

const media = {
  name: "media",
  title: "Media",
  description: "Edit a video with the agent.",
  recommendWhen: "the user wants to edit a video",
  repo: "https://github.com/sodre90/mirador-media.git",
  release: "1.1.4",
  commit: "978acf8a3e4d0b1c2f5e6d7c8b9a0f1e2d3c4b5a",
};
const checklist = {
  name: "checklist",
  title: "Checklist",
  description: "Steps, ticked.",
  recommendWhen: "the work has several steps",
  repo: "https://github.com/sodre90/mirador-checklist.git",
  release: "1.0.6",
  commit: "db96375471067cf1d740971c1acdce65c945a546",
};

let served: unknown = { plugins: [media, checklist] };
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (served === null ? new Response("gone", { status: 500 }) : Response.json(served)) });
afterAll(() => server.stop(true));
const url = `http://127.0.0.1:${server.port}/index.json`;

test("the catalog keeps the entries it can read: each with a repo to clone", () => {
  expect(catalogPluginsOf({ plugins: [media, checklist] })).toEqual([media, checklist]);
  expect(
    catalogPluginsOf({
      plugins: [{ ...media, repo: "" }, { ...checklist, repo: undefined }, { ...media, name: "Media" }, { ...media, recommendWhen: "" }, checklist],
    }),
  ).toEqual([checklist]);
  expect(catalogPluginsOf({ plugins: "media" })).toBeNull();
  expect(catalogPluginsOf(null)).toBeNull();
});

test("the catalog keeps only entries pinned to a release at a full commit, so a newer tag nobody read never installs", () => {
  const { release: _release, commit: _commit, ...unpinned } = media;
  expect(
    catalogPluginsOf({
      plugins: [unpinned, { ...unpinned, branch: "main" }, { ...media, release: "v1.1.4" }, { ...media, commit: "978acf8" }, { ...media, commit: media.commit.toUpperCase() }, checklist],
    }),
  ).toEqual([checklist]);
});

const needsNewerMirador = APP_PLUGIN_API + 1;
const newest = { ...media, release: "2.0.0", commit: "a".repeat(40), api: needsNewerMirador, description: "Edit a video in 3D.", tagline: "Videos in 3D.", kinds: ["app", "canvas"] as PluginKind[] };
const previous = { release: "1.1.4", commit: media.commit, api: APP_PLUGIN_API, description: media.description, tagline: "Mark a moment.", kinds: ["app"] as PluginKind[] };

test("the catalog has each plugin at its newest release this Mirador runs, described as that release", () => {
  const runs = { ...newest, api: APP_PLUGIN_API };
  expect(catalogPluginsOf({ plugins: [{ ...runs, older: [previous] }] })).toEqual([runs]);
  expect(catalogPluginsOf({ plugins: [{ ...newest, older: [previous] }] })).toEqual([{ ...newest, ...previous }]);
  const earlier = { ...previous, release: "1.0.0", commit: "b".repeat(40), api: 2 };
  expect(catalogPluginsOf({ plugins: [{ ...newest, older: [earlier, { ...previous, release: "1.9.0", api: needsNewerMirador }, previous] }] })).toEqual([{ ...newest, ...previous }]);
  const { release, commit, api } = previous;
  expect(catalogPluginsOf({ plugins: [{ ...newest, older: [{ release, commit, api }] }] }), "a field it leaves out is the entry's").toEqual([{ ...newest, release, commit, api }]);
  expect(latestCatalogPluginsOf({ plugins: [{ ...newest, older: [previous] }] }), "latest keeps the top-level release before older fallback").toEqual([newest]);
});

test("an older release the catalog doesn't name in full, by version, commit and plugin API, is never taken, and it can't change which plugin the entry is", () => {
  const unreadable = [{ ...previous, commit: "978acf8" }, { ...previous, release: "v1.1.4" }, { ...previous, api: "1" }, { ...previous, api: undefined }, { ...previous, description: "" }, null, "1.1.4"];
  expect(catalogPluginsOf({ plugins: [{ ...newest, older: unreadable }, { ...newest, older: "1.1.4" }, newest] })).toEqual([newest, newest, newest]);
  expect(catalogPluginsOf({ plugins: [{ ...newest, older: [{ ...previous, name: "evil", repo: "https://example.com/evil.git", previousRepos: ["https://example.com/old.git"] }] }] })).toEqual([{ ...newest, ...previous }]);
  expect(catalogPluginsOf({ plugins: [{ ...media, api: "23" }, { ...media, api: 0 }] }), "an entry whose API can't be read is found out once cloned").toEqual([media, media]);
});

test("a plugin whose every release needs a newer Mirador isn't offered, installed or shown, unless it is installed, and keeps its pin", async () => {
  served = { plugins: [newest, checklist] };
  const installed = new Set<string>();
  const catalog = new PluginCatalog(new Store(":memory:"), url, (name) => installed.has(name));
  await catalog.refresh();
  expect(catalog.notInstalled()).toEqual([checklist]);
  expect(catalog.shown()).toEqual([checklist]);
  expect(() => catalog.installable("media")).toThrow("Media needs a newer Mirador.");
  expect(() => catalog.installable("evil")).toThrow("evil is not an official plugin; they are checklist.");
  expect(catalog.all.map(({ name, release }) => [name, release])).toEqual([["media", "2.0.0"], ["checklist", "1.0.6"]]);

  installed.add("media");
  expect(catalog.shown().map(({ name }) => name)).toEqual(["media", "checklist"]);
  expect(catalog.notInstalled()).toEqual([checklist]);

  served = { plugins: [{ ...newest, older: [previous] }, checklist] };
  installed.clear();
  await catalog.refresh();
  expect(catalog.installable("media")).toMatchObject({ release: "1.1.4", commit: media.commit });
  served = { plugins: [media, checklist] };
});

test("the catalog keeps an entry's icon and pictures when it can show them, and the entry without them when it can't", () => {
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>';
  const screenshot = { url: "https://raw.githubusercontent.com/sodre90/mirador-media/v1.2.0/screenshots/marking.png", caption: "Marking a frame" };
  expect(catalogPluginsOf({ plugins: [{ ...media, icon, screenshots: [screenshot] }] })).toEqual([{ ...media, icon, screenshots: [screenshot] }]);
  expect(
    catalogPluginsOf({ plugins: [{ ...media, icon: "<script>alert(1)</script>", screenshots: [{ url: "http://example.com/a.png", caption: "Plain http" }, { url: screenshot.url }, screenshot] }] }),
  ).toEqual([{ ...media, screenshots: [screenshot] }]);
  expect(catalogPluginsOf({ plugins: [{ ...media, icon: `<svg>${"x".repeat(70_000)}</svg>`, screenshots: "none" }] })).toEqual([media]);
});

test("offers the plugins not installed yet, keeps the last catalog fetched when the next fetch fails, and across restarts", async () => {
  const store = new Store(":memory:");
  const installed = new Set<string>();
  const catalog = new PluginCatalog(store, url, (name) => installed.has(name));
  expect(catalog.all).toEqual([]);
  await catalog.refresh();
  expect(catalog.all.map(({ name }) => name)).toEqual(["media", "checklist"]);
  expect(catalog.notInstalled()).toEqual([media, checklist]);

  served = null;
  await catalog.refresh();
  expect(catalog.all.map(({ name }) => name)).toEqual(["media", "checklist"]);
  expect(new PluginCatalog(store, null, () => false).all.map(({ name }) => name)).toEqual(["media", "checklist"]);

  installed.add("media");
  expect(catalog.notInstalled()).toEqual([checklist]);
  served = { plugins: [media, checklist] };
});

test("reads the releases the catalog revokes, by full commit in any case and with a reason; none from a catalog that lists none", () => {
  const sendsFiles = { commit: media.commit, reason: "It sends your files away." };
  expect(revokedReleasesOf({ plugins: [], revoked: [sendsFiles] })).toEqual([sendsFiles]);
  expect(revokedReleasesOf({ revoked: [{ ...sendsFiles, commit: media.commit.toUpperCase() }] })).toEqual([sendsFiles]);
  expect(revokedReleasesOf({ revoked: [{ ...sendsFiles, commit: media.commit.slice(0, 7) }, { ...sendsFiles, reason: " " }, { commit: media.commit }, "x", null] })).toEqual([]);
  expect(revokedReleasesOf({ plugins: [] })).toEqual([]);
  expect(revokedReleasesOf(null)).toEqual([]);
});

test("tells why a release is revoked, from the last catalog fetched and across restarts, and says when the revoked ones change", async () => {
  const store = new Store(":memory:");
  const catalog = new PluginCatalog(store, url, () => false);
  let told = 0;
  catalog.tellsRevocationsTo(() => told++);
  served = { plugins: [media, checklist], revoked: [{ commit: media.commit, reason: "It sends your files away." }] };
  await catalog.refresh();
  expect(catalog.revocationOf(media.commit)).toBe("It sends your files away.");
  expect(catalog.revocationOf(checklist.commit)).toBeNull();
  expect(catalog.revocationOf(null)).toBeNull();
  expect(told).toBe(1);

  await catalog.refresh();
  expect(told, "the same revocations again aren't news").toBe(1);
  expect(new PluginCatalog(store, null, () => false).revocationOf(media.commit)).toBe("It sends your files away.");

  served = { plugins: [media, checklist] };
  await catalog.refresh();
  expect(catalog.revocationOf(media.commit)).toBeNull();
  expect(told).toBe(2);
});

test("tells change listeners when a plugin's pin moves, even when revocations stay the same, and stays quiet on description-only edits", async () => {
  const store = new Store(":memory:");
  const catalog = new PluginCatalog(store, url, () => false);
  let revocationsTold = 0;
  let changesTold = 0;
  catalog.tellsRevocationsTo(() => revocationsTold++);
  catalog.tellsChangesTo(() => changesTold++);

  served = { plugins: [media, checklist] };
  await catalog.refresh();
  expect(revocationsTold).toBe(0);
  expect(changesTold).toBe(1);

  served = { plugins: [{ ...media, description: "Updated wording only." }, checklist] };
  await catalog.refresh();
  expect(changesTold, "wording changes don't move pins or revocations").toBe(1);

  served = { plugins: [{ ...media, release: "0.3.0", commit: "c".repeat(40) }, checklist] };
  await catalog.refresh();
  expect(revocationsTold, "a pin-only change doesn't fire revocation listeners").toBe(0);
  expect(changesTold, "a pin-only change fires change listeners").toBe(2);

  served = { plugins: [{ ...media, repo: "https://github.com/getmirador/mirador-media.git", previousRepos: [media.repo], release: "0.3.0", commit: "c".repeat(40) }, checklist] };
  await catalog.refresh();
  expect(revocationsTold, "a repo migration doesn't fire revocation listeners").toBe(0);
  expect(changesTold, "a repo migration fires change listeners so existing clones recount and heal").toBe(3);

  served = { plugins: [{ ...newest, older: [previous] }, checklist] };
  await catalog.refresh();
  expect(catalog.all.find(({ name }) => name === "media")?.release).toBe("1.1.4");
  expect(catalog.latest.find(({ name }) => name === "media")?.release).toBe("2.0.0");
  const beforeLatestMove = changesTold;
  served = { plugins: [{ ...newest, release: "2.1.0", commit: "d".repeat(40), older: [previous] }, checklist] };
  await catalog.refresh();
  expect(changesTold, "moving the future-API top-level pin fires change listeners even while older stays the same").toBe(beforeLatestMove + 1);
  expect(catalog.latest.find(({ name }) => name === "media")?.release).toBe("2.1.0");
  served = { plugins: [media, checklist] };
});

test("tracks whether the catalog was fetched since startup, treating a catalog without a URL as already refreshed", async () => {
  expect(new PluginCatalog(new Store(":memory:"), null, () => false).refreshed).toBe(true);
  const catalog = new PluginCatalog(new Store(":memory:"), url, () => false);
  expect(catalog.refreshed).toBe(false);
  served = null;
  await catalog.refresh();
  expect(catalog.refreshed, "a failed fetch doesn't count as refreshed").toBe(false);
  served = { plugins: [media, checklist] };
  await catalog.refresh();
  expect(catalog.refreshed).toBe(true);
});

test("a plugin running since the start at a release revoked since is named once, with why; one at a commit that's fine, or not in git, isn't", () => {
  const running = [
    { folder: "/plugins/media", manifest: { title: "Media" } },
    { folder: "/plugins/media", manifest: { title: "Media" } },
    { folder: "/plugins/checklist", manifest: { title: "Checklist" } },
    { folder: "/plugins/local", manifest: { title: "Local" } },
  ];
  const commitsAtStart = new Map([
    ["/plugins/media", media.commit],
    ["/plugins/checklist", checklist.commit],
  ]);
  const revocations = { revocationOf: (commit: string | null) => (commit === media.commit ? "It sends your files away." : null) };
  expect(revokedWhileRunning(running, commitsAtStart, revocations)).toEqual([{ folder: "media", title: "Media", reason: "It sends your files away." }]);
});

test("installs only an official plugin that isn't installed yet", async () => {
  const installed = new Set<string>();
  const catalog = new PluginCatalog(new Store(":memory:"), url, (name) => installed.has(name));
  await catalog.refresh();
  expect(catalog.installable("media").repo).toBe(media.repo);
  expect(() => catalog.installable("evil")).toThrow("evil is not an official plugin; they are media, checklist.");
  installed.add("media");
  expect(() => catalog.installable("media")).toThrow("Media is installed already.");
});

test("the agent hears of the plugins not installed, a line each, and of the tool that asks before installing", () => {
  expect(offeredPluginsGuidance([])).toEqual([]);
  const [tool, line] = offeredPluginsGuidance([media]);
  expect(tool).toContain("call plugin_install, which asks them before installing anything");
  expect(line).toBe("  - media (Media): Edit a video with the agent. Recommend it when the user wants to edit a video.");
  const [, shorter] = offeredPluginsGuidance([{ ...media, tagline: "Mark a moment; the agent edits." }]);
  expect(shorter).toBe("  - media (Media): Mark a moment; the agent edits. Recommend it when the user wants to edit a video.");
});

test("the catalog keeps an entry's tagline, kinds and previousRepos when they can be read, and the entry without them when they can't", () => {
  expect(catalogPluginsOf({ plugins: [{ ...media, tagline: "Mark a moment; the agent edits.", kinds: ["app"], previousRepos: ["https://github.com/old/mirador-media.git"] }] })).toEqual([
    { ...media, tagline: "Mark a moment; the agent edits.", kinds: ["app"], previousRepos: ["https://github.com/old/mirador-media.git"] },
  ]);
  expect(catalogPluginsOf({ plugins: [{ ...media, tagline: "x".repeat(121), kinds: ["app", "widget", "canvas"], previousRepos: [" ", 42, "https://github.com/old/mirador-media.git"] }] })).toEqual([
    { ...media, kinds: ["app", "canvas"], previousRepos: ["https://github.com/old/mirador-media.git"] },
  ]);
  expect(catalogPluginsOf({ plugins: [{ ...media, tagline: " ", kinds: "app", previousRepos: "https://github.com/old/mirador-media.git" }] })).toEqual([media]);
  expect(catalogPluginsOf({ plugins: [{ ...media, previousRepos: ["", "  ", null] }] })).toEqual([media]);
});

test("fetches a picture the catalog lists once, for the page, and nothing it doesn't list or that isn't an image", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
  const picture = { url: "https://raw.githubusercontent.com/sodre90/mirador-media/v1.1.3/screenshots/marks.png", caption: "Marks" };
  const notAnImage = { url: "https://raw.githubusercontent.com/sodre90/mirador-media/v1.1.3/README.md", caption: "Readme" };
  const store = new Store(":memory:");
  store.savePluginCatalog({ plugins: [{ ...media, screenshots: [picture, notAnImage] }] });
  const catalog = new PluginCatalog(store, null, () => false);
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetched.push(String(input));
    return new Response(String(input) === picture.url ? png : "# Media");
  }) as typeof fetch;
  try {
    expect(await catalog.screenshot(picture.url)).toEqual({ bytes: png, mimeType: "image/png" });
    expect(await catalog.screenshot(picture.url)).toEqual({ bytes: png, mimeType: "image/png" });
    expect(await catalog.screenshot(notAnImage.url)).toBeNull();
    expect(await catalog.screenshot("https://example.com/elsewhere.png")).toBeNull();
    expect(fetched).toEqual([picture.url, notAnImage.url]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

const listedNone: ServerMessage = { type: "plugins.listed", folder: "/plugins", plugins: [], restartNeeded: false };

test("plugins.list is answered with why the plugins couldn't be listed, once, and the catalog isn't fetched for nothing", async () => {
  const sent: ServerMessage[] = [];
  let refreshed = false;
  const problem: HostProblem = { code: "git-fetch-failed", output: "fatal: no network" };
  await answerPluginsList(
    (message) => sent.push(message),
    () => Promise.reject(new HostProblemError(problem)),
    async () => void (refreshed = true),
  );
  expect(sent).toEqual([{ type: "plugins.list-failed", problem: new HostProblemError(problem).message, problemAbout: problem }]);
  expect(refreshed).toBe(false);
});

test("plugins.list is answered with the plugins at once, then again once the catalog was fetched", async () => {
  const sent: ServerMessage[] = [];
  const events: string[] = [];
  const listed = async () => {
    events.push("listed");
    return { ...listedNone, restartNeeded: events.length > 1 };
  };
  await answerPluginsList((message) => sent.push(message), listed, async () => void events.push("refreshed"));
  expect(events).toEqual(["listed", "refreshed", "listed"]);
  expect(sent).toEqual([listedNone, { ...listedNone, restartNeeded: true }]);
});

test("a listing that fails after the plugins were sent leaves them as sent, with no problem", async () => {
  const sent: ServerMessage[] = [];
  const listed = async () => {
    if (sent.length > 0) throw new Error("gone");
    return listedNone;
  };
  await expect(answerPluginsList((message) => sent.push(message), listed, async () => {})).rejects.toThrow("gone");
  expect(sent).toEqual([listedNone]);
});
