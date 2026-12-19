import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppDocuments, AppFileRefused, takenUpWords, type AppPublisher, type AppViewAsk } from "../host/apps/documents.ts";
import { AppProblem, loadPlugins } from "../host/apps/plugins.ts";
import { appFileResponse } from "../host/server.ts";
import { Store } from "../host/store.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";
import { warningsBesidesSlowQueries } from "./warnings-besides-slow-queries.ts";
import { APP_MEDIA_PATH, APP_PLUGIN_API, APP_RECENT_FILES, MAX_APP_SELECTION, appHistoryEntries, appFilesUrl, appFileUrl, appMediaGrantUrl, appOpenUrl, appPromptText, type AppAuthor, type AppDocumentState, type OpenApp } from "../shared/apps.ts";

setDefaultTimeout(30_000);

const FIXTURE_APPS = join(import.meta.dir, "fixtures", "apps");

function recordingPublisher() {
  const states: AppDocumentState[] = [];
  const openAppLists: OpenApp[][] = [];
  const publisher: AppPublisher = { openAppsChanged: (openApps) => openAppLists.push(openApps), stateChanged: (state) => states.push(state) };
  return { publisher, states, openAppLists };
}

/** Conversations every app open belongs to: c1 and c2 of workspace w1, in the folder it has. */
function addConversations(store: Store, ...ids: string[]) {
  const { position: _, ...conversation } = storeWithConversation().findConversation("c1")!;
  for (const id of ids) if (!store.findConversation(id)) store.insertConversation({ ...conversation, id });
}

async function setUp(store = new Store(":memory:"), workspacePath = mkdtempSync(join(tmpdir(), "app-workspace-")), maxFileBytes?: number) {
  if (!store.findWorkspace("w1")) store.insertWorkspace({ id: "w1", name: "p", path: workspacePath, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  addConversations(store, "c1", "c2");
  const { apps: plugins } = await loadPlugins(FIXTURE_APPS);
  const recorded = recordingPublisher();
  const apps = new AppDocuments(store, plugins, recorded.publisher, maxFileBytes);
  const fileText = () => readFileSync(join(workspacePath, "counter.json"), "utf8");
  return { store, workspacePath, apps, fileText, ...recorded };
}

/** Workspace w1, in a folder of its own, with conversation c1 working in a worktree of its own and c2 in the workspace. */
async function setUpWithWorktree() {
  const setup = await setUp();
  const worktreeFolder = mkdtempSync(join(tmpdir(), "app-worktree-"));
  const { position: _, ...conversation } = setup.store.findConversation("c1")!;
  setup.store.deleteConversation("c1");
  setup.store.insertConversation({ ...conversation, id: "c1", worktree: { id: "wt1", root: worktreeFolder, folder: worktreeFolder, branch: "mirador/wt1" } });
  return { ...setup, worktreeFolder };
}

/** The document one conversation has open in an app. */
function documentOf(apps: AppDocuments, conversationId = "c1", app = "counter") {
  return apps.openApps().find((open) => open.conversationId === conversationId && open.app === app)!.documentId;
}

const openOf = (apps: AppDocuments, conversationId: string) => apps.openApps().find((open) => open.conversationId === conversationId)!;

function stateOf(apps: AppDocuments, conversationId = "c1", app = "counter"): AppDocumentState {
  return apps.state(documentOf(apps, conversationId, app))!;
}

async function eventually(check: () => void, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(25);
    }
  }
}

const COUNTER_TASKS =
  "Tasks, which app_run runs:\n- count-up: Count up three times\n- sign: Sign as whoever ran it\n- write-count: Write the count to counted.txt\n- wait: Wait until stopped\n- fail: Fail on purpose";

/** Longer than the watcher's settling time, so an edit it should ignore has had its chance to show. */
const watcherHadItsChance = () => Bun.sleep(500);

function pluginFolder(files: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "plugins-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

describe("loadPlugins", () => {
  test("loads an app plugin and serves its view under a hash of its code", async () => {
    const { apps: plugins, problems } = await loadPlugins(FIXTURE_APPS);
    expect(problems).toEqual([]);
    const { apps } = await setUp();
    const [counter] = apps.installed();
    expect(counter).toMatchObject({ name: "counter", title: "Counter" });
    expect(counter!.viewPath).toMatch(/^\/apps\/counter\/[0-9a-f]{16}\/view\.js$/);
    expect(new TextDecoder().decode(apps.viewCode(counter!.viewPath)!)).toContain("window.mirador.onState");
    expect(apps.viewCode("/apps/counter/0000000000000000/view.js")).toBeNull();
    expect(plugins).toHaveLength(1);
  });

  test("reports a plugin that fails to load and still loads the others", async () => {
    const folder = pluginFolder({
      "broken-json/plugin.json": "{",
      "old-api/plugin.json": JSON.stringify({ name: "old-api", title: "Old", version: "1.0.0", api: 99, app: { host: "host.ts", view: "view.js" } }),
      "taskless/plugin.json": JSON.stringify({ name: "taskless", title: "Taskless", version: "1.0.0", api: 2, app: { host: "host.ts", view: "view.js" } }),
      "taskless/host.ts": `export default { parse() {}, serialize() {}, apply() {}, describe() {}, create() {}, tasks: { render: { title: "Render" }, ok: { title: "Ok", run: async () => "" } } };`,
      "taskless/view.js": "",
      "no-exports/plugin.json": JSON.stringify({ name: "no-exports", title: "None", version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" } }),
      "no-exports/host.ts": "export const parse = () => 1;",
      "no-exports/view.js": "",
      "unbuilt/plugin.json": JSON.stringify({ name: "unbuilt", title: "Unbuilt", version: "1.0.0", api: 1, app: { host: "host.ts", view: "dist/view.js" } }),
      "unbuilt/host.ts": "export default {};",
      "escapes/plugin.json": JSON.stringify({ name: "escapes", title: "Escapes", version: "1.0.0", api: 1, app: { host: "../outside.ts", view: "view.js" } }),
      "short-version/plugin.json": JSON.stringify({ name: "short-version", title: "Short", version: "1.0", api: 2, app: { host: "host.ts", view: "view.js" } }),
      "just-a-folder/readme.md": "not a plugin",
    });
    cpSync(join(FIXTURE_APPS, "counter"), join(folder, "counter"), { recursive: true });
    const { apps: plugins, problems } = await loadPlugins(folder);
    expect(plugins.map(({ manifest }) => manifest.name)).toEqual(["counter"]);
    const problemOf = (name: string) => problems.find((problem) => problem.folder.endsWith(name))?.message;
    expect(problems).toHaveLength(7);
    expect(problemOf("short-version")).toContain("a version as x.y.z if any");
    expect(problemOf("old-api")).toContain(`plugin.json is for plugin API 99; this Mirador speaks plugin API 1 to ${APP_PLUGIN_API}, so the plugin needs a newer Mirador`);
    expect(problemOf("taskless")).toContain("the host module's tasks render need a title and a run function");
    expect(problemOf("no-exports")).toContain("serialize, apply, describe");
    expect(problemOf("unbuilt")).toContain("dist/view.js doesn't exist");
    expect(problemOf("escapes")).toContain("outside the plugin's folder");
  });

  test("loads a plugin for plugin API 1, as one written before tasks", async () => {
    const folder = pluginFolder({});
    cpSync(join(FIXTURE_APPS, "counter"), join(folder, "counter"), { recursive: true });
    const manifest = join(folder, "counter", "plugin.json");
    const { guide: _, ...withoutGuide } = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(manifest, JSON.stringify({ ...withoutGuide, api: 1 }));
    const { apps: plugins, problems } = await loadPlugins(folder);
    expect(problems).toEqual([]);
    expect(plugins.map(({ manifest }) => manifest.api)).toEqual([1]);
  });

  test("finds nothing in a folder that doesn't exist", async () => {
    expect(await loadPlugins(join(tmpdir(), "no-such-plugins-folder"))).toEqual({ apps: [], canvases: [], problems: [] });
  });

});

describe("AppDocuments", () => {
  test("opens an app on a new file, which it creates", async () => {
    const { apps, fileText, openAppLists, states } = await setUp();
    const opened = await apps.open("c1", "counter", "counter.json");
    expect(opened).toEqual({
      conversationId: "c1",
      documentId: expect.stringMatching(/^[0-9a-f]{16}$/),
      workspaceId: "w1",
      app: "counter",
      title: "Counter",
      file: "counter.json",
      shownAt: expect.any(Number),
    });
    expect(JSON.parse(fileText())).toEqual({ count: 0 });
    expect(openAppLists.at(-1)).toHaveLength(1);
    expect(states.at(-1)).toEqual({ documentId: opened.documentId, workspaceId: "w1", app: "counter", file: "counter.json", filesChange: 1, gitChange: 0, document: { count: 0 }, lastChange: null, history: [], problem: null, task: null, recentFiles: [{ file: "counter.json", openedAt: expect.any(Number) }] });
    apps.stop();
  });

  test("opens on a file the app edits, starting its document beside it for that file, and again on the document itself", async () => {
    const { apps, workspacePath, store } = await setUp();
    mkdirSync(join(workspacePath, "trip"));
    writeFileSync(join(workspacePath, "trip", "day1.tally"), "");
    const opened = await apps.open("c1", "counter", "trip/day1.tally");
    expect(opened).toMatchObject({ conversationId: "c1", app: "counter", file: "trip/day1.json" });
    expect(JSON.parse(readFileSync(join(workspacePath, "trip", "day1.json"), "utf8"))).toEqual({ count: 0, startedFor: "day1.tally" });
    await apps.apply("c1", undefined, { op: "add", by: 2 }, { kind: "you" });
    expect(await apps.open("c1", "counter", "trip/day1.tally")).toMatchObject({ documentId: opened.documentId, file: "trip/day1.json" });
    expect(stateOf(apps).document).toEqual({ count: 2, startedFor: "day1.tally" });
    apps.stop();
    const again = await setUp(store, workspacePath);
    await again.apps.reopenAll();
    expect(stateOf(again.apps).document).toEqual({ count: 2, startedFor: "day1.tally" });
    again.apps.stop();
  });

  test("applies operations sent at once one after another, and the file holds them", async () => {
    const { apps, fileText } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const agent = { kind: "agent" as const, conversationId: "c1", turnSeq: 4 };
    const changes = await Promise.all([apps.apply("c1", undefined, { op: "add", by: 1 }, agent), apps.apply("c1", "counter", { op: "add", by: 2 }, { kind: "you" })]);
    expect(changes.map(({ seq, summary }) => [seq, summary])).toEqual([
      [1, "Added 1; the count is 1."],
      [2, "Added 2; the count is 3."],
    ]);
    expect(changes[0]!.author).toEqual(agent);
    expect(JSON.parse(fileText())).toEqual({ count: 3 });
    apps.stop();
  });

  test("tells the plugin who made each operation: the agent, the user in the view, or whoever ran the task that applied it", async () => {
    const { apps } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const signed = async (author: AppAuthor) => (await apps.apply("c1", undefined, { op: "sign" }, author)).summary;
    expect(await signed({ kind: "agent", conversationId: "c1", turnSeq: 4 })).toBe("Signed by agent.");
    expect(await signed({ kind: "you" })).toBe("Signed by you.");
    expect(await apps.startTask("c1", undefined, "sign", { kind: "agent", conversationId: "c1", turnSeq: 5 }).ended).toBe("Signed by agent.");
    expect(await apps.startTask("c1", undefined, "sign", { kind: "you" }).ended).toBe("Signed by you.");
    expect(stateOf(apps).document).toEqual({ count: 0, signedBy: "you" });
    apps.stop();
  });

  test("leaves the document and the file as they were when the plugin refuses or throws", async () => {
    const { apps, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 5 }, { kind: "you" });
    const before = fileText();
    const statesBefore = states.length;
    expect(apps.apply("c1", undefined, { op: "multiply" }, { kind: "you" })).rejects.toThrow('use { op: "add", by: <number> }');
    expect(apps.apply("c1", undefined, { op: "crash" }, { kind: "you" })).rejects.toBeInstanceOf(AppProblem);
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" }).catch(() => {});
    expect(JSON.parse(fileText())).toEqual({ count: 6 });
    expect(before).toBe('{\n  "count": 5\n}\n');
    expect(states.slice(statesBefore).map(({ document }) => document)).toEqual([{ count: 6 }]);
    apps.stop();
  });

  test("doesn't take its own writes for edits made outside, and does take an outside edit", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    await watcherHadItsChance();
    expect(states.at(-1)!.lastChange!.author).toEqual({ kind: "you" });
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": 10 }');
    await eventually(() => expect(states.at(-1)!.lastChange).toMatchObject({ seq: 2, author: { kind: "outside" }, summary: "Edited outside Mirador" }));
    expect(states.at(-1)!.document).toEqual({ count: 10 });
    expect(apps.describe("c1", undefined)).toContain("2. edited outside Mirador: Edited outside Mirador");
    apps.stop();
  });

  test("takes in an edit made outside just before an operation, rather than writing over it before the watcher hears it", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const statesBefore = states.length;
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": 10 }');
    const change = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    expect(change).toMatchObject({ seq: 3, summary: "Added 1; the count is 11." });
    expect(JSON.parse(fileText())).toEqual({ count: 11 });
    await watcherHadItsChance();
    expect(states.slice(statesBefore).map(({ lastChange, document }) => [lastChange!.seq, lastChange!.author.kind, document])).toEqual([
      [2, "outside", { count: 10 }],
      [3, "you", { count: 11 }],
    ]);
    expect(apps.describe("c1", undefined)).toContain("2. edited outside Mirador: Edited outside Mirador");
    apps.stop();
  });

  const GONE = "counter.json was deleted or moved outside Mirador. If it was moved, open it where it is now with app_open; app_open on counter.json writes this document back to it.";

  test("a file deleted outside Mirador leaves the document a problem that refuses operations, and isn't made again", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    rmSync(join(workspacePath, "counter.json"));
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: GONE, fileProblem: "gone", document: { count: 1 }, lastChange: { seq: 1 } }));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow(GONE);
    expect(apps.describe("c1", undefined)).toContain(GONE);
    await watcherHadItsChance();
    expect(existsSync(join(workspacePath, "counter.json"))).toBe(false);
    apps.stop();
  });

  test("a file moved away outside Mirador is not followed, nor made again where it was", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    renameSync(join(workspacePath, "counter.json"), join(workspacePath, "moved.json"));
    await eventually(() => expect(states.at(-1)!.problem).toBe(GONE));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow(GONE);
    await watcherHadItsChance();
    expect(readdirSync(workspacePath)).toEqual(["moved.json"]);
    expect(JSON.parse(readFileSync(join(workspacePath, "moved.json"), "utf8"))).toEqual({ count: 1 });
    apps.stop();
  });

  test("a deleted file put back as it was clears the problem, and operations go on", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const before = fileText();
    rmSync(join(workspacePath, "counter.json"));
    await eventually(() => expect(states.at(-1)!.problem).toBe(GONE));
    writeFileSync(join(workspacePath, "counter.json"), before);
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 }, lastChange: { seq: 1 } }));
    expect(states.at(-1)!.fileProblem).toBeUndefined();
    expect(await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).toMatchObject({ seq: 2, summary: "Added 1; the count is 2." });
    expect(JSON.parse(fileText())).toEqual({ count: 2 });
    apps.stop();
  });

  test("a file deleted just before an operation, before the watcher hears it, refuses the operation and isn't made again", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    rmSync(join(workspacePath, "counter.json"));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow(GONE);
    expect(states.at(-1)!.problem).toBe(GONE);
    await watcherHadItsChance();
    expect(existsSync(join(workspacePath, "counter.json"))).toBe(false);
    apps.stop();
  });

  const historyOf = (states: AppDocumentState[]) => states.map(({ lastChange, document }) => [lastChange!.seq, lastChange!.author.kind, document]);

  test("keeps an edit saved outside while an operation is being written, and applies the operation on top of it", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const statesBefore = states.length;
    let writes = 0;
    apps.afterTemporaryWrite = (path) => {
      if (writes++ === 0) writeFileSync(path, '{ "count": 10, "startedFor": "an editor" }');
    };
    expect(await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).toMatchObject({ seq: 3, summary: "Added 1; the count is 11." });
    expect(writes).toBe(2);
    expect(JSON.parse(fileText())).toEqual({ count: 11, startedFor: "an editor" });
    await watcherHadItsChance();
    expect(historyOf(states.slice(statesBefore))).toEqual([
      [2, "outside", { count: 10, startedFor: "an editor" }],
      [3, "you", { count: 11, startedFor: "an editor" }],
    ]);
    expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    apps.stop();
  });

  test("refuses an operation that no longer applies to an edit saved outside while it was being written, and keeps that edit", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const statesBefore = states.length;
    apps.afterTemporaryWrite = (path) => writeFileSync(path, '{ "count": 10 }');
    await expect(apps.apply("c1", undefined, { op: "add", by: 1, expect: 1 }, { kind: "you" })).rejects.toThrow("The count is 10, not 1; read it again.");
    expect(fileText()).toBe('{ "count": 10 }');
    await watcherHadItsChance();
    expect(historyOf(states.slice(statesBefore))).toEqual([[2, "outside", { count: 10 }]]);
    expect(stateOf(apps)).toMatchObject({ problem: null, document: { count: 10 } });
    expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    apps.stop();
  });

  test("a file deleted outside while an operation is being written isn't made again, and leaves the document a problem", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    apps.afterTemporaryWrite = (path) => rmSync(path);
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow(GONE);
    expect(states.at(-1)).toMatchObject({ problem: GONE, fileProblem: "gone", document: { count: 1 }, lastChange: { seq: 1 } });
    await watcherHadItsChance();
    expect(readdirSync(workspacePath)).toEqual([]);
    apps.stop();
  });

  test("refuses an operation, writing nothing, when the file is saved outside each of three times it is about to be written", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const statesBefore = states.length;
    let writes = 0;
    apps.afterTemporaryWrite = (path) => writeFileSync(path, JSON.stringify({ count: 10 + ++writes }));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow(
      "counter.json kept changing outside Mirador while the operation was being written; try it again.",
    );
    expect(writes).toBe(3);
    expect(fileText()).toBe('{"count":13}');
    await watcherHadItsChance();
    expect(historyOf(states.slice(statesBefore))).toEqual([
      [2, "outside", { count: 11 }],
      [3, "outside", { count: 12 }],
      [4, "outside", { count: 13 }],
    ]);
    expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    apps.stop();
  });

  test("re-checks the file before each renameWhenFree retry, and applies on top of an edit saved before the retry", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const statesBefore = states.length;
    let renames = 0;
    apps.renameFile = (from, to) => {
      if (renames++ === 0) {
        writeFileSync(to, '{ "count": 10 }');
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      renameSync(from, to);
    };
    expect(await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).toMatchObject({ seq: 3, summary: "Added 1; the count is 11." });
    expect(renames).toBe(2);
    expect(JSON.parse(fileText())).toEqual({ count: 11 });
    await watcherHadItsChance();
    expect(historyOf(states.slice(statesBefore))).toEqual([
      [2, "outside", { count: 10 }],
      [3, "you", { count: 11 }],
    ]);
    expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    apps.stop();
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses cleanly without stalling when the file becomes unreadable while being written", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    apps.afterTemporaryWrite = (path) => chmodSync(path, 0o000);
    const startedAt = Date.now();
    try {
      const refusal = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" }).catch((error: Error) => error);
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(refusal).toBeInstanceOf(AppProblem);
      expect((refusal as Error).message).toBe("counter.json can't be read (EACCES).");
      expect(states.at(-1)).toMatchObject({ problem: "counter.json can't be read (EACCES).", fileProblem: "unreadable" });
      expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    } finally {
      chmodSync(join(workspacePath, "counter.json"), 0o644);
      apps.stop();
    }
  });

  test("refuses cleanly when the file becomes a directory or its folder becomes a file while being written", async () => {
    {
      const { apps, workspacePath, states } = await setUp();
      await apps.open("c1", "counter", "counter.json");
      await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
      apps.afterTemporaryWrite = (path) => {
        rmSync(path);
        mkdirSync(path);
      };
      const refusal = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" }).catch((error: Error) => error);
      expect(refusal).toBeInstanceOf(AppProblem);
      expect((refusal as Error).message).not.toContain(workspacePath);
      expect(states.at(-1)?.fileProblem).toBe("unreadable");
      expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
      apps.stop();
    }
    {
      const { apps, workspacePath, states } = await setUp();
      mkdirSync(join(workspacePath, "sub"));
      await apps.open("c1", "counter", "sub/counter.json");
      await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
      apps.afterTemporaryWrite = () => {
        rmSync(join(workspacePath, "sub"), { recursive: true });
        writeFileSync(join(workspacePath, "sub"), "not a folder");
      };
      const refusal = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" }).catch((error: Error) => error);
      expect(refusal).toBeInstanceOf(AppProblem);
      expect((refusal as Error).message).not.toContain(workspacePath);
      expect(states.at(-1)?.fileProblem).toMatch(/^(gone|unreadable)$/);
      expect(readFileSync(join(workspacePath, "sub"), "utf8")).toBe("not a folder");
      apps.stop();
    }
  });

  test("doesn't make a deleted folder again when it goes between checking the file and writing it", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "sub"));
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const { apps: plugins } = await loadPlugins(FIXTURE_APPS);
    const originalSerialize = plugins[0]!.host.serialize;
    let deleted = false;
    const serializeSpy = spyOn(plugins[0]!.host, "serialize").mockImplementation((document) => {
      if (!deleted) {
        deleted = true;
        rmSync(join(workspacePath, "sub"), { recursive: true });
      }
      return originalSerialize(document);
    });
    try {
      await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("sub/counter.json was deleted or moved outside Mirador");
      expect(deleted).toBe(true);
      expect(states.at(-1)?.fileProblem).toBe("gone");
      expect(existsSync(join(workspacePath, "sub"))).toBe(false);
    } finally {
      serializeSpy.mockRestore();
      apps.stop();
    }
  });

  test("opening a file again after it was deleted outside Mirador writes the document back to it", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 2 }, { kind: "you" });
    rmSync(join(workspacePath, "counter.json"));
    await eventually(() => expect(states.at(-1)!.problem).toBe(GONE));
    await apps.open("c1", "counter", "counter.json");
    expect(JSON.parse(fileText())).toEqual({ count: 2 });
    expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 2 } });
    expect(await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).toMatchObject({ summary: "Added 1; the count is 3." });
    apps.stop();
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("tells the view when the watcher can't read the file, rather than only the log", async () => {
    const { apps, workspacePath, fileText, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const readable = fileText();
    const putInPlace = (mode: number) => {
      writeFileSync(join(workspacePath, "next.tmp"), readable);
      chmodSync(join(workspacePath, "next.tmp"), mode);
      renameSync(join(workspacePath, "next.tmp"), join(workspacePath, "counter.json"));
    };
    putInPlace(0o000);
    try {
      await eventually(() => expect(states.at(-1)).toMatchObject({ problem: "counter.json can't be read (EACCES).", fileProblem: "unreadable" }));
    } finally {
      putInPlace(0o644);
    }
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 } }));
    apps.stop();
  });

  test("refuses an operation right after the file's folder was deleted outside Mirador, and doesn't make the folder again", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "sub"));
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    rmSync(join(workspacePath, "sub"), { recursive: true });
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("sub/counter.json was deleted or moved outside Mirador");
    expect(states.at(-1)!.fileProblem).toBe("gone");
    expect(existsSync(join(workspacePath, "sub"))).toBe(false);
    apps.stop();
  });

  test("hears the file come back with its folder, after the folder was deleted outside Mirador", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "sub"));
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const before = readFileSync(join(workspacePath, "sub", "counter.json"), "utf8");
    rmSync(join(workspacePath, "sub"), { recursive: true });
    await eventually(() => expect(states.at(-1)!.fileProblem).toBe("gone"));
    await watcherHadItsChance();
    mkdirSync(join(workspacePath, "sub"));
    writeFileSync(join(workspacePath, "sub", "counter.json"), before);
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 } }));
    writeFileSync(join(workspacePath, "sub", "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test("opening a file again whose folder was deleted makes the folder and the file, and goes on hearing edits made outside", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "sub"));
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 2 }, { kind: "you" });
    rmSync(join(workspacePath, "sub"), { recursive: true });
    await apps.open("c1", "counter", "sub/counter.json");
    expect(JSON.parse(readFileSync(join(workspacePath, "sub", "counter.json"), "utf8"))).toEqual({ count: 2 });
    writeFileSync(join(workspacePath, "sub", "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test("hears a folder two levels up go and come back, deleted or moved", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    await apps.open("c1", "counter", "docs/plans/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    if (process.platform !== "win32") {
      renameSync(join(workspacePath, "docs"), join(workspacePath, "docs2"));
      await eventually(() => expect(states.at(-1)!.fileProblem).toBe("gone"));
      renameSync(join(workspacePath, "docs2"), join(workspacePath, "docs"));
      await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 } }));
    }
    const before = readFileSync(join(workspacePath, "docs", "plans", "counter.json"), "utf8");
    rmSync(join(workspacePath, "docs"), { recursive: true });
    await eventually(() => expect(states.at(-1)!.fileProblem).toBe("gone"));
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    writeFileSync(join(workspacePath, "docs", "plans", "counter.json"), before);
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 } }));
    writeFileSync(join(workspacePath, "docs", "plans", "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test.skipIf(process.platform === "win32")("hears the file come back after an operation found a folder above it moved away, and the folder moved back", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    await apps.open("c1", "counter", "docs/plans/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    await watcherHadItsChance();
    renameSync(join(workspacePath, "docs"), join(workspacePath, "docs2"));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("was deleted or moved outside Mirador");
    renameSync(join(workspacePath, "docs2"), join(workspacePath, "docs"));
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 1 } }));
    writeFileSync(join(workspacePath, "docs", "plans", "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("hears edits again once a folder it couldn't watch can be looked in again", async () => {
    const { apps, workspacePath, states } = await setUp();
    const sub = join(workspacePath, "sub");
    mkdirSync(sub);
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const before = readFileSync(join(sub, "counter.json"), "utf8");
    rmSync(sub, { recursive: true });
    mkdirSync(sub);
    writeFileSync(join(sub, "counter.json"), before);
    chmodSync(sub, 0o000);
    try {
      await watcherHadItsChance();
    } finally {
      chmodSync(sub, 0o755);
    }
    await watcherHadItsChance();
    writeFileSync(join(sub, "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test.skipIf(process.platform === "win32")("watches nothing above a workspace reached through a link", async () => {
    const real = mkdtempSync(join(tmpdir(), "app-workspace-real-"));
    const linked = `${real}-link`;
    symlinkSync(real, linked);
    try {
      const { apps } = await setUp(new Store(":memory:"), linked);
      await apps.open("c1", "counter", "counter.json");
      const internals = apps as unknown as { documents: Map<string, { watchers: unknown[] }> };
      expect([...internals.documents.values()][0]!.watchers).toHaveLength(1);
      apps.stop();
    } finally {
      rmSync(linked);
    }
  });

  test("goes on hearing edits made outside after a folder named like its file was deleted and made again at once", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "counter.json"));
    await apps.open("c1", "counter", "counter.json/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const file = join(workspacePath, "counter.json", "counter.json");
    const before = readFileSync(file, "utf8");
    rmSync(join(workspacePath, "counter.json"), { recursive: true });
    mkdirSync(join(workspacePath, "counter.json"));
    writeFileSync(file, before);
    await watcherHadItsChance();
    writeFileSync(file, '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test("goes on hearing edits made outside after the folder was deleted and made again faster than the watcher settles", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "sub"));
    await apps.open("c1", "counter", "sub/counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    const before = readFileSync(join(workspacePath, "sub", "counter.json"), "utf8");
    rmSync(join(workspacePath, "sub"), { recursive: true });
    mkdirSync(join(workspacePath, "sub"));
    writeFileSync(join(workspacePath, "sub", "counter.json"), before);
    await watcherHadItsChance();
    writeFileSync(join(workspacePath, "sub", "counter.json"), '{ "count": 9 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 9 }, lastChange: { author: { kind: "outside" } } }));
    apps.stop();
  });

  test("refuses an operation, and leaves the file as it is, when an edit made outside just before it doesn't parse", async () => {
    const { apps, workspacePath, fileText } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": ');
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("counter.json can't be read");
    await watcherHadItsChance();
    expect(fileText()).toBe('{ "count": ');
    apps.stop();
  });

  test.skipIf(process.platform === "win32")("reads nothing through a link out of the workspace put in place of the file just before an operation", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "secret.json"), JSON.stringify({ count: 41 }));
    rmSync(join(workspacePath, "counter.json"));
    symlinkSync(join(outside, "secret.json"), join(workspacePath, "counter.json"));
    await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("counter.json is outside the workspace");
    await watcherHadItsChance();
    expect(states.some(({ document }) => JSON.stringify(document).includes("41"))).toBe(false);
    expect(readFileSync(join(outside, "secret.json"), "utf8")).toBe(JSON.stringify({ count: 41 }));
    apps.stop();
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses an operation on a file it can't read, naming the file from the workspace and not the computer's path", async () => {
    const { apps, workspacePath } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": 3 }');
    chmodSync(join(workspacePath, "counter.json"), 0o000);
    try {
      const refusal = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" }).catch((error: Error) => error);
      expect(refusal).toBeInstanceOf(AppProblem);
      expect((refusal as Error).message).toBe("counter.json can't be read (EACCES).");
    } finally {
      chmodSync(join(workspacePath, "counter.json"), 0o644);
      apps.stop();
    }
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses to open a file it can't read, naming the file from the workspace and not the computer's path", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "locked.json"), '{ "count": 3 }');
    chmodSync(join(workspacePath, "locked.json"), 0o000);
    try {
      const refusal = await apps.open("c1", "counter", "locked.json").catch((error: Error) => error);
      expect(refusal).toBeInstanceOf(AppProblem);
      expect((refusal as Error).message).toBe("locked.json can't be read (EACCES).");
    } finally {
      chmodSync(join(workspacePath, "locked.json"), 0o644);
      apps.stop();
    }
  });

  test("leaves no temporary file behind when writing it fails", async () => {
    const { apps, workspacePath, fileText } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const before = fileText();
    const failingWrite = spyOn(Bun, "write").mockImplementationOnce((async () => {
      throw new Error("disk full");
    }) as typeof Bun.write);
    try {
      await expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("disk full");
    } finally {
      failingWrite.mockRestore();
    }
    expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
    expect(fileText()).toBe(before);
    apps.stop();
  });

  test.skipIf(process.platform === "win32")("writes a file again with the mode it had, so a script stays executable and a private file private", async () => {
    const { apps, workspacePath } = await setUp();
    const modeAfterAnEdit = async (file: string, mode: number) => {
      writeFileSync(join(workspacePath, file), '{ "count": 1 }');
      chmodSync(join(workspacePath, file), mode);
      await apps.open("c1", "counter", file);
      await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
      return statSync(join(workspacePath, file)).mode & 0o777;
    };
    expect(await modeAfterAnEdit("script.json", 0o755)).toBe(0o755);
    expect(await modeAfterAnEdit("private.json", 0o600)).toBe(0o600);
    expect(await modeAfterAnEdit("shared.json", 0o664)).toBe(0o664);
    expect(await modeAfterAnEdit("read-only.json", 0o444)).toBe(0o444);
    apps.stop();
  });

  test.skipIf(process.platform === "win32")("makes a new file with the mode a program's new file gets, not one only its owner can read", async () => {
    const { apps, workspacePath } = await setUp();
    await apps.open("c1", "counter", "new.json");
    expect(statSync(join(workspacePath, "new.json")).mode & 0o777).toBe(0o666 & ~process.umask());
    apps.stop();
  });

  test("keeps the last good document while the file doesn't parse, and refuses operations until it does", async () => {
    const { apps, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 2 }, { kind: "you" });
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": ');
    await eventually(() => expect(states.at(-1)!.problem).toBeTruthy());
    expect(states.at(-1)!.document).toEqual({ count: 2 });
    expect(apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("counter.json can't be read");
    writeFileSync(join(workspacePath, "counter.json"), '{ "count": 7 }');
    await eventually(() => expect(states.at(-1)).toMatchObject({ problem: null, document: { count: 7 } }));
    apps.stop();
  });

  test("opens the same apps again when the host starts again, each in the conversation that had it open", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.apply("c1", undefined, { op: "add", by: 4 }, { kind: "you" });
    first.apps.stop();
    const second = await setUp(first.store, first.workspacePath);
    await second.apps.reopenAll();
    expect(second.apps.openApps()).toEqual([{ conversationId: "c1", documentId: expect.stringMatching(/^[0-9a-f]{16}$/), workspaceId: "w1", app: "counter", title: "Counter", file: "counter.json" }]);
    expect(stateOf(second.apps).document).toEqual({ count: 4 });
    second.apps.stop();
  });

  test("remembers the documents an app opened in the workspace, the one opened last first, through a restart, and leaves out one whose file is gone", async () => {
    const first = await setUp();
    const filesOf = (apps: AppDocuments, conversationId = "c1") => stateOf(apps, conversationId).recentFiles!.map(({ file }) => file);
    await first.apps.open("c1", "counter", "one.json");
    await first.apps.open("c2", "counter", "two.json");
    expect(filesOf(first.apps)).toEqual(["two.json", "one.json"]);
    expect(first.states).toContainEqual(expect.objectContaining({ file: "one.json", recentFiles: [expect.objectContaining({ file: "two.json" }), expect.objectContaining({ file: "one.json" })] }));
    await first.apps.openFromView("c1", "counter", "two.json");
    await first.apps.open("c1", "counter", "three.json");
    await first.apps.open("c1", "counter", "one.json");
    expect(filesOf(first.apps)).toEqual(["one.json", "three.json", "two.json"]);
    expect(stateOf(first.apps).recentFiles![0]!.openedAt).toBeGreaterThan(0);
    first.apps.stop();

    const second = await setUp(first.store, first.workspacePath);
    await second.apps.reopenAll();
    expect(filesOf(second.apps)).toEqual(["one.json", "three.json", "two.json"]);
    await second.apps.describe("c2", undefined);
    expect(filesOf(second.apps)).toEqual(["one.json", "three.json", "two.json"]);
    rmSync(join(first.workspacePath, "three.json"));
    expect(filesOf(second.apps)).toEqual(["one.json", "two.json"]);
    second.apps.stop();
  });

  test("remembers only the documents opened last, and those of a worktree apart from its workspace's", async () => {
    const { apps, store, worktreeFolder } = await setUpWithWorktree();
    for (const number of Array.from({ length: APP_RECENT_FILES + 2 }, (_, index) => index)) await apps.open("c2", "counter", `c${number}.json`);
    const remembered = stateOf(apps, "c2").recentFiles!.map(({ file }) => file);
    expect(remembered).toHaveLength(APP_RECENT_FILES);
    expect(remembered[0]).toBe(`c${APP_RECENT_FILES + 1}.json`);
    expect(remembered).not.toContain("c1.json");
    await apps.open("c1", "counter", "in-worktree.json");
    expect(existsSync(join(worktreeFolder, "in-worktree.json"))).toBe(true);
    expect(stateOf(apps, "c1").recentFiles!.map(({ file }) => file)).toEqual(["in-worktree.json"]);
    store.forgetFolder("wt1");
    expect(store.recentAppFiles("wt1", "counter")).toEqual([]);
    expect(store.recentAppFiles("w1", "counter")).toHaveLength(APP_RECENT_FILES);
    apps.stop();
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an app whose folder can't be looked in when the host starts again is kept for later", async () => {
    const first = await setUp();
    mkdirSync(join(first.workspacePath, "sub"));
    await first.apps.open("c1", "counter", "sub/counter.json");
    first.apps.stop();
    chmodSync(join(first.workspacePath, "sub"), 0o000);
    try {
      const second = await setUp(first.store, first.workspacePath);
      await second.apps.reopenAll();
      expect(second.apps.openApps()).toEqual([]);
      expect(first.store.listOpenApps()).toHaveLength(1);
      second.apps.stop();
    } finally {
      chmodSync(join(first.workspacePath, "sub"), 0o755);
    }
  });

  test("a quiet open of a file deleted since another conversation opened it again doesn't make it again", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    first.apps.stop();
    const second = await setUp(first.store, first.workspacePath);
    await second.apps.open("c1", "counter", "counter.json", { kind: "quiet" });
    rmSync(join(first.workspacePath, "counter.json"));
    await second.apps.open("c2", "counter", "counter.json", { kind: "quiet" });
    expect(existsSync(join(first.workspacePath, "counter.json"))).toBe(false);
    expect(second.states.at(-1)!.fileProblem).toBe("gone");
    second.apps.stop();
  });

  test("refuses to open a file whose folder is a file, without naming the computer's path", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "sub"), "not a folder");
    const refused = await apps.open("c1", "counter", "sub/counter.json").then(
      () => null,
      (error: Error) => error,
    );
    expect(refused).toBeInstanceOf(AppProblem);
    expect(refused!.message).not.toContain(workspacePath);
    expect(readFileSync(join(workspacePath, "sub"), "utf8")).toBe("not a folder");
    apps.stop();
  });

  test("keeps its watchers through saves in a folder two levels down", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    await apps.open("c1", "counter", "docs/plans/counter.json");
    const internals = apps as unknown as { documents: Map<string, { watchers: { folder: string; watcher: unknown }[] }> };
    const watchersAtFirst = [...internals.documents.values()][0]!.watchers.map(({ watcher }) => watcher);
    for (const by of [1, 2, 3]) await apps.apply("c1", undefined, { op: "add", by }, { kind: "you" });
    writeFileSync(join(workspacePath, "docs", "plans", "counter.json"), '{ "count": 9 }');
    await watcherHadItsChance();
    expect([...internals.documents.values()][0]!.watchers.map(({ watcher }) => watcher)).toEqual(watchersAtFirst);
    apps.stop();
  });

  test("reuses the workspace watcher when a subfolder goes and returns", async () => {
    const { apps, workspacePath, states } = await setUp();
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    await apps.open("c1", "counter", "docs/plans/counter.json");
    const internals = apps as unknown as { documents: Map<string, { watchers: { folder: string; watcher: unknown }[] }> };
    const rootFolder = realpathSync.native(workspacePath);
    const rootWatcher = () => [...internals.documents.values()][0]!.watchers.find(({ folder }) => folder === rootFolder)?.watcher;
    const atFirst = rootWatcher();
    expect(atFirst).toBeDefined();
    const before = readFileSync(join(workspacePath, "docs", "plans", "counter.json"), "utf8");
    rmSync(join(workspacePath, "docs"), { recursive: true });
    await eventually(() => expect(states.at(-1)!.fileProblem).toBe("gone"));
    expect(rootWatcher()).toBe(atFirst);
    mkdirSync(join(workspacePath, "docs", "plans"), { recursive: true });
    writeFileSync(join(workspacePath, "docs", "plans", "counter.json"), before);
    await eventually(() => expect(states.at(-1)!.problem).toBeNull());
    expect(rootWatcher()).toBe(atFirst);
    apps.stop();
  });

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("doesn't warn of a folder it can't watch at every operation", async () => {
    const { apps, workspacePath } = await setUp();
    const sub = join(workspacePath, "sub");
    mkdirSync(sub);
    await apps.open("c1", "counter", "sub/counter.json");
    const before = readFileSync(join(sub, "counter.json"), "utf8");
    rmSync(sub, { recursive: true });
    mkdirSync(sub);
    writeFileSync(join(sub, "counter.json"), before);
    chmodSync(sub, 0o300);
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await watcherHadItsChance();
      const warnedOnce = warningsBesidesSlowQueries(warned).length;
      for (const by of [1, 2, 3]) await apps.apply("c1", undefined, { op: "add", by }, { kind: "you" });
      expect(warningsBesidesSlowQueries(warned)).toHaveLength(warnedOnce);
    } finally {
      warned.mockRestore();
      chmodSync(sub, 0o755);
    }
    apps.stop();
  });

  test("a file deleted while the host was off isn't made again when the host starts again, and its app is forgotten", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.apply("c1", undefined, { op: "add", by: 4 }, { kind: "you" });
    first.apps.stop();
    rmSync(join(first.workspacePath, "counter.json"));
    const second = await setUp(first.store, first.workspacePath);
    await second.apps.reopenAll();
    expect(existsSync(join(first.workspacePath, "counter.json"))).toBe(false);
    expect(second.apps.openApps()).toEqual([]);
    expect(first.store.listOpenApps()).toEqual([]);
    second.apps.stop();
  });

  test("an app open in a conversation that was deleted reopens nowhere, and nothing is warned of it", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.open("c2", "counter", "counter.json");
    first.apps.stop();
    first.store.deleteConversation("c2");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const second = await setUp(first.store, first.workspacePath);
      await second.apps.reopenAll();
      expect(second.apps.openApps().map(({ conversationId }) => conversationId)).toEqual(["c1"]);
      expect(warningsBesidesSlowQueries(warn)).toEqual([]);
      second.apps.stop();
    } finally {
      warn.mockRestore();
    }
  });

  test("keeps an app whose file stopped parsing, or whose plugin didn't load, for a later start to open once that's fixed", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    first.apps.stop();
    writeFileSync(join(first.workspacePath, "counter.json"), "{ not json");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const unparsed = await setUp(first.store, first.workspacePath);
      await unparsed.apps.reopenAll();
      expect(unparsed.apps.openApps()).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Couldn't open counter on counter.json again"));
      unparsed.apps.stop();
      writeFileSync(join(first.workspacePath, "counter.json"), JSON.stringify({ count: 6 }));
      const withoutPlugins = new AppDocuments(first.store, [], recordingPublisher().publisher);
      await withoutPlugins.reopenAll();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("No app is called counter"));
      const fixed = await setUp(first.store, first.workspacePath);
      await fixed.apps.reopenAll();
      expect(fixed.apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 counter.json"]);
      expect(stateOf(fixed.apps).document).toEqual({ count: 6 });
      fixed.apps.stop();
    } finally {
      warn.mockRestore();
    }
  });

  test("forgets, when the host starts again, an app a conversation kept in a folder it no longer works in, and makes no file in its own", async () => {
    const { apps, store, workspacePath } = await setUp();
    const worktreeFolder = mkdtempSync(join(tmpdir(), "app-worktree-"));
    const { position: _, ...conversation } = store.findConversation("c1")!;
    store.deleteConversation("c1");
    store.insertConversation({ ...conversation, id: "c1", worktree: { id: "wt1", root: worktreeFolder, folder: worktreeFolder, branch: "mirador/wt1" } });
    store.saveOpenApp("c1", "w1", "w1", "counter", "counter.json");
    await apps.reopenAll();
    expect(apps.openApps()).toEqual([]);
    expect(store.listOpenApps()).toEqual([]);
    expect(existsSync(join(worktreeFolder, "counter.json"))).toBe(false);
    expect(existsSync(join(workspacePath, "counter.json"))).toBe(false);
    apps.stop();
  });

  test("says what to do when no app or another app is asked for", async () => {
    const { apps, store } = await setUp();
    expect(() => apps.describe("c1", undefined)).toThrow("No app is open in this conversation. Open one with app_open; installed: counter.");
    await expect(apps.open("c1", "sketchbook", "sketch.json")).rejects.toThrow("No app is called sketchbook. Installed: counter.");
    await expect(apps.open("c1", "counter", "../elsewhere.json")).rejects.toThrow("is outside the workspace");
    await apps.open("c1", "counter", "counter.json");
    expect(() => apps.apply("c1", "sketchbook", { op: "add", by: 1 }, { kind: "you" })).toThrow("sketchbook isn't open in this conversation; open here: Counter on counter.json.");
    addConversations(store, "c3");
    expect(() => apps.apply("c3", "sketchbook", { op: "add", by: 1 }, { kind: "you" })).toThrow("No app is open in this conversation called sketchbook.");
    apps.stop();
  });

  test("describes the document in the plugin's words, with the latest changes", async () => {
    const { apps } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    expect(apps.describe("c1", undefined)).toBe(`Counter on counter.json\n\nThe count is 0.\n\nNo changes yet.\n\n${COUNTER_TASKS}`);
    await apps.apply("c1", undefined, { op: "add", by: 3 }, { kind: "agent", conversationId: "c1", turnSeq: null });
    expect(apps.describe("c1", "counter")).toBe(`Counter on counter.json\n\nThe count is 3.\n\nLatest changes:\n1. agent: Added 3; the count is 3.\n\n${COUNTER_TASKS}`);
    apps.stop();
  });

  test("app_state says what the conversation's user has selected in the view, until they select nothing or the app moves to another file", async () => {
    const { apps } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "counter.json");
    const selected = "The user has selected in the app:\n> group living\n> shape s12";
    expect(apps.describe("c1", undefined)).not.toContain("The user has selected");

    apps.selectFromView("c1", "counter", documentOf(apps), "  group living\nshape s12 ");
    expect(apps.describe("c1", undefined)).toBe(`Counter on counter.json\n\nThe count is 0.\n\n${selected}\n\nNo changes yet.\n\n${COUNTER_TASKS}`);
    expect(apps.describe("c2", undefined), "another conversation's view has a selection of its own").not.toContain("The user has selected");
    await apps.open("c1", "counter", "counter.json");
    expect(apps.describe("c1", undefined), "kept when the agent opens the file already open").toContain(selected);

    apps.selectFromView("c1", "counter", "another-document", "shape s13");
    expect(apps.describe("c1", undefined), "a view of a document the conversation left changes nothing").toContain(selected);
    apps.selectFromView("c1", "counter", documentOf(apps), "x".repeat(MAX_APP_SELECTION + 10));
    expect(apps.describe("c1", undefined)).toContain(`> ${"x".repeat(MAX_APP_SELECTION - 1)}…\n`);
    for (const nothing of [null, "  ", 7, { ids: ["s12"] }]) {
      apps.selectFromView("c1", "counter", documentOf(apps), "shape s12");
      apps.selectFromView("c1", "counter", documentOf(apps), nothing);
      expect(apps.describe("c1", undefined)).not.toContain("The user has selected");
    }

    apps.selectFromView("c1", "counter", documentOf(apps), "shape s12");
    await apps.open("c1", "counter", "other.json");
    expect(apps.describe("c1", undefined)).not.toContain("The user has selected");
    apps.stop();
  });

  test("undo takes back the latest entry of the history, an agent's turn at once, and redo brings it back", async () => {
    const { apps, fileText, states } = await setUp();
    const agentIn = (turnSeq: number): AppAuthor => ({ kind: "agent", conversationId: "c1", turnSeq });
    await apps.open("c1", "counter", "counter.json");
    const document = documentOf(apps);
    await apps.apply("c1", undefined, { op: "add", by: 1 }, agentIn(3));
    await apps.apply("c1", undefined, { op: "add", by: 2 }, agentIn(4));
    await apps.apply("c1", undefined, { op: "add", by: 3 }, agentIn(4));
    await apps.applyFromView(document, { op: "add", by: 10 });
    const historyShown = () => stateOf(apps).history.map(({ seq, undone }) => (undone ? `${seq} undone` : `${seq}`));
    expect(appHistoryEntries(stateOf(apps).history).map(({ changes }) => changes.map(({ seq }) => seq))).toEqual([[1], [2, 3], [4]]);

    await apps.undoFromView(document);
    expect(JSON.parse(fileText())).toEqual({ count: 6 });
    expect(historyShown()).toEqual(["1", "2", "3", "4 undone"]);
    expect(states.at(-1)!.lastChange).toMatchObject({ seq: 3 });
    await apps.undoFromView(document);
    expect(JSON.parse(fileText()), "both changes of the agent's turn 4 go, the later one first").toEqual({ count: 1 });
    expect(historyShown()).toEqual(["1", "2 undone", "3 undone", "4 undone"]);
    expect(apps.describe("c1", undefined)).toContain("2. agent: Added 2; the count is 3. (the user undid it)");

    await apps.redoFromView(document);
    expect(JSON.parse(fileText()), "redo brings back the entry taken back last").toEqual({ count: 6 });
    expect(historyShown()).toEqual(["1", "2", "3", "4 undone"]);
    await apps.redoFromView(document);
    expect(JSON.parse(fileText())).toEqual({ count: 16 });
    await expect(apps.redoFromView(document)).rejects.toThrow("There is nothing to redo.");

    await apps.undoFromView(document);
    await apps.undoFromView(document);
    await apps.applyFromView(document, { op: "add", by: 100 });
    expect(historyShown(), "a new change takes the place of what was taken back").toEqual(["1", "5"]);
    await expect(apps.redoFromView(document)).rejects.toThrow("There is nothing to redo.");
    await apps.undoFromView(document);
    await apps.undoFromView(document);
    expect(JSON.parse(fileText())).toEqual({ count: 0 });
    await expect(apps.undoFromView(document)).rejects.toThrow("There is nothing to undo.");
    apps.stop();
  });

  test("an operation of the agent's that fails after the user's undo says so, until the agent reads the document again", async () => {
    const { apps } = await setUp();
    const agent: AppAuthor = { kind: "agent", conversationId: "c1", turnSeq: 1 };
    await apps.open("c1", "counter", "counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, agent);
    await expect(apps.apply("c1", undefined, { op: "move" }, agent)).rejects.toThrow(/^Unknown operation; use \{ op: "add", by: <number> \}\.$/);

    await apps.undoFromView(documentOf(apps));
    await expect(apps.apply("c1", undefined, { op: "move" }, agent)).rejects.toThrow(
      'Unknown operation; use { op: "add", by: <number> }. The user has undone or redone changes since you last read the document: call app_state.',
    );
    apps.describe("c1", undefined);
    await expect(apps.apply("c1", undefined, { op: "move" }, agent)).rejects.toThrow(/^Unknown operation; use \{ op: "add", by: <number> \}\.$/);
    apps.stop();
  });

  test("an edit made outside Mirador can be undone and redone", async () => {
    const { apps, fileText, workspacePath, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await apps.applyFromView(documentOf(apps), { op: "add", by: 2 });
    writeFileSync(join(workspacePath, "counter.json"), JSON.stringify({ count: 50 }));
    await eventually(() => expect(states.at(-1)!.lastChange).toMatchObject({ seq: 2, author: { kind: "outside" } }));

    await apps.undoFromView(documentOf(apps));
    expect(JSON.parse(fileText())).toEqual({ count: 2 });
    await apps.redoFromView(documentOf(apps));
    expect(JSON.parse(fileText())).toEqual({ count: 50 });
    await Bun.sleep(400);
    expect(stateOf(apps).history.map(({ author }) => author.kind), "Mirador's own writes of the undo and the redo are no outside edits").toEqual(["you", "outside"]);
    apps.stop();
  });

  test("undo refuses without overwriting when the file is saved or deleted outside while being written", async () => {
    {
      const { apps, fileText, workspacePath, states } = await setUp();
      await apps.open("c1", "counter", "counter.json");
      await apps.applyFromView(documentOf(apps), { op: "add", by: 2 });
      const statesBefore = states.length;
      apps.afterTemporaryWrite = (path) => writeFileSync(path, '{ "count": 50 }');
      await expect(apps.undoFromView(documentOf(apps))).rejects.toThrow(
        "counter.json changed outside Mirador while it was being written, so nothing was written; try it again.",
      );
      expect(fileText()).toBe('{ "count": 50 }');
      await watcherHadItsChance();
      expect(historyOf(states.slice(statesBefore))).toEqual([[2, "outside", { count: 50 }]]);
      expect(stateOf(apps).history).toMatchObject([{ seq: 1, author: { kind: "you" } }, { seq: 2, author: { kind: "outside" } }]);
      expect(readdirSync(workspacePath)).toEqual(["counter.json"]);
      apps.stop();
    }
    {
      const { apps, workspacePath, states } = await setUp();
      await apps.open("c1", "counter", "counter.json");
      await apps.applyFromView(documentOf(apps), { op: "add", by: 2 });
      apps.afterTemporaryWrite = (path) => rmSync(path);
      await expect(apps.undoFromView(documentOf(apps))).rejects.toThrow(GONE);
      expect(states.at(-1)).toMatchObject({ problem: GONE, fileProblem: "gone", document: { count: 2 }, lastChange: { seq: 1 } });
      await watcherHadItsChance();
      expect(readdirSync(workspacePath)).toEqual([]);
      apps.stop();
    }
  });

  test("the history outlasts a restart, with its undo, and notes an edit made while the document was closed, which can't be undone", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.applyFromView(documentOf(first.apps), { op: "add", by: 2 });
    await first.apps.applyFromView(documentOf(first.apps), { op: "add", by: 3 });
    await first.apps.undoFromView(documentOf(first.apps));
    first.apps.stop();

    const second = await setUp(first.store, first.workspacePath);
    await second.apps.open("c1", "counter", "counter.json");
    expect(stateOf(second.apps).history).toMatchObject([{ seq: 1, summary: "Added 2; the count is 2." }, { seq: 2, summary: "Added 3; the count is 5.", undone: true }]);
    await second.apps.redoFromView(documentOf(second.apps));
    expect(JSON.parse(second.fileText())).toEqual({ count: 5 });
    await second.apps.undoFromView(documentOf(second.apps));
    await second.apps.undoFromView(documentOf(second.apps));
    expect(JSON.parse(second.fileText())).toEqual({ count: 0 });
    await second.apps.redoFromView(documentOf(second.apps));
    second.apps.stop();

    writeFileSync(join(first.workspacePath, "counter.json"), JSON.stringify({ count: 70 }));
    const third = await setUp(first.store, first.workspacePath);
    await third.apps.open("c1", "counter", "counter.json");
    expect(stateOf(third.apps).history, "the change taken back went with the edit").toMatchObject([{ seq: 1 }, { seq: 3, author: { kind: "outside" } }]);
    await expect(third.apps.undoFromView(documentOf(third.apps))).rejects.toThrow("What counter.json held before it was edited outside Mirador isn't known, so that edit can't be undone.");
    expect(JSON.parse(third.fileText())).toEqual({ count: 70 });
    third.apps.stop();

    rmSync(join(first.workspacePath, "counter.json"));
    const fourth = await setUp(first.store, first.workspacePath);
    await fourth.apps.open("c1", "counter", "counter.json");
    expect(stateOf(fourth.apps).history, "a file started anew has no history").toEqual([]);
    fourth.apps.stop();
  });

  test("opens no file through a link that leads out of the workspace, nor makes one there", async () => {
    const { apps, workspacePath } = await setUp();
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "secret.json"), JSON.stringify({ count: 41 }));
    symlinkSync(outside, join(workspacePath, "linked"));
    symlinkSync(join(outside, "secret.json"), join(workspacePath, "alias.json"));
    symlinkSync(join(outside, "not-made-yet"), join(workspacePath, "dangling"));
    symlinkSync(join(outside, "planted.json"), join(workspacePath, "planted.json"));
    await expect(apps.open("c1", "counter", "planted.json")).rejects.toThrow("planted.json can't be made: it is a link to a file that doesn't exist.");
    await expect(apps.open("c1", "counter", "linked/secret.json")).rejects.toThrow("linked/secret.json is outside the workspace");
    await expect(apps.open("c1", "counter", "linked/new.json")).rejects.toThrow("linked/new.json is outside the workspace");
    await expect(apps.open("c1", "counter", "linked/deeper/new.json")).rejects.toThrow("is outside the workspace");
    await expect(apps.open("c1", "counter", "alias.json")).rejects.toThrow("alias.json is outside the workspace");
    await expect(apps.open("c1", "counter", "dangling/new.json")).rejects.toThrow();
    expect(readdirSync(outside)).toEqual(["secret.json"]);
    apps.stop();
  });

  test("work left on a document that closed doesn't reach the document the same file opens as again", async () => {
    const { apps, fileText } = await setUp();
    const first = await apps.open("c1", "counter", "counter.json");
    const internals = apps as unknown as { documents: Map<string, unknown>; applyTo(opened: unknown, operation: unknown, author: AppAuthor): Promise<unknown> };
    const closed = internals.documents.get(first.documentId);
    apps.forgetConversation("c1");
    const again = await apps.open("c1", "counter", "counter.json");
    expect(again.documentId).toBe(first.documentId);
    await apps.apply("c1", undefined, { op: "add", by: 5 }, { kind: "you" });
    await expect(internals.applyTo(closed, { op: "add", by: 1 }, { kind: "you" })).rejects.toThrow("Counter closed on counter.json.");
    expect(JSON.parse(fileText())).toEqual({ count: 5 });
    apps.stop();
  });

  test("refuses a file that is a link to nothing, rather than trying to make it for good", async () => {
    const { apps, workspacePath } = await setUp();
    symlinkSync(join(workspacePath, "gone.json"), join(workspacePath, "counter.json"));
    const opening = apps.open("c1", "counter", "counter.json");
    const settled = await Promise.race([opening.then(() => "opened", () => "refused"), Bun.sleep(2000).then(() => "still trying")]);
    expect(settled).toBe("refused");
    await expect(opening).rejects.toThrow("counter.json can't be made: it is a link to a file that doesn't exist.");
    expect(readdirSync(workspacePath).sort()).toEqual(["counter.json"]);
    apps.stop();
  });

  test("opens a file through a link that stays in the workspace, and makes a new one in folders not made yet", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plans"));
    writeFileSync(join(workspacePath, "plans", "week.json"), JSON.stringify({ count: 7 }));
    symlinkSync(join(workspacePath, "plans"), join(workspacePath, "shortcut"));
    expect(await apps.open("c1", "counter", "shortcut/week.json")).toMatchObject({ file: "shortcut/week.json" });
    expect(await apps.open("c1", "counter", "new/folder/tally.json")).toMatchObject({ file: "new/folder/tally.json" });
    expect(JSON.parse(readFileSync(join(workspacePath, "new", "folder", "tally.json"), "utf8"))).toEqual({ count: 0 });
    apps.stop();
  });

  test("an edit still being written when the app opens another file leaves the pages on the new file", async () => {
    const { apps, workspacePath, states } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 50 }));
    await apps.open("c1", "counter", "counter.json");
    let finishWrite = () => {};
    const writing = new Promise<void>((resolve) => (finishWrite = resolve));
    const realWrite = Bun.write;
    const slowWrite = spyOn(Bun, "write").mockImplementation((async (...args: Parameters<typeof Bun.write>) => {
      await writing;
      return realWrite(...args);
    }) as typeof Bun.write);
    let applying: Promise<unknown>;
    try {
      applying = apps.apply("c1", "counter", { op: "add", by: 1 }, { kind: "you" });
      await eventually(() => expect(slowWrite).toHaveBeenCalled());
    } finally {
      slowWrite.mockRestore();
    }
    await apps.open("c1", "counter", "other.json");
    finishWrite();
    await applying;
    expect(states.at(-1)?.document).toEqual({ count: 50 });
    apps.stop();
  });

  test("of two new files opened at once, the app ends on the one opened last, though the first takes longer to make", async () => {
    const { apps, openAppLists } = await setUp();
    let finishFirstWrite = () => {};
    const firstWriting = new Promise<void>((resolve) => (finishFirstWrite = resolve));
    const realWrite = Bun.write;
    const slowFirstWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await firstWriting;
      return realWrite(...args);
    }) as typeof Bun.write);
    let openingFirst: Promise<unknown>;
    let openingSecond: Promise<unknown>;
    try {
      openingFirst = apps.open("c1", "counter", "first.json");
      await eventually(() => expect(slowFirstWrite).toHaveBeenCalled());
      openingSecond = apps.open("c1", "counter", "second.json");
      await Bun.sleep(50);
    } finally {
      slowFirstWrite.mockRestore();
    }
    finishFirstWrite();
    await Promise.all([openingFirst, openingSecond]);
    expect(apps.openApps().map(({ file }) => file)).toEqual(["second.json"]);
    expect(openAppLists.at(-1)!.map(({ file }) => file)).toEqual(["second.json"]);
    apps.stop();
  });

  test("two new files of a folder that exists are two documents, each on its own file", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plans"));
    const first = await apps.open("c1", "counter", "plans/one.json");
    const second = await apps.open("c2", "counter", "plans/two.json");
    expect(second.documentId).not.toBe(first.documentId);
    await apps.apply("c1", undefined, { op: "add", by: 3 }, { kind: "you" });
    expect(JSON.parse(readFileSync(join(workspacePath, "plans", "one.json"), "utf8"))).toEqual({ count: 3 });
    expect(JSON.parse(readFileSync(join(workspacePath, "plans", "two.json"), "utf8"))).toEqual({ count: 0 });
    apps.stop();
  });

  test("two conversations starting one new file under two spellings of it end on one document where the folder folds case, and on two where it doesn't", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plans"));
    const [one, two] = await Promise.all([apps.open("c1", "counter", "plans/Case.json"), apps.open("c2", "counter", "plans/case.json")]);
    const foldsCase = readdirSync(join(workspacePath, "plans")).length === 1;
    expect(two.documentId === one.documentId).toBe(foldsCase);
    expect(apps.openApps().map(({ conversationId }) => conversationId).sort()).toEqual(["c1", "c2"]);
    apps.stop();
  });

  test("a file opened under another spelling of its name stays one document once it's saved, and hears edits made outside Mirador", async () => {
    const { apps, store, workspacePath } = await setUp();
    addConversations(store, "c3");
    writeFileSync(join(workspacePath, "counter.json"), JSON.stringify({ count: 1 }));
    const foldsCase = existsSync(join(workspacePath, "COUNTER.json"));
    const first = await apps.open("c1", "counter", "Counter.json");
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "you" });
    expect((await apps.open("c2", "counter", "Counter.json")).documentId).toBe(first.documentId);
    expect((await apps.open("c3", "counter", "counter.json")).documentId === first.documentId).toBe(foldsCase);
    writeFileSync(join(workspacePath, foldsCase ? "counter.json" : "Counter.json"), JSON.stringify({ count: 42 }));
    await eventually(() => expect(apps.state(first.documentId)!.document).toEqual({ count: 42 }));
    apps.stop();
  });

  test("a file another program saves under another spelling of its name stays one document, which hears that edit", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "counter.json"), JSON.stringify({ count: 1 }));
    const foldsCase = existsSync(join(workspacePath, "COUNTER.json"));
    const first = await apps.open("c1", "counter", "counter.json");
    writeFileSync(join(workspacePath, ".saving"), JSON.stringify({ count: 42 }));
    renameSync(join(workspacePath, ".saving"), join(workspacePath, "COUNTER.json"));
    expect((await apps.open("c2", "counter", "counter.json")).documentId).toBe(first.documentId);
    if (foldsCase) await eventually(() => expect(apps.state(first.documentId)!.document).toEqual({ count: 42 }));
    apps.stop();
  });

  test("a new file another conversation makes under another spelling while this one makes it is taken up, not written over", async () => {
    const { apps, workspacePath } = await setUp();
    let finishLateWrite = () => {};
    const lateWriting = new Promise<void>((resolve) => (finishLateWrite = resolve));
    const realWrite = Bun.write;
    const slowLateWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await lateWriting;
      return realWrite(...args);
    }) as typeof Bun.write);
    try {
      const openingLate = apps.open("c1", "counter", "Case.json");
      await eventually(() => expect(slowLateWrite).toHaveBeenCalled());
      const early = await apps.open("c2", "counter", "case.json");
      await apps.apply("c2", undefined, { op: "add", by: 5 }, { kind: "you" });
      finishLateWrite();
      const late = await openingLate;
      const foldsCase = readdirSync(workspacePath).length === 1;
      expect(late.documentId === early.documentId).toBe(foldsCase);
      expect(apps.state(early.documentId)!.document).toEqual({ count: 5 });
      expect(JSON.parse(readFileSync(join(workspacePath, "case.json"), "utf8"))).toEqual({ count: 5 });
    } finally {
      slowLateWrite.mockRestore();
    }
    apps.stop();
  });

  test("a file first opened through a link is saved to the file the link leads to, and the link stays a link", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plans"));
    writeFileSync(join(workspacePath, "plans", "week.json"), JSON.stringify({ count: 7 }));
    symlinkSync(join(workspacePath, "plans", "week.json"), join(workspacePath, "today.json"));
    const linked = await apps.open("c1", "counter", "today.json");
    expect((await apps.open("c2", "counter", "plans/week.json")).documentId).toBe(linked.documentId);
    await apps.apply("c2", undefined, { op: "add", by: 1 }, { kind: "you" });
    expect(JSON.parse(readFileSync(join(workspacePath, "plans", "week.json"), "utf8"))).toEqual({ count: 8 });
    expect(lstatSync(join(workspacePath, "today.json")).isSymbolicLink()).toBe(true);
    apps.stop();
  });

  test("a conversation that goes while it opens a new file leaves that file's document to another conversation opening it too", async () => {
    const { apps, store } = await setUp();
    let finishWrite = () => {};
    const writing = new Promise<void>((resolve) => (finishWrite = resolve));
    const realWrite = Bun.write;
    const slowWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await writing;
      return realWrite(...args);
    }) as typeof Bun.write);
    try {
      const openingGone = apps.open("c1", "counter", "shared.json");
      const openingStaying = apps.open("c2", "counter", "shared.json");
      await eventually(() => expect(slowWrite).toHaveBeenCalled());
      apps.forgetConversation("c1");
      store.deleteConversation("c1");
      finishWrite();
      await expect(openingGone).rejects.toThrow("No conversation c1 holds an app open.");
      const staying = await openingStaying;
      expect(apps.state(staying.documentId)).toMatchObject({ document: { count: 0 } });
      expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c2 shared.json"]);
    } finally {
      slowWrite.mockRestore();
    }
    apps.stop();
  });

  test("taking up a document holds nothing for a conversation that's gone or works in another folder", async () => {
    const { apps, store } = await setUpWithWorktree();
    const inWorkspace = await apps.open("c2", "counter", "counter.json");
    await expect(apps.useIn("c1", inWorkspace.documentId)).rejects.toThrow("is open in another folder than the one this conversation works in");
    addConversations(store, "c3");
    store.deleteConversation("c3");
    await expect(apps.useIn("c3", inWorkspace.documentId)).rejects.toThrow("No conversation c3 holds an app open.");
    expect(apps.openApps().map(({ conversationId }) => conversationId)).toEqual(["c2"]);
    expect(store.listOpenApps().map(({ conversationId }) => conversationId)).toEqual(["c2"]);
    apps.stop();
  });

  test("taking up another document is refused while a task runs that only this conversation holds", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 5 }));
    const held = await apps.open("c1", "counter", "counter.json");
    const elsewhere = await apps.open("c2", "counter", "other.json");
    const running = apps.startTask("c1", undefined, "wait", { kind: "you" });
    await expect(apps.useIn("c1", elsewhere.documentId)).rejects.toMatchObject({ status: 409, message: "Wait until stopped is still running; wait for it to end, or stop it, before opening another file." });
    expect(apps.state(held.documentId)).toMatchObject({ task: { state: "running" } });
    await expect(apps.useIn("c1", held.documentId)).resolves.toMatchObject({ documentId: held.documentId });
    apps.stopTask(held.documentId);
    await running.ended.catch(() => {});
    await expect(apps.useIn("c1", elsewhere.documentId)).resolves.toMatchObject({ documentId: elsewhere.documentId });
    apps.stop();
  });

  test("one file of a folder two workspaces both cover is a document of each, answerable to its own conversations", async () => {
    const { apps, store, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "inner"));
    writeFileSync(join(workspacePath, "inner", "counter.json"), JSON.stringify({ count: 4 }));
    store.insertWorkspace({ id: "w2", name: "inner", path: join(workspacePath, "inner"), defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    const { position: _, ...ofInner } = storeWithConversation().findConversation("c1")!;
    store.insertConversation({ ...ofInner, id: "c3", workspaceId: "w2" });
    const outer = await apps.open("c1", "counter", "inner/counter.json");
    const inner = await apps.open("c3", "counter", "counter.json");
    expect(inner.documentId).not.toBe(outer.documentId);
    expect(inner.workspaceId).toBe("w2");
    expect(apps.state(inner.documentId)).toMatchObject({ document: { count: 4 } });
    await apps.apply("c3", undefined, { op: "add", by: 1 }, { kind: "you" });
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 inner/counter.json", "c3 counter.json"]);
    apps.stop();
  });

  test("a view moving to another file is refused only where its own leaving would stop the task", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 5 }));
    const held = await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "counter.json");
    const running = apps.startTask("c1", undefined, "wait", { kind: "you" });
    await expect(apps.openFromView("c1", "counter", "other.json")).resolves.toMatchObject({ conversationId: "c1", file: "other.json" });
    expect(apps.state(held.documentId)).toMatchObject({ task: { name: "wait", state: "running" } });
    apps.stopTask(held.documentId);
    await running.ended.catch(() => {});
    await apps.open("c1", "counter", "counter.json");
    apps.forgetConversation("c2");
    const alone = apps.startTask("c1", undefined, "wait", { kind: "you" });
    await expect(apps.openFromView("c1", "counter", "other.json")).rejects.toThrow("Wait until stopped is still running");
    apps.stopTask(held.documentId);
    await alone.ended.catch(() => {});
    apps.stop();
  });

  test("a view's move waits for the openings under way and is judged on the file it leaves then, not the one held when it asked", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 5 }));
    await apps.open("c1", "counter", "counter.json");
    const elsewhere = await apps.open("c2", "counter", "counter.json");
    const running = apps.startTask("c1", undefined, "wait", { kind: "you" });
    let finishWrite = () => {};
    const writing = new Promise<void>((resolve) => (finishWrite = resolve));
    const realWrite = Bun.write;
    const slowWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await writing;
      return realWrite(...args);
    }) as typeof Bun.write);
    let moving: Promise<unknown>;
    let opening: Promise<unknown>;
    try {
      opening = apps.open("c1", "counter", "plans/late.json");
      await eventually(() => expect(slowWrite).toHaveBeenCalled());
      moving = apps.openFromView("c1", "counter", "other.json");
      await Bun.sleep(25);
      finishWrite();
    } finally {
      slowWrite.mockRestore();
    }
    await Promise.all([opening, moving]);
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 other.json", "c2 counter.json"]);
    expect(apps.state(elsewhere.documentId)).toMatchObject({ task: { name: "wait", state: "running" } });
    apps.stopTask(elsewhere.documentId);
    await running.ended.catch(() => {});
    apps.stop();
  });

  test("a view naming only its folder and app gets the document a conversation of that folder showed last", async () => {
    const { apps, workspacePath } = await setUp();
    const aMomentLater = () => Bun.sleep(5);
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 5 }));
    expect(apps.lastShownIn("w1", "counter")).toBeNull();
    const first = await apps.open("c1", "counter", "counter.json");
    await aMomentLater();
    const second = await apps.open("c2", "counter", "other.json");
    expect(apps.lastShownIn("w1", "counter")).toBe(second.documentId);
    await aMomentLater();
    await apps.open("c1", "counter", "counter.json");
    expect(apps.lastShownIn("w1", "counter")).toBe(first.documentId);
    expect(apps.lastShownIn("wt1", "counter")).toBeNull();
    expect(apps.lastShownIn("w1", "notes")).toBeNull();
    apps.stop();
  });

  test("the user's /<app>:open is refused while a task runs that only this conversation holds, and the agent's app_open isn't", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 5 }));
    const held = await apps.open("c1", "counter", "counter.json");
    const running = apps.startTask("c1", undefined, "wait", { kind: "you" });
    const howItEnded = running.ended.catch((error: Error) => error.message);
    await expect(apps.openAsUserAsked("c1", "counter", "other.json")).rejects.toMatchObject({ status: 409, message: "Wait until stopped is still running; wait for it to end, or stop it, before opening another file." });
    await expect(apps.openAsUserAsked("c1", "counter", "counter.json")).resolves.toMatchObject({ documentId: held.documentId });
    expect(apps.state(held.documentId)).toMatchObject({ task: { state: "running" } });
    await apps.open("c2", "counter", "counter.json");
    await expect(apps.openAsUserAsked("c1", "counter", "other.json")).resolves.toMatchObject({ file: "other.json" });
    expect(apps.state(held.documentId)).toMatchObject({ task: { state: "running" } });
    await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "other.json");
    await expect(apps.open("c1", "counter", "other.json")).resolves.toMatchObject({ file: "other.json" });
    expect(await howItEnded).toBe("Wait until stopped was stopped before it ended.");
    apps.stop();
  });

  test("a view asks over the app and workspace its document belongs to, and no other", async () => {
    const { apps } = await setUp();
    const opened = await apps.open("c1", "counter", "counter.json");
    expect(() => apps.shownOver(opened.documentId, opened.workspaceId, "counter")).not.toThrow();
    expect(() => apps.shownOver(opened.documentId, "w2", "counter")).toThrow("No counter document of this workspace is open as");
    expect(() => apps.shownOver(opened.documentId, opened.workspaceId, "notes")).toThrow("No notes document of this workspace is open as");
    apps.stop();
  });

  test("each conversation of a workspace keeps its own document when they open different files", async () => {
    const { apps, workspacePath } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 9 }));
    await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "other.json");
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 counter.json", "c2 other.json"]);
    await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "agent", conversationId: "c1", turnSeq: 1 });
    expect(JSON.parse(readFileSync(join(workspacePath, "counter.json"), "utf8"))).toEqual({ count: 1 });
    expect(JSON.parse(readFileSync(join(workspacePath, "other.json"), "utf8"))).toEqual({ count: 9 });
    expect(stateOf(apps, "c2").document).toEqual({ count: 9 });
    expect(apps.describe("c2", undefined)).toStartWith("Counter on other.json\n\nThe count is 9.");
    apps.stop();
  });

  test("two conversations opening one file share its document, its changes and its one task at a time", async () => {
    const { apps, fileText } = await setUp();
    const first = await apps.open("c1", "counter", "counter.json");
    const second = await apps.open("c2", "counter", "counter.json");
    expect(second.documentId).toBe(first.documentId);
    await apps.apply("c1", undefined, { op: "add", by: 2 }, { kind: "agent", conversationId: "c1", turnSeq: 1 });
    expect(apps.state(second.documentId)!.document).toEqual({ count: 2 });
    expect(apps.state(second.documentId)!.lastChange).toMatchObject({ author: { conversationId: "c1" }, summary: "Added 2; the count is 2." });
    const waiting = apps.startTask("c2", undefined, "wait", { kind: "agent", conversationId: "c2", turnSeq: 1 }).ended.catch(() => {});
    expect(() => apps.startTask("c1", undefined, "count-up", { kind: "you" })).toThrow("Wait until stopped is still running");
    apps.stopTask(first.documentId);
    await waiting;
    expect(JSON.parse(fileText())).toEqual({ count: 2 });
    apps.stop();
  });

  test("one file under two names is one document, and its changes reach the conversations holding it", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plans"));
    writeFileSync(join(workspacePath, "plans", "week.json"), JSON.stringify({ count: 7 }));
    symlinkSync(join(workspacePath, "plans", "week.json"), join(workspacePath, "today.json"));
    const named = await apps.open("c1", "counter", "plans/week.json");
    const linked = await apps.open("c2", "counter", "today.json");
    expect(linked).toMatchObject({ conversationId: "c2", documentId: named.documentId, file: "plans/week.json" });
    expect(apps.openApps()).toHaveLength(2);
    await apps.apply("c2", undefined, { op: "add", by: 1 }, { kind: "you" });
    expect(apps.state(named.documentId)!.document).toEqual({ count: 8 });
    expect(JSON.parse(readFileSync(join(workspacePath, "plans", "week.json"), "utf8"))).toEqual({ count: 8 });
    apps.stop();
  });

  test("opening another file leaves the document to whoever else holds it, and closes it when nobody does", async () => {
    const { apps, openAppLists } = await setUp();
    const kept = await apps.open("c1", "counter", "counter.json");
    const { pathname } = new URL(apps.mediaGrant(kept.documentId, "counter.json").path, "http://assets");
    await apps.open("c2", "counter", "counter.json");
    const { ended } = apps.startTask("c2", undefined, "wait", { kind: "you" });
    await apps.open("c1", "counter", "other.json");
    expect(stateOf(apps, "c2").document).toEqual({ count: 0 });
    expect(apps.mediaFile(pathname)).not.toBeNull();
    apps.forgetConversation("c2");
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 other.json"]);
    expect(openAppLists.at(-1)!.map(({ conversationId }) => conversationId)).toEqual(["c1"]);
    await expect(ended).rejects.toThrow("Wait until stopped was stopped before it ended.");
    expect(apps.state(kept.documentId)).toBeNull();
    expect(apps.mediaFile(pathname)).toBeNull();
    apps.stop();
  });

  test("a conversation that never opened the app takes up the workspace's one document, and is told it did", async () => {
    const { apps, openAppLists } = await setUp();
    const first = await apps.open("c1", "counter", "counter.json");
    expect(apps.describe("c2", undefined)).toStartWith(
      "Counter on counter.json was open in another conversation of this workspace, which this conversation took up.\n\nCounter on counter.json\n\nThe count is 0.",
    );
    expect(takenUpWords("Counter on counter.json")).toBe("Counter on counter.json was open in another conversation of this workspace, which this conversation took up.\n\n");
    expect(openOf(apps, "c2")).toMatchObject({ documentId: first.documentId, file: "counter.json" });
    expect(openOf(apps, "c2").shownAt).toBeUndefined();
    expect(openAppLists.at(-1)!.map(({ conversationId }) => conversationId)).toEqual(["c1", "c2"]);
    const change = await apps.apply("c1", undefined, { op: "add", by: 1 }, { kind: "agent", conversationId: "c1", turnSeq: 1 });
    expect(change.takenUp).toBeNull();
    expect(apps.state(first.documentId)!.document).toEqual({ count: 1 });
    expect(apps.describe("c2", undefined)).toStartWith("Counter on counter.json\n\nThe count is 1.");
    apps.stop();
  });

  test("documents open in several conversations of a workspace are named, not guessed", async () => {
    const { apps, workspacePath, store } = await setUp();
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 9 }));
    await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "other.json");
    addConversations(store, "c3");
    expect(() => apps.apply("c3", undefined, { op: "add", by: 1 }, { kind: "you" })).toThrow(
      "Counter on counter.json, Counter on other.json are open in other conversations of this workspace; open the one you want with app_open.",
    );
    expect(() => apps.describe("c3", "counter")).toThrow("Counter on counter.json, Counter on other.json are open in other conversations");
    expect(apps.openApps()).toHaveLength(2);
    apps.stop();
  });
});

describe("AppDocuments in a worktree", () => {
  test("opens the worktree's copy of the file, apart from the workspace's document of the same app", async () => {
    const { apps, workspacePath, worktreeFolder } = await setUpWithWorktree();
    writeFileSync(join(workspacePath, "counter.json"), JSON.stringify({ count: 1 }));
    writeFileSync(join(worktreeFolder, "counter.json"), JSON.stringify({ count: 2 }));
    await apps.open("c2", "counter", "counter.json");
    await apps.open("c1", "counter", "counter.json");
    expect(apps.openApps().map(({ workspaceId, file }) => `${workspaceId} ${file}`)).toEqual(["w1 counter.json", "wt1 counter.json"]);
    await apps.apply("c1", "counter", { op: "add", by: 3 }, { kind: "agent", conversationId: "c1", turnSeq: 1 });
    expect(JSON.parse(readFileSync(join(worktreeFolder, "counter.json"), "utf8"))).toEqual({ count: 5 });
    expect(JSON.parse(readFileSync(join(workspacePath, "counter.json"), "utf8"))).toEqual({ count: 1 });
    expect(stateOf(apps, "c2").document).toEqual({ count: 1 });
    expect(stateOf(apps, "c1").document).toEqual({ count: 5 });
    apps.stop();
  });

  test("makes a new file in the worktree, not in the workspace", async () => {
    const { apps, workspacePath, worktreeFolder } = await setUpWithWorktree();
    await apps.open("c1", "counter", "plans/tally.json");
    expect(JSON.parse(readFileSync(join(worktreeFolder, "plans", "tally.json"), "utf8"))).toEqual({ count: 0 });
    expect(existsSync(join(workspacePath, "plans", "tally.json"))).toBe(false);
    apps.stop();
  });

  test("opens the worktree's document again when the host starts again", async () => {
    const first = await setUpWithWorktree();
    writeFileSync(join(first.worktreeFolder, "counter.json"), JSON.stringify({ count: 2 }));
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.apply("c1", undefined, { op: "add", by: 4 }, { kind: "you" });
    first.apps.stop();
    const second = await setUp(first.store, first.workspacePath);
    await second.apps.reopenAll();
    expect(second.apps.openApps()).toEqual([{ conversationId: "c1", documentId: expect.stringMatching(/^[0-9a-f]{16}$/), workspaceId: "wt1", app: "counter", title: "Counter", file: "counter.json" }]);
    expect(stateOf(second.apps).document).toEqual({ count: 6 });
    second.apps.stop();
  });

  test("forgets the apps open in a worktree whose folder is gone, and their stored state", async () => {
    const { apps, store, openAppLists, worktreeFolder } = await setUpWithWorktree();
    writeFileSync(join(worktreeFolder, "counter.json"), JSON.stringify({ count: 2 }));
    await apps.open("c2", "counter", "counter.json");
    await apps.open("c1", "counter", "counter.json");
    store.saveAppStorageItem("wt1", "counter", "zoom", "2");
    const { ended } = apps.startTask("c1", undefined, "wait", { kind: "you" });
    const { pathname } = new URL(apps.mediaGrant(documentOf(apps, "c1"), "counter.json").path, "http://assets");

    apps.forgetFolder("wt1");

    expect(apps.openApps().map(({ workspaceId }) => workspaceId)).toEqual(["w1"]);
    expect(openAppLists.at(-1)!.map(({ workspaceId }) => workspaceId)).toEqual(["w1"]);
    await expect(ended).rejects.toThrow("Wait until stopped was stopped before it ended.");
    expect(apps.mediaFile(pathname)).toBeNull();

    store.forgetFolder("wt1");
    expect(store.listOpenApps().map(({ workspaceId }) => workspaceId)).toEqual(["w1"]);
    expect(store.appStorage("wt1", "counter")).toEqual({});
    apps.stop();
  });

  test("reopens the workspace's apps with no warning once a removed worktree's state is forgotten", async () => {
    const first = await setUpWithWorktree();
    writeFileSync(join(first.worktreeFolder, "counter.json"), JSON.stringify({ count: 2 }));
    await first.apps.open("c2", "counter", "counter.json");
    await first.apps.open("c1", "counter", "counter.json");
    first.store.saveAppStorageItem("wt1", "counter", "zoom", "2");
    first.apps.forgetFolder("wt1");
    first.store.forgetFolder("wt1");
    first.store.deleteConversation("c1");
    first.apps.stop();

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const second = await setUp(first.store, first.workspacePath);
      await second.apps.reopenAll();
      expect(second.apps.openApps().map(({ workspaceId }) => workspaceId)).toEqual(["w1"]);
      expect(warningsBesidesSlowQueries(warn)).toEqual([]);
      second.apps.stop();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("AppDocuments.fileForView", () => {
  async function openIn(documentFolder: string, maxFileBytes?: number) {
    const set = await setUp(new Store(":memory:"), mkdtempSync(join(tmpdir(), "app-workspace-")), maxFileBytes);
    mkdirSync(join(set.workspacePath, documentFolder), { recursive: true });
    await set.apps.open("c1", "counter", join(documentFolder, "counter.json"));
    const folder = join(set.workspacePath, documentFolder);
    const document = documentOf(set.apps);
    const refusal = (path: unknown) => {
      try {
        set.apps.fileForView(document, path);
      } catch (error) {
        return error as AppFileRefused;
      }
      throw new Error(`${String(path)} was not refused.`);
    };
    return { ...set, folder, document, refusal };
  }

  test("gives the file next to the document, and one in a subfolder", async () => {
    const { apps, folder, document } = await openIn("plan");
    mkdirSync(join(folder, "textures"));
    writeFileSync(join(folder, "note.txt"), "note");
    writeFileSync(join(folder, "textures", "1.jpg"), "jpg");
    expect(readFileSync(apps.fileForView(document, "note.txt"), "utf8")).toBe("note");
    expect(readFileSync(apps.fileForView(document, "textures/1.jpg"), "utf8")).toBe("jpg");
    expect(readFileSync(apps.fileForView(document, "./textures/../note.txt"), "utf8")).toBe("note");
    apps.stop();
  });

  test("gives a file up in the workspace, but refuses one outside it, an absolute path, and one that is empty or not a string", async () => {
    const { apps, workspacePath, document, refusal } = await openIn("plan");
    writeFileSync(join(workspacePath, "main.tex"), "main");
    writeFileSync(join(workspacePath, "..", "outside.txt"), "secret");
    expect(readFileSync(apps.fileForView(document, "../main.tex"), "utf8")).toBe("main");
    expect(refusal("../../outside.txt")).toMatchObject({ status: 403, message: "../../outside.txt is outside the workspace." });
    expect(refusal("textures/../../../outside.txt").status).toBe(403);
    expect(refusal(join(workspacePath, "main.tex"))).toMatchObject({ status: 400, message: "Give the file's path relative to the document's folder." });
    expect(refusal("").status).toBe(400);
    expect(refusal(undefined).status).toBe(400);
    expect(refusal(7).status).toBe(400);
    apps.stop();
  });

  test("each document names the files under its own folder", async () => {
    const { apps, workspacePath, folder } = await openIn("plan");
    writeFileSync(join(workspacePath, "note.txt"), "at the root");
    writeFileSync(join(folder, "note.txt"), "in the plan");
    await apps.open("c2", "counter", "counter.json");
    expect(readFileSync(apps.fileForView(documentOf(apps, "c2"), "note.txt"), "utf8")).toBe("at the root");
    expect(readFileSync(apps.fileForView(documentOf(apps, "c1"), "note.txt"), "utf8")).toBe("in the plan");
    apps.stop();
  });

  test("refuses a link that leads out of the workspace, to a file or a folder, but follows one that stays in", async () => {
    const { apps, folder, workspacePath, document, refusal } = await openIn("plan");
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "secret.txt"), "secret");
    mkdirSync(join(workspacePath, "elsewhere"));
    writeFileSync(join(workspacePath, "elsewhere", "kept.txt"), "kept");
    symlinkSync(join(outside, "secret.txt"), join(folder, "leak.txt"));
    symlinkSync(outside, join(workspacePath, "leaky"));
    symlinkSync(join(workspacePath, "elsewhere"), join(folder, "near"));
    expect(refusal("leak.txt")).toMatchObject({ status: 403, message: "leak.txt is outside the workspace." });
    expect(refusal("../leaky/secret.txt").status).toBe(403);
    expect(readFileSync(apps.fileForView(document, "near/kept.txt"), "utf8")).toBe("kept");
    apps.stop();
  });

  test("refuses a file in the repository's .git folder", async () => {
    const { refusal, workspacePath, apps } = await openIn("plan");
    mkdirSync(join(workspacePath, ".git"));
    writeFileSync(join(workspacePath, ".git", "config"), "[remote]");
    expect(refusal("../.git/config")).toMatchObject({ status: 403, message: "../.git/config is in the repository's .git folder." });
    apps.stop();
  });

  test("refuses a directory, a missing file, and a document that closed", async () => {
    const { apps, folder, refusal } = await openIn("plan");
    mkdirSync(join(folder, "textures"));
    expect(refusal("textures")).toMatchObject({ status: 400, message: "textures isn't a file." });
    expect(refusal("missing.txt")).toMatchObject({ status: 404, message: "missing.txt doesn't exist." });
    const document = documentOf(apps);
    apps.stop();
    expect(() => apps.fileForView(document, "note.txt")).toThrow(AppFileRefused);
    expect(() => apps.fileForView("no-such-document", "x")).toThrow("No app has that document open anymore: no-such-document.");
  });

  test("refuses a file over the size it is allowed", async () => {
    const { apps, folder, document, refusal } = await openIn("plan", 10);
    writeFileSync(join(folder, "fits.txt"), "0123456789");
    writeFileSync(join(folder, "big.bin"), "0123456789!");
    expect(apps.fileForView(document, "fits.txt")).toEndWith("fits.txt");
    expect(refusal("big.bin").status).toBe(413);
    apps.stop();
  });
});

describe("AppDocuments tasks", () => {
  const agent = { kind: "agent", conversationId: "c1", turnSeq: 4 } as const;

  async function opened() {
    const set = await setUp();
    await set.apps.open("c1", "counter", "counter.json");
    const taskStates = () => set.states.map(({ task }) => task).filter((task) => task !== null);
    const document = documentOf(set.apps);
    return { ...set, document, taskStates };
  }

  test("runs a task that applies operations as whoever ran it, and the views see it start and end with its summary", async () => {
    const { apps, fileText, states, taskStates } = await opened();
    expect(await apps.startTask("c1", undefined, "count-up", { kind: "you" }).ended).toBe("Counted up from 0 to 3.");
    expect(JSON.parse(fileText())).toEqual({ count: 3 });
    expect(states.at(-1)!.lastChange).toMatchObject({ author: { kind: "you" }, summary: "Added 1; the count is 3." });
    expect(taskStates()[0]).toMatchObject({ name: "count-up", title: "Count up three times", state: "running", author: { kind: "you" }, done: null, endedAt: null });
    expect(taskStates().at(-1)).toMatchObject({ name: "count-up", state: "done", done: 1, text: "step 3 of 3", summary: "Counted up from 0 to 3.", problem: null, endedAt: expect.any(Number) });
    apps.stop();
  });

  test("app_state lists the tasks and says how the latest one went, and who ran it", async () => {
    const { apps } = await opened();
    await apps.startTask("c1", "counter", "count-up", agent).ended;
    expect(apps.describe("c1", undefined)).toEndWith(`${COUNTER_TASKS}\n\nThe latest task, count-up, run by the agent: done: Counted up from 0 to 3.`);
    expect(apps.describe("c1", undefined)).toContain("3. agent: Added 1; the count is 3.");
    apps.stop();
  });

  test("a task writes a new file next to the document, the way a render writes its output beside its source", async () => {
    const { apps, workspacePath } = await opened();
    await apps.apply("c1", undefined, { op: "add", by: 5 }, { kind: "you" });
    expect(await apps.startTask("c1", undefined, "write-count", agent).ended).toBe("Wrote 5 to counted.txt.");
    expect(readFileSync(join(workspacePath, "counted.txt"), "utf8")).toBe("5\n");
    apps.stop();
  });

  test("refuses a task the app doesn't have, naming those it has, and a second task while one runs", async () => {
    const { apps, document } = await opened();
    expect(() => apps.startTask("c1", undefined, "render", agent)).toThrow("Counter has no task called render; its tasks: count-up, sign, write-count, wait, fail.");
    expect(() => apps.startTask("c1", undefined, "toString", agent)).toThrow("Counter has no task called toString");
    const waiting = apps.startTask("c1", undefined, "wait", agent).ended.catch(() => {});
    expect(() => apps.startTask("c1", undefined, "count-up", { kind: "you" })).toThrow("Wait until stopped is still running; wait for it to end, or stop it in the app.");
    apps.stopTask(document);
    await waiting;
    apps.stop();
  });

  test("a view asking for the task already running joins it, but is refused another one", async () => {
    const { apps, document, taskStates } = await opened();
    const waiting = apps.runFromView(document, "wait");
    const started = taskStates().length;
    expect(() => apps.runFromView(document, "wait")).not.toThrow();
    expect(taskStates()).toHaveLength(started);
    expect(() => apps.runFromView(document, "count-up")).toThrow("Wait until stopped is still running");
    apps.stopTask(document);
    await waiting;
    apps.stop();
  });

  test("a task the user stops ends as stopped, and whoever ran it hears so", async () => {
    const { apps, document, taskStates } = await opened();
    const { ended } = apps.startTask("c1", undefined, "wait", agent);
    apps.stopTask(document);
    await expect(ended).rejects.toThrow("Wait until stopped was stopped before it ended.");
    expect(taskStates().at(-1)).toMatchObject({ name: "wait", state: "stopped", problem: null, text: "waiting" });
    expect(apps.describe("c1", undefined)).toEndWith("The latest task, wait, run by the agent: stopped");
    expect(await apps.startTask("c1", undefined, "count-up", agent).ended).toBe("Counted up from 0 to 3.");
    apps.stop();
  });

  test("a task another conversation runs brings its own tab forward, but one the user runs brings none", async () => {
    const { apps, openAppLists } = await opened();
    const shownBefore = openOf(apps, "c1").shownAt;
    await apps.startTask("c1", undefined, "count-up", { kind: "you" }).ended;
    expect(openAppLists).toHaveLength(1);
    expect(await apps.startTask("c2", undefined, "count-up", { kind: "agent", conversationId: "c2", turnSeq: 1 }).ended).toBe("Counted up from 3 to 6.");
    expect(openAppLists.at(-1)!.map(({ conversationId }) => conversationId)).toEqual(["c1", "c2"]);
    expect(openOf(apps, "c2").shownAt).toBeNumber();
    expect(openOf(apps, "c1").shownAt).toBe(shownBefore);
    apps.stop();
  });

  test("a task that throws ends as failed, with the plugin's reason", async () => {
    const { apps, taskStates } = await opened();
    await expect(apps.startTask("c1", undefined, "fail", { kind: "you" }).ended).rejects.toThrow("the counter can't do that");
    expect(taskStates().at(-1)).toMatchObject({ name: "fail", state: "failed", problem: "the counter can't do that" });
    expect(apps.describe("c1", undefined)).toEndWith("The latest task, fail, run by the user: failed: the counter can't do that");
    apps.stop();
  });

  test("closing the app stops its task", async () => {
    const { apps } = await opened();
    const { ended } = apps.startTask("c1", undefined, "wait", agent);
    apps.forgetWorkspace("w1");
    await expect(ended).rejects.toThrow("Wait until stopped was stopped before it ended.");
  });

  test("progress a task reports after it ended, as a render's last output line, leaves it ended", async () => {
    const plugins = pluginFolder({
      "late/plugin.json": JSON.stringify({ name: "late", title: "Late", version: "1.0.0", api: 2, app: { host: "host.ts", view: "view.js" } }),
      "late/view.js": "",
      "late/host.ts": `export default {
        parse: () => ({}), serialize: () => "{}", apply() { throw new Error("no"); }, describe: () => "", create: () => ({}),
        tasks: { render: { title: "Render", async run({ progress }) {
          progress(0.5, "halfway");
          await new Promise((resolve) => setTimeout(resolve, 300));
          setTimeout(() => progress(1, "after the end"), 20);
          return "Rendered.";
        } } },
      };`,
    });
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "p", path: mkdtempSync(join(tmpdir(), "app-workspace-")), defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    addConversations(store, "c1");
    const recorded = recordingPublisher();
    const apps = new AppDocuments(store, (await loadPlugins(plugins)).apps, recorded.publisher);
    await apps.open("c1", "late", "late.json");
    expect(await apps.startTask("c1", undefined, "render", { kind: "you" }).ended).toBe("Rendered.");
    await Bun.sleep(400);
    const states = recorded.states.map(({ task }) => task?.state);
    expect(states).toContain("running");
    expect(states.slice(states.indexOf("done"))).toEqual(["done"]);
    expect(apps.describe("c1", undefined)).toEndWith("The latest task, render, run by the user: done: Rendered.");
    apps.stop();
  });

  test("a task's files stay in the document's folder: it may name one that doesn't exist yet, but not one outside", async () => {
    const plugins = pluginFolder({
      "paths/plugin.json": JSON.stringify({ name: "paths", title: "Paths", version: "1.0.0", api: 2, app: { host: "host.ts", view: "view.js" } }),
      "paths/view.js": "",
      "paths/host.ts": `export default {
        parse: () => ({}), serialize: () => "{}", apply() { throw new Error("no"); }, describe: () => "", create: () => ({}),
        tasks: { try: { title: "Try paths", async run({ file }) {
          const tried = ["new.txt", "sub/new.txt", "../outside.txt", "missing/new.txt", "/etc/passwd"].map((path) => {
            try { return file(path); } catch (error) { return error.message; }
          });
          return JSON.stringify(tried);
        } } },
      };`,
    });
    const workspacePath = mkdtempSync(join(tmpdir(), "app-workspace-"));
    mkdirSync(join(workspacePath, "plan", "sub"), { recursive: true });
    const store = new Store(":memory:");
    store.insertWorkspace({ id: "w1", name: "p", path: workspacePath, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
    addConversations(store, "c1");
    const apps = new AppDocuments(store, (await loadPlugins(plugins)).apps, recordingPublisher().publisher);
    await apps.open("c1", "paths", "plan/paths.json");
    const folder = realpathSync.native(join(workspacePath, "plan"));
    expect(JSON.parse(await apps.startTask("c1", undefined, "try", { kind: "you" }).ended)).toEqual([
      join(folder, "new.txt"),
      join(folder, "sub", "new.txt"),
      "../outside.txt is outside the document's folder.",
      "The folder of missing/new.txt doesn't exist.",
      "Give the file's path relative to the document's folder.",
    ]);
    apps.stop();
  });
});

describe("AppDocuments.refuseUnshown, for a room's people", () => {
  const PEOPLE_BUT_GUESTS = ["member", "collaborator", "approver"] as const;

  /** A repository with the document, a note, a clip and a photo it doesn't ignore, and what it ignores: .env, build/ and *.log but a kept.log it tracks. */
  async function openInRepository() {
    const set = await setUp();
    const { workspacePath } = set;
    const inWorkspace = (...args: string[]) => Bun.spawnSync(["git", "-C", workspacePath, ...args]);
    Bun.spawnSync(["git", "init", "-q", workspacePath]);
    writeFileSync(join(workspacePath, ".gitignore"), ".env\nbuild/\n*.log\ncounter.json\n");
    writeFileSync(join(workspacePath, ".env"), "API_KEY=secret");
    writeFileSync(join(workspacePath, "note.txt"), "note");
    writeFileSync(join(workspacePath, "clip.webm"), "clip");
    writeFileSync(join(workspacePath, "photo.png"), "png");
    writeFileSync(join(workspacePath, "kept.log"), "kept");
    mkdirSync(join(workspacePath, "build"));
    writeFileSync(join(workspacePath, "build", "out.png"), "png");
    symlinkSync(".env", join(workspacePath, "public.txt"));
    inWorkspace("add", "note.txt", "public.txt");
    inWorkspace("add", "-f", "kept.log");
    Bun.spawnSync(["git", "init", "-q", join(workspacePath, "vendor")]);
    writeFileSync(join(workspacePath, "vendor", "x.txt"), "vendored");
    await set.apps.open("c1", "counter", "counter.json");
    return { ...set, document: documentOf(set.apps) };
  }

  test("lets a member, collaborator or approver read and stream the files git tracks or doesn't ignore, and its history", async () => {
    const { apps, document } = await openInRepository();
    for (const role of PEOPLE_BUT_GUESTS) {
      for (const asked of [{ read: "note.txt" }, { read: "kept.log" }, { read: ".gitignore" }, { stream: "clip.webm" }, { read: "counter.json" }, "files", "history"] as const) {
        expect({ role, asked, refused: await apps.refuseUnshown(document, role, asked).catch((error: AppFileRefused) => error.status) }).toEqual({ role, asked, refused: undefined });
      }
    }
    apps.stop();
  });

  test("keeps what git ignores from them, through a link too, and a nested repository's files", async () => {
    const { apps, document } = await openInRepository();
    for (const role of PEOPLE_BUT_GUESTS) {
      for (const asked of [{ read: ".env" }, { stream: "build/out.png" }, { read: "public.txt" }, { read: "vendor/x.txt" }, { read: "vendor/.git/config" }]) {
        expect({ role, asked, refused: await apps.refuseUnshown(document, role, asked).catch((error: AppFileRefused) => error.status) }).toEqual({ role, asked, refused: 403 });
      }
    }
    await expect(apps.refuseUnshown(document, "member", { read: ".env" })).rejects.toThrow(".env isn't one of the files the room sees: what git ignores stays the owner's.");
    apps.stop();
  });

  test("shows a guest the document, even one git ignores, and the media it streams, but no other file, the list of files nor history", async () => {
    const { apps, document } = await openInRepository();
    const refusedToGuest = (asked: AppViewAsk) => apps.refuseUnshown(document, "guest", asked).catch((error: AppFileRefused) => error.status);
    for (const asked of [{ read: "counter.json" }, { stream: "counter.json" }, { stream: "clip.webm" }, { stream: "photo.png" }] as const) {
      expect({ asked, refused: await refusedToGuest(asked) }).toEqual({ asked, refused: undefined });
    }
    for (const asked of [{ read: "note.txt" }, { read: "clip.webm" }, { stream: "note.txt" }, { stream: "build/out.png" }, "files", "history"] as const) {
      expect({ asked, refused: await refusedToGuest(asked) }).toEqual({ asked, refused: 403 });
    }
    apps.stop();
  });

  test("outside a repository, lets people but guests read every file except tool-state folders and dotenv files", async () => {
    const { apps, workspacePath } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    writeFileSync(join(workspacePath, "note.txt"), "note");
    writeFileSync(join(workspacePath, ".env"), "SECRET=1");
    writeFileSync(join(workspacePath, ".env.local"), "SECRET=2");
    writeFileSync(join(workspacePath, ".envrc"), "export SECRET=3");
    mkdirSync(join(workspacePath, "api"));
    writeFileSync(join(workspacePath, "api", ".env.production"), "SECRET=4");
    symlinkSync(".env", join(workspacePath, "env-link.txt"));
    mkdirSync(join(workspacePath, "node_modules"));
    writeFileSync(join(workspacePath, "node_modules", "x.js"), "x");
    const document = documentOf(apps);
    await expect(apps.refuseUnshown(document, "member", { read: "note.txt" })).resolves.toBeUndefined();
    for (const role of PEOPLE_BUT_GUESTS) {
      for (const secret of [".env", ".env.local", ".envrc", "api/.env.production", "env-link.txt"]) {
        await expect(apps.refuseUnshown(document, role, { read: secret })).rejects.toMatchObject({ status: 403 });
      }
    }
    await expect(apps.refuseUnshown(document, "member", { read: "node_modules/x.js" })).rejects.toMatchObject({ status: 403 });
    await expect(apps.refuseUnshown(document, "guest", { read: "note.txt" })).rejects.toMatchObject({ status: 403 });
    const forPerson = await apps.workspaceFiles(document, true);
    expect(forPerson.files).toContain("note.txt");
    expect(forPerson.files).not.toContain(".env");
    expect(forPerson.files).not.toContain(".env.local");
    expect(forPerson.files).not.toContain(".envrc");
    expect(forPerson.files).not.toContain("api/.env.production");
    apps.stop();
  });

  test("under the room's ask-everything preset, refuses workspace reads, streams, file lists and history for all non-owner roles while keeping the open document itself", async () => {
    const { apps, document } = await openInRepository();
    for (const role of ["guest", ...PEOPLE_BUT_GUESTS] as const) {
      await expect(apps.refuseUnshown(document, role, { read: "counter.json" }, "ask-everything")).resolves.toBeUndefined();
      await expect(apps.refuseUnshown(document, role, { stream: "counter.json" }, "ask-everything")).resolves.toBeUndefined();
      for (const asked of [{ read: "note.txt" }, { stream: "clip.webm" }, { stream: "photo.png" }, "files", "history"] as const) {
        expect({ role, asked, refused: await apps.refuseUnshown(document, role, asked, "ask-everything").catch((error: AppFileRefused) => error.status) }).toEqual({ role, asked, refused: 403 });
      }
    }
    apps.stop();
  });
});

describe("AppDocuments.mediaGrant", () => {
  test("gives an address on the canvas assets for a file next to the document, however large, that keeps its place and changes its version with the file", async () => {
    const { apps, workspacePath } = await setUp(new Store(":memory:"), mkdtempSync(join(tmpdir(), "app-workspace-")), 10);
    await apps.open("c1", "counter", "counter.json");
    const document = documentOf(apps);
    const clip = join(workspacePath, "my clip.webm");
    writeFileSync(clip, "a video larger than the files a view may read");
    utimesSync(clip, 1000, 1000);
    const { path } = apps.mediaGrant(document, "my clip.webm");
    expect(path).toMatch(new RegExp(`^${APP_MEDIA_PATH}[A-Za-z0-9_-]{32}/my%20clip\\.webm\\?v=1000000$`));
    expect(apps.mediaFile(new URL(path, "http://assets").pathname)).toBe(realpathSync.native(clip));
    utimesSync(clip, 2000, 2000);
    const again = apps.mediaGrant(document, "my clip.webm").path;
    expect(again.split("?")[0]).toBe(path.split("?")[0]);
    expect(again).toEndWith("?v=2000000");
    expect(apps.mediaFile(`${APP_MEDIA_PATH}not-a-token/my%20clip.webm`)).toBeNull();
    apps.stop();
  });

  test("streams a file up in the workspace, refuses one outside it, and ends every address when the document closes", async () => {
    const { apps, workspacePath } = await setUp();
    mkdirSync(join(workspacePath, "plan"));
    await apps.open("c1", "counter", "plan/counter.json");
    const document = documentOf(apps);
    writeFileSync(join(workspacePath, "..", "outside.webm"), "secret");
    writeFileSync(join(workspacePath, "clip.webm"), "clip");
    expect(() => apps.mediaGrant(document, "../../outside.webm")).toThrow("../../outside.webm is outside the workspace.");
    const { pathname } = new URL(apps.mediaGrant(document, "../clip.webm").path, "http://assets");
    apps.forgetWorkspace("w1");
    expect(apps.mediaFile(pathname)).toBeNull();
  });
});

describe("AppDocuments for a view's files", () => {
  test("lists the workspace's files git would, named from the workspace, and every file outside git", async () => {
    const { apps, workspacePath } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const document = documentOf(apps);
    mkdirSync(join(workspacePath, "chapters"));
    writeFileSync(join(workspacePath, "chapters", "one.tex"), "one");
    writeFileSync(join(workspacePath, ".gitignore"), "build/\n");
    mkdirSync(join(workspacePath, "build"));
    writeFileSync(join(workspacePath, "build", "out.pdf"), "pdf");
    const listed = async () => (await apps.workspaceFiles(document)).files.toSorted();
    expect(await listed()).toEqual([".gitignore", "build/out.pdf", "chapters/one.tex", "counter.json"]);
    Bun.spawnSync(["git", "init", "-q", workspacePath]);
    expect(await listed()).toEqual([".gitignore", "chapters/one.tex", "counter.json"]);
    await expect(apps.workspaceFiles("no-such-document")).rejects.toThrow("No app has that document open anymore");
    apps.stop();
  });

  test("moves this conversation's document to another file of its workspace, leaving the others alone and bringing no tab forward", async () => {
    const { apps, workspacePath, states, openAppLists } = await setUp();
    const first = await apps.open("c1", "counter", "counter.json");
    await apps.open("c2", "counter", "counter.json");
    mkdirSync(join(workspacePath, "plans"));
    writeFileSync(join(workspacePath, "plans", "week.json"), JSON.stringify({ count: 7 }));
    const moved = await apps.openFromView("c1", "counter", "plans/week.json");
    expect(moved).toMatchObject({ conversationId: "c1", file: "plans/week.json", openedInView: true });
    expect(moved.shownAt).toBeUndefined();
    expect(moved.documentId).not.toBe(first.documentId);
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 plans/week.json", "c2 counter.json"]);
    expect(states.at(-1)).toMatchObject({ documentId: moved.documentId, file: "plans/week.json", document: { count: 7 } });
    expect(openAppLists.at(-1)!.find(({ conversationId }) => conversationId === "c2")!.file).toBe("counter.json");
    expect(await apps.apply("c1", "counter", { op: "add", by: 1 }, { kind: "you" })).toMatchObject({ file: "plans/week.json", summary: "Added 1; the count is 8." });
    expect(apps.state(first.documentId)!.document).toEqual({ count: 0 });
    apps.stop();
  });

  test("opens nothing for a view of an app that isn't open, nor a file outside the workspace, a missing one, or one in .git", async () => {
    const { apps, workspacePath } = await setUp();
    await expect(apps.openFromView("c1", "counter", "counter.json")).rejects.toThrow("No app is open in this conversation called counter.");
    await apps.open("c1", "counter", "counter.json");
    await expect(apps.openFromView("c1", "counter", "../elsewhere.json")).rejects.toThrow("../elsewhere.json is outside the workspace");
    await expect(apps.openFromView("c1", "counter", join(workspacePath, "counter.json"))).rejects.toThrow("Give the file's path relative to the workspace.");
    await expect(apps.openFromView("c1", "counter", 7)).rejects.toThrow("Give the file's path relative to the workspace.");
    await expect(apps.openFromView("c1", "counter", "plans/new.json")).rejects.toMatchObject({ status: 404, message: "plans/new.json doesn't exist." });
    expect(existsSync(join(workspacePath, "plans"))).toBe(false);
    mkdirSync(join(workspacePath, "drafts"));
    await expect(apps.openFromView("c1", "counter", "drafts")).rejects.toMatchObject({ status: 404 });
    mkdirSync(join(workspacePath, ".git"));
    writeFileSync(join(workspacePath, ".git", "x.json"), "{}");
    await expect(apps.openFromView("c1", "counter", "plans/../.git/x.json")).rejects.toMatchObject({ status: 403 });
    apps.stop();
  });

  test("refuses to open another file while a task runs, which would stop it", async () => {
    const { apps, workspacePath } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const document = documentOf(apps);
    writeFileSync(join(workspacePath, "other.json"), JSON.stringify({ count: 3 }));
    const { ended } = apps.startTask("c1", "counter", "wait", { kind: "you" });
    await expect(apps.openFromView("c1", "counter", "other.json")).rejects.toMatchObject({ status: 409, message: "Wait until stopped is still running; wait for it to end, or stop it, before opening another file." });
    expect(apps.state(document)!.task).toMatchObject({ state: "running" });
    apps.stopTask(document);
    await ended.catch(() => {});
    expect((await apps.openFromView("c1", "counter", "other.json")).file).toBe("other.json");
    apps.stop();
  });

  test("tells the views of the workspace's apps that its files may have changed, after an open, a task's end, or when asked", async () => {
    const { apps, states } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    expect(states.at(-1)!.filesChange).toBe(1);
    await apps.startTask("c1", "counter", "count-up", { kind: "you" }).ended;
    expect(states.at(-1)).toMatchObject({ filesChange: 2, task: { state: "done" } });
    apps.filesMayHaveChanged("w1");
    expect(states.at(-1)!.filesChange).toBe(3);
    expect(stateOf(apps).filesChange).toBe(3);
    apps.stop();
  });

  test("gives the views of a git workspace its refs, the file at a ref and the files changed since, and tells them when HEAD moves", async () => {
    const { apps, workspacePath, states } = await setUp();
    const git = (...args: string[]) =>
      Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", workspacePath, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    git("init", "-q", "-b", "main");
    writeFileSync(join(workspacePath, "a.txt"), "one");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    await apps.open("c1", "counter", "counter.json");
    expect(states.at(-1)!.gitChange).toBe(0);
    const document = documentOf(apps);
    const refs = await apps.gitRefs(document);
    expect(refs?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(new TextDecoder().decode((await apps.gitFileAt(document, "HEAD", "a.txt"))!)).toBe("one");
    expect(await apps.gitFileAt(document, "HEAD", "counter.json")).toBeNull();
    expect(await apps.gitChangedSince(document, "HEAD")).toEqual(["counter.json"]);
    await Bun.sleep(300);
    git("commit", "-q", "--allow-empty", "-m", "two");
    await eventually(() => expect(stateOf(apps).gitChange).toBe(1));
    expect(states.at(-1)!.gitChange).toBe(1);
    apps.stop();
  });

  test("gives no refs outside a git repository", async () => {
    const { apps } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    expect(await apps.gitRefs(documentOf(apps))).toBeNull();
    apps.stop();
  });

  test("watches a workspace that became a repository after its views first asked for its refs", async () => {
    const { apps, workspacePath } = await setUp();
    const git = (...args: string[]) =>
      Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", workspacePath, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    await apps.open("c1", "counter", "counter.json");
    const document = documentOf(apps);
    expect(await apps.gitRefs(document)).toBeNull();
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "one");
    expect((await apps.gitRefs(document))?.head).toMatch(/^[0-9a-f]{40}$/);
    await Bun.sleep(300);
    git("commit", "-q", "--allow-empty", "-m", "two");
    await eventually(() => expect(stateOf(apps).gitChange).toBe(1));
    apps.stop();
  });

  test("refuses a bad ref with the status the view is told", async () => {
    const { apps } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    await expect(apps.gitFileAt(documentOf(apps), "-x", "a.txt")).rejects.toMatchObject({ status: 400 });
    apps.stop();
  });
});

describe("what each conversation has open", () => {
  test("the conversation that opens the app is the one shown its opening", async () => {
    const { apps, openAppLists } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    expect(openAppLists).toEqual([
      [{ conversationId: "c1", documentId: expect.stringMatching(/^[0-9a-f]{16}$/), workspaceId: "w1", app: "counter", title: "Counter", file: "counter.json", shownAt: expect.any(Number) }],
    ]);
    apps.stop();
  });

  test("an agent opening the file already open tells its own pages again, so that its tab comes forward there", async () => {
    const { apps, openAppLists } = await setUp();
    await apps.open("c1", "counter", "counter.json");
    const firstOpening = openOf(apps, "c1").shownAt!;
    while (Date.now() <= firstOpening) await Bun.sleep(1);
    await apps.open("c1", "counter", "counter.json");
    expect(openAppLists).toHaveLength(2);
    const reopened = openAppLists.at(-1)![0]!.shownAt!;
    expect(reopened).toBeGreaterThan(firstOpening);
    while (Date.now() <= reopened) await Bun.sleep(1);
    await apps.open("c2", "counter", "counter.json");
    expect(openAppLists.at(-1)!.map(({ conversationId }) => conversationId)).toEqual(["c1", "c2"]);
    expect(openOf(apps, "c1").shownAt).toBe(reopened);
    expect(openOf(apps, "c2").shownAt!).toBeGreaterThan(reopened);
    apps.stop();
  });

  test("a document another conversation asked to see is shown in its own tab, not the one asked with", async () => {
    const { apps, openAppLists } = await setUp();
    const first = await apps.open("c1", "counter", "counter.json");
    expect(await apps.useIn("c2", first.documentId)).toMatchObject({ conversationId: "c2", documentId: first.documentId, file: "counter.json", shownAt: expect.any(Number) });
    expect(openAppLists.at(-1)!.map(({ conversationId }) => conversationId)).toEqual(["c1", "c2"]);
    await expect(apps.useIn("c1", "no-such-document")).rejects.toThrow("No app has that document open anymore");
    apps.stop();
  });

  test("the document a user asked to see here stands when another open was already under way in that conversation", async () => {
    const { apps } = await setUp();
    const shared = await apps.open("c1", "counter", "counter.json");
    const held = await apps.open("c2", "counter", "counter.json");
    let finishWrite = () => {};
    const writing = new Promise<void>((resolve) => (finishWrite = resolve));
    const realWrite = Bun.write;
    const slowWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await writing;
      return realWrite(...args);
    }) as typeof Bun.write);
    let opening: Promise<unknown>;
    let shown: Promise<OpenApp>;
    try {
      opening = apps.open("c2", "counter", "second.json");
      await eventually(() => expect(slowWrite).toHaveBeenCalled());
      shown = apps.useIn("c2", shared.documentId);
    } finally {
      slowWrite.mockRestore();
    }
    finishWrite();
    await opening;
    expect(await shown).toMatchObject({ file: "counter.json", documentId: held.documentId });
    expect(apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 counter.json", "c2 counter.json"]);
    apps.stop();
  });

  test("an app open whose conversation goes while its file is started holds nothing, and the app opens on afterwards", async () => {
    const { apps, store } = await setUp();
    let finishWrite = () => {};
    const writing = new Promise<void>((resolve) => (finishWrite = resolve));
    const realWrite = Bun.write;
    const slowWrite = spyOn(Bun, "write").mockImplementationOnce((async (...args: Parameters<typeof Bun.write>) => {
      await writing;
      return realWrite(...args);
    }) as typeof Bun.write);
    let opening: Promise<unknown>;
    try {
      opening = apps.open("c2", "counter", "gone.json");
      await eventually(() => expect(slowWrite).toHaveBeenCalled());
      store.deleteConversation("c2");
      apps.forgetConversation("c2");
      finishWrite();
    } finally {
      slowWrite.mockRestore();
    }
    await expect(opening).rejects.toThrow("No conversation c2 holds an app open.");
    expect(apps.openApps()).toEqual([]);
    expect(store.listOpenApps()).toEqual([]);
    expect(await apps.open("c1", "counter", "gone.json")).toMatchObject({ file: "gone.json" });
    apps.stop();
  });

  test("keeping an app open across a restart keeps which conversation had it, and its file", async () => {
    const first = await setUp();
    await first.apps.open("c1", "counter", "counter.json");
    await first.apps.open("c2", "counter", "second.json");
    first.apps.stop();
    const second = await setUp(first.store, first.workspacePath);
    await second.apps.reopenAll();
    expect(second.apps.openApps().map(({ conversationId, file }) => `${conversationId} ${file}`)).toEqual(["c1 counter.json", "c2 second.json"]);
    expect(second.store.listOpenApps().map(({ conversationId, app }) => `${conversationId} ${app}`)).toEqual(["c1 counter", "c2 counter"]);
    second.apps.stop();
  });
});

describe("appMediaGrantUrl", () => {
  test("names the workspace, the app, the path and the document, each escaped, as the host's route for media grants reads them", () => {
    expect(appMediaGrantUrl({ workspaceId: "w 1", app: "media", documentId: "d/1" }, "clips/a&b.mp4")).toBe("/workspaces/w%201/apps/media/media?path=clips%2Fa%26b.mp4&document=d%2F1");
  });
});

describe("appPromptText", () => {
  test("names the app and its file before the user's words, so the agent knows what they are about", () => {
    const counter: OpenApp = { conversationId: "c1", documentId: "d1", workspaceId: "w1", app: "counter", title: "Counter", file: "notes/counter.json" };
    expect(appPromptText(counter, "  Make it 10\n")).toBe("About notes/counter.json, open in Counter (app_state reads it, apply changes it):\n\nMake it 10");
  });

  test("quotes what the user has selected in the app, as a mark on a canvas page is quoted", () => {
    const counter: OpenApp = { conversationId: "c1", documentId: "d1", workspaceId: "w1", app: "counter", title: "Counter", file: "notes/counter.json" };
    expect(appPromptText(counter, "Move it left", "group living\nshape s12")).toBe(
      "About this selection in notes/counter.json, open in Counter (app_state reads it, apply changes it):\n\n> group living\n> shape s12\n\nMove it left",
    );
  });
});

describe("the URLs of a view's files", () => {
  test("name the listing, and the file to open and the conversation to open it for, escaped", () => {
    const counter = { workspaceId: "w 1", app: "counter", documentId: "d/1", conversationId: "c 1" };
    expect(appFilesUrl(counter)).toBe("/workspaces/w%201/apps/counter/files?document=d%2F1");
    expect(appOpenUrl(counter, "plans/a&b.json")).toBe("/workspaces/w%201/apps/counter/open?file=plans%2Fa%26b.json&conversation=c%201");
  });
});

describe("appFileUrl", () => {
  test("names the workspace, the app, the path and the document, each escaped, as the host's route for a file next to the document reads them", () => {
    expect(appFileUrl({ workspaceId: "w 1", app: "counter", documentId: "d/1" }, "../plans/a&b.json")).toBe("/workspaces/w%201/apps/counter/file?path=..%2Fplans%2Fa%26b.json&document=d%2F1");
  });
});

describe("appFileResponse", () => {
  test("sandboxes served workspace files so HTML cannot run as Mirador while keeping content types for app views", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mirador-app-file-response-"));
    try {
      const htmlPath = join(dir, "page.html");
      const pngPath = join(dir, "pic.png");
      writeFileSync(htmlPath, "<script>alert(1)</script>");
      writeFileSync(pngPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

      const html = appFileResponse(htmlPath);
      expect(html.headers.get("content-security-policy")).toBe("sandbox");
      expect(html.headers.get("x-content-type-options")).toBe("nosniff");
      expect(html.headers.get("cache-control")).toBe("no-store");
      expect(await html.text()).toBe("<script>alert(1)</script>");

      const png = appFileResponse(pngPath);
      expect(png.headers.get("content-security-policy")).toBe("sandbox");
      expect(png.headers.get("content-type")).toBe("image/png");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
