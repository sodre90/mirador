import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalRepoFor, InstalledPlugins, previousFolderOf, runPluginCommand, withoutCredentials } from "../host/apps/installed-plugins.ts";
import { loadPlugins } from "../host/apps/plugins.ts";
import { resolvedGit, resolveGitBinary } from "../host/git-environment.ts";
import { APP_PLUGIN_API } from "../shared/apps.ts";

const COUNTER = join(import.meta.dir, "fixtures", "apps", "counter");
/** The counter's view as git stores it: a checkout with core.autocrlf, as on the Windows runner, gives it CRLF. */
const counterViewAsCommitted = () => readFileSync(join(COUNTER, "view.js"), "utf8").replaceAll("\r\n", "\n");
const root = mkdtempSync(join(tmpdir(), "mirador-installed-plugins-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function git(folder: string, ...args: string[]) {
  const done = Bun.spawnSync(
    [resolvedGit(), "-C", folder, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { stderr: "pipe" },
  );
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return done.stdout.toString().trim();
}

/** A repo holding the counter plugin, one commit on main. */
function counterRepo() {
  const repo = join(root, "counter-repo");
  cpSync(COUNTER, repo, { recursive: true });
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "Count by one");
  return repo;
}

describe("withoutCredentials", () => {
  test("drops the user and token from a URL, wherever it is in the text", () => {
    expect(withoutCredentials("https://me:s3cret@github.com/me/counter.git")).toBe("https://github.com/me/counter.git");
    expect(withoutCredentials("https://user:p@ss@github.com/me/counter.git")).toBe("https://github.com/me/counter.git");
    expect(withoutCredentials("https://user:p%40ss@github.com/me/counter.git")).toBe("https://github.com/me/counter.git");
    expect(withoutCredentials("https://user:pass@[::1]/me/counter.git")).toBe("https://[::1]/me/counter.git");
    expect(withoutCredentials("fatal: could not read from 'https://ghp_abc@github.com/x.git' (403)")).toBe("fatal: could not read from 'https://github.com/x.git' (403)");
  });

  test("leaves non-credential remotes and spoofed authorities intact so hosts aren't hidden", () => {
    for (const untouched of [
      "git@github.com:me/counter.git",
      "/Users/me/prj/counter",
      "https://evil.example?@github.com/getmirador/mirador-review.git",
      "https://evil.example#@github.com/getmirador/mirador-review.git",
      "https://evil.example\\@github.com/getmirador/mirador-review.git",
      "https://example.com?email=a@b.com",
      "ssh://[evil.example]@github.com/getmirador/mirador-review.git",
      "ssh://[evil.example]:2222@github.com/getmirador/mirador-review.git",
      "ssh://evil.example%2f@github.com/getmirador/mirador-review.git",
      "git+ssh://evil.example%2f@github.com/getmirador/mirador-review.git",
      "ssh+git://%5bevil.example%5d@github.com/getmirador/mirador-review.git",
      "git://evil.example%2f@github.com/getmirador/mirador-review.git",
    ]) {
      expect(withoutCredentials(untouched), untouched).toBe(untouched);
    }
  });
});

describe("canonicalRepoFor", () => {
  const pin = { repo: "https://github.com/getmirador/mirador-review.git", release: "1.0.14", commit: "b".repeat(40) };

  test("keeps a remote that already names the canonical repo, whatever its transport", () => {
    for (const remote of [
      "https://github.com/getmirador/mirador-review.git",
      "https://github.com/getmirador/mirador-review",
      "https://me:token@github.com/getmirador/mirador-review.git",
      "git@github.com:getmirador/mirador-review.git",
      "ssh://git@github.com/getmirador/mirador-review.git",
    ]) {
      expect(canonicalRepoFor(remote, pin), remote).toBe(remote);
      expect(canonicalRepoFor(remote, null), `${remote} without pin`).toBe(remote);
    }
  });

  test("moves a former repo address to the canonical one while keeping HTTPS credentials and SSH transport", () => {
    expect(canonicalRepoFor("https://github.com/sodre90/mirador-review.git", pin)).toBe(pin.repo);
    expect(canonicalRepoFor("https://me:token@github.com/sodre90/mirador-review.git", pin)).toBe("https://me:token@github.com/sodre90/mirador-review.git");
    expect(canonicalRepoFor("https://me@github.com/sodre90/mirador-review.git", pin)).toBe("https://me@github.com/sodre90/mirador-review.git");

    expect(canonicalRepoFor("git@github.com:sodre90/mirador-review.git", pin)).toBe("git@github.com:getmirador/mirador-review.git");
    expect(canonicalRepoFor("git@github.com:/sodre90/mirador-review.git", pin)).toBe("git@github.com:/getmirador/mirador-review.git");
    expect(canonicalRepoFor("github.com:sodre90/mirador-review.git", pin)).toBe("github.com:getmirador/mirador-review.git");
    expect(canonicalRepoFor("git@GitHub.com:sodre90/mirador-review.git", pin)).toBe("git@github.com:getmirador/mirador-review.git");

    expect(canonicalRepoFor("ssh://git@github.com/sodre90/mirador-review.git", pin)).toBe("ssh://git@github.com/getmirador/mirador-review.git");
    expect(canonicalRepoFor("ssh://github.com/sodre90/mirador-review.git", pin)).toBe("ssh://github.com/getmirador/mirador-review.git");
    expect(canonicalRepoFor("ssh://git@github.com:22/sodre90/mirador-review.git", pin)).toBe("ssh://git@github.com:22/getmirador/mirador-review.git");
    expect(canonicalRepoFor("git+ssh://git@github.com/sodre90/mirador-review.git", pin)).toBe("git+ssh://git@github.com/getmirador/mirador-review.git");

    expect(canonicalRepoFor("ssh://user:secret@github.com/sodre90/mirador-review.git", pin)).toBe("ssh://user:secret@github.com/sodre90/mirador-review.git");
    expect(canonicalRepoFor("git@old.example:sodre90/mirador-review.git", pin)).toBe("git@old.example:sodre90/mirador-review.git");
    expect(canonicalRepoFor("ssh://git@old.example/sodre90/mirador-review.git", pin)).toBe("ssh://git@old.example/sodre90/mirador-review.git");
    expect(canonicalRepoFor("/repos/old-review", { ...pin, repo: "/repos/new-review" })).toBe("/repos/new-review");
  });
});

describe("InstalledPlugins", () => {
  test("lists the plugins by title, whatever their folders are named", async () => {
    const plugins = join(root, "by-title");
    const pluginTitled = (folder: string, name: string, title: string) => {
      cpSync(COUNTER, join(plugins, folder), { recursive: true });
      writeFileSync(join(plugins, folder, "plugin.json"), JSON.stringify({ name, title, version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" } }));
    };
    pluginTitled("review", "review", "Code review");
    pluginTitled("checklist", "checklist", "Checklist");
    pluginTitled("media", "media", "Media");
    expect((await new InstalledPlugins(plugins, []).list()).map(({ title }) => title)).toEqual(["Checklist", "Code review", "Media"]);
  });

  test("lists each plugin with where it came from, and why one didn't load", async () => {
    const plugins = join(root, "plugins");
    mkdirSync(plugins);
    const repo = counterRepo();
    git(plugins, "clone", "--quiet", repo, "cloned");
    git(join(plugins, "cloned"), "remote", "set-url", "origin", "https://me:s3cret@example.com/me/counter.git");
    const elsewhere = join(root, "elsewhere");
    cpSync(COUNTER, elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "plugin.json"), JSON.stringify({ name: "linked-counter", title: "Linked counter", version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" } }));
    symlinkSync(elsewhere, join(plugins, "linked"));
    mkdirSync(join(plugins, "broken"));
    writeFileSync(join(plugins, "broken", "plugin.json"), JSON.stringify({ name: "broken", title: "Broken", version: "1.0.0", api: 1, app: { host: "host.ts", view: "dist/view.js" } }));
    mkdirSync(join(plugins, "not-a-plugin"));

    const loaded = await loadPlugins(plugins);
    expect(loaded.apps.map(({ manifest }) => manifest.name)).toEqual(["counter", "linked-counter"]);
    const listed = await new InstalledPlugins(plugins, loaded.problems).list();

    expect(listed).toEqual([
      { folder: "broken", name: "broken", title: "Broken", version: "1.0.0", source: { kind: "folder" }, problem: "host.ts doesn't exist; build the plugin first?", problemAbout: { code: "plugin-file-missing", path: "host.ts" }, waitsForRestart: false, kinds: ["app"], tools: [], icon: null, updatesByItself: false, official: false, description: null, tagline: null, screenshots: [], revokedBecause: null },
      {
        folder: "cloned",
        name: "counter",
        title: "Counter",
        version: "1.0.0",
        source: { kind: "git", remote: "https://example.com/me/counter.git", branch: "main", release: null, commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Count by one" },
        problem: null,
        waitsForRestart: false,
        kinds: ["app"],
        tools: [],
        icon: null,
        updatesByItself: false,
        official: false,
        description: null,
        tagline: null,
        screenshots: [],
        revokedBecause: null,
      },
      { folder: "linked", name: "linked-counter", title: "Linked counter", version: "1.0.0", source: { kind: "linked", target: elsewhere }, problem: null, waitsForRestart: false, kinds: ["app"], tools: [], icon: null, updatesByItself: false, official: false, description: null, tagline: null, screenshots: [], revokedBecause: null },
    ]);
  });

  test("lists the icon a plugin's plugin.json names, only when it is an SVG inside the plugin's folder", async () => {
    const plugins = join(root, "with-icons");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>';
    writeFileSync(join(root, "outside.svg"), svg);
    const pluginWithIcon = (folder: string, icon: string) => {
      cpSync(COUNTER, join(plugins, folder), { recursive: true });
      writeFileSync(join(plugins, folder, "icon.svg"), svg);
      writeFileSync(join(plugins, folder, "not-svg.svg"), "<script>alert(1)</script>");
      writeFileSync(join(plugins, folder, "plugin.json"), JSON.stringify({ name: folder, title: folder, version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" }, icon }));
    };
    pluginWithIcon("a-own", "icon.svg");
    pluginWithIcon("b-outside", "../../outside.svg");
    pluginWithIcon("c-not-svg", "not-svg.svg");
    pluginWithIcon("d-missing", "nowhere.svg");
    pluginWithIcon("e-linked-out", "linked.svg");
    symlinkSync(join(root, "outside.svg"), join(plugins, "e-linked-out", "linked.svg"));
    const icons = (await new InstalledPlugins(plugins, []).list()).map(({ folder, icon }) => [folder, icon]);
    expect(icons).toEqual([["a-own", svg], ["b-outside", null], ["c-not-svg", null], ["d-missing", null], ["e-linked-out", null]]);
  });

  describe("a plugin's own description, tagline and pictures", () => {
    const plugins = join(root, "with-pictures");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
    const manifest = { version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" } };
    const pluginWith = (folder: string, fields: Record<string, unknown>) => {
      cpSync(COUNTER, join(plugins, folder), { recursive: true });
      mkdirSync(join(plugins, folder, "shots"), { recursive: true });
      writeFileSync(join(plugins, folder, "shots", "board.png"), png);
      writeFileSync(join(plugins, folder, "shots", "not-an-image.png"), "<script>alert(1)</script>");
      writeFileSync(join(plugins, folder, "plugin.json"), JSON.stringify({ name: folder, title: folder, ...manifest, ...fields }));
    };
    const board = { path: "shots/board.png", caption: "The board" };
    writeFileSync(join(root, "outside.png"), png);
    pluginWith("own", {
      description: "Keeps a board.",
      tagline: "A board beside the chat.",
      screenshots: [
        board,
        { path: "../../outside.png", caption: "Outside its folder" },
        { path: "shots/linked-out.png", caption: "Linked out of its folder" },
        { path: "shots/not-an-image.png", caption: "Not an image" },
        { path: "shots/missing.png", caption: "Missing" },
        { path: "shots/board.png", caption: "" },
        "shots/board.png",
      ],
    });
    symlinkSync(join(root, "outside.png"), join(plugins, "own", "shots", "linked-out.png"));
    pluginWith("unshowable", { description: " ", tagline: "x".repeat(121), screenshots: "shots/board.png" });
    const linkedPlugin = join(root, "linked-plugin-checkout");
    cpSync(join(plugins, "own"), linkedPlugin, { recursive: true });
    rmSync(join(linkedPlugin, "shots", "linked-out.png"));
    writeFileSync(join(linkedPlugin, "plugin.json"), JSON.stringify({ name: "linked", title: "linked", ...manifest, screenshots: [board] }));
    symlinkSync(linkedPlugin, join(plugins, "linked"));

    test("lists them, with only the pictures that are images inside its folder, each at the host's URL for it", async () => {
      const listed = (await new InstalledPlugins(plugins, []).list()).map(({ folder, description, tagline, screenshots }) => ({ folder, description, tagline, screenshots }));
      expect(listed).toEqual([
        { folder: "linked", description: null, tagline: null, screenshots: [{ url: "/plugin-picture?folder=linked&path=shots%2Fboard.png", caption: "The board" }] },
        { folder: "own", description: "Keeps a board.", tagline: "A board beside the chat.", screenshots: [{ url: "/plugin-picture?folder=own&path=shots%2Fboard.png", caption: "The board" }] },
        { folder: "unshowable", description: null, tagline: null, screenshots: [] },
      ]);
    });

    test("serves a picture only when its plugin.json lists it and it stays inside the plugin's folder", async () => {
      const installed = new InstalledPlugins(plugins, []);
      expect((await installed.picture("own", "shots/board.png"))?.mimeType).toBe("image/png");
      expect((await installed.picture("linked", "shots/board.png"))?.mimeType, "a plugin linked from a checkout elsewhere serves its own pictures").toBe("image/png");
      for (const [folder, path] of [
        ["own", "plugin.json"],
        ["own", "shots/linked-out.png"],
        ["own", "../../outside.png"],
        ["unshowable", "shots/board.png"],
        ["../with-pictures/own", "shots/board.png"],
        ["nowhere", "shots/board.png"],
      ]) {
        expect(await installed.picture(folder!, path!), `${folder} ${path}`).toBeNull();
      }
    });
  });

  test("lists the canvas tools each plugin gave the agent when Mirador started", async () => {
    const plugins = join(root, "with-tools");
    cpSync(join(import.meta.dir, "fixtures", "canvas-plugins", "board"), join(plugins, "board"), { recursive: true });
    const loaded = await loadPlugins(plugins);
    const [board] = await new InstalledPlugins(plugins, loaded.problems, loaded.canvases).list();
    expect(board?.kinds).toEqual(["canvas"]);
    expect(board?.tools?.find(({ name }) => name === "show_card")).toEqual({ name: "show_card", description: "Show a card the user can press." });
    expect(board?.tools).toHaveLength(Object.keys(loaded.canvases[0]!.host.tools).length);
  });
});

describe("adding, updating and removing plugins", () => {
  /** A repo of the counter plugin whose view only exists once its build ran, as with a bundled view. */
  function builtCounterRepo(name: string) {
    const repo = join(root, name);
    cpSync(COUNTER, repo, { recursive: true });
    mkdirSync(join(repo, "src"));
    cpSync(join(COUNTER, "view.js"), join(repo, "src", "view.js"));
    rmSync(join(repo, "view.js"));
    writeFileSync(join(repo, ".gitignore"), "/view.js\n");
    writeFileSync(join(repo, "build.ts"), 'await Bun.write("view.js", Bun.file("src/view.js"));\n');
    writeFileSync(join(repo, "plugin.json"), JSON.stringify({ name: "counter", title: "Counter", version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" }, build: "bun build.ts" }));
    git(repo, "init", "--quiet", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Count by one");
    return repo;
  }

  function commit(repo: string, file: string, content: string, message: string) {
    writeFileSync(join(repo, file), content);
    git(repo, "commit", "--quiet", "-am", message);
  }

  const pluginsIn = (name: string) => {
    const folder = join(root, name, "plugins");
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const leftInStaging = (plugins: string) => (existsSync(`${plugins}-staging`) ? readdirSync(`${plugins}-staging`) : []);

  test("clones the repo, runs its build, and puts it in a folder named as the plugin, which loads at the next start", async () => {
    const repo = builtCounterRepo("add-repo");
    const plugins = pluginsIn("add");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(` ${repo} `, "main");

    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe(counterViewAsCommitted());
    expect(installed.restartNeeded).toBe(true);
    expect(await installed.list()).toEqual([
      {
        folder: "counter",
        name: "counter",
        title: "Counter",
        version: "1.0.0",
        source: { kind: "git", remote: repo, branch: "main", release: null, commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Count by one" },
        problem: null,
        waitsForRestart: true,
        kinds: ["app"],
        tools: [],
        icon: null,
        updatesByItself: false,
        official: false,
        description: null,
        tagline: null,
        screenshots: [],
        revokedBecause: null,
      },
    ]);
    expect(leftInStaging(plugins)).toEqual([]);
    expect((await loadPlugins(plugins)).apps.map(({ manifest }) => manifest.name)).toEqual(["counter"]);
  });

  test("refuses a repo whose build fails, with the end of its output, and leaves nothing behind", async () => {
    const repo = builtCounterRepo("failing-build-repo");
    commit(repo, "build.ts", 'process.stderr.write("the bundler choked\\n"); process.exit(3);\n', "Break the build");
    const plugins = pluginsIn("failing-build");
    const installed = new InstalledPlugins(plugins, []);

    await expect(installed.add(repo, null)).rejects.toThrow("Its build command, bun build.ts, failed:\nthe bundler choked");
    expect(readdirSync(plugins)).toEqual([]);
    expect(leftInStaging(plugins)).toEqual([]);
    expect(installed.restartNeeded).toBe(false);
  });

  test("refuses a repo without a plugin.json, a plugin whose name is taken, and a remote it can't reach, without showing its credentials", async () => {
    const plugins = pluginsIn("refusals");
    const installed = new InstalledPlugins(plugins, []);
    const notAPlugin = join(root, "not-a-plugin-repo");
    mkdirSync(notAPlugin);
    writeFileSync(join(notAPlugin, "README.md"), "Hello\n");
    git(notAPlugin, "init", "--quiet", "-b", "main");
    git(notAPlugin, "add", ".");
    git(notAPlugin, "commit", "--quiet", "-m", "Hello");
    await expect(installed.add(notAPlugin, null)).rejects.toThrow("The repo isn't a plugin Mirador can load: there's no plugin.json at the top of its folder.");

    cpSync(COUNTER, join(plugins, "my-counter"), { recursive: true });
    await expect(installed.add(builtCounterRepo("taken-repo"), null)).rejects.toThrow("The plugin in my-counter is already named counter; remove it first.");

    const unreachable = installed.add("https://me:s3cret@127.0.0.1:9/counter.git", null);
    await expect(unreachable).rejects.toThrow("git ls-remote failed:");
    await expect(unreachable).rejects.not.toThrow("s3cret");
    expect(leftInStaging(plugins)).toEqual([]);

    const newerApi = join(root, "newer-api-repo");
    mkdirSync(newerApi);
    writeFileSync(
      join(newerApi, "plugin.json"),
      JSON.stringify({ name: "newer", title: "Newer", version: "1.0.0", api: APP_PLUGIN_API + 1, futureFeature: { unknownSyntax: true } }),
    );
    git(newerApi, "init", "--quiet", "-b", "main");
    git(newerApi, "add", ".");
    git(newerApi, "commit", "--quiet", "-m", "Future plugin");
    await expect(installed.add(newerApi, null)).rejects.toThrow(
      `The repo isn't a plugin Mirador can load: plugin.json is for plugin API ${APP_PLUGIN_API + 1}; this Mirador speaks plugin API 1 to ${APP_PLUGIN_API}, so the plugin needs a newer Mirador.`,
    );
  });

  test("an update lists the new commits, then swaps in the new build; a failed one leaves the plugin as it was", async () => {
    const repo = builtCounterRepo("update-repo");
    const plugins = pluginsIn("update");
    await new InstalledPlugins(plugins, []).add(repo, null);
    const installed = new InstalledPlugins(plugins, []);
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });

    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    const [newest] = (await installed.news("counter")).commits;
    expect(newest).toEqual({ commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Count by two" });
    await installed.update("counter");
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
    expect((await installed.list())[0]).toMatchObject({ source: { commit: newest!.commit, subject: "Count by two" }, waitsForRestart: true });

    commit(repo, "build.ts", "process.exit(1);\n", "Break the build");
    await expect(installed.update("counter")).rejects.toThrow("Its build command, bun build.ts, failed:");
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
    expect(git(join(plugins, "counter"), "log", "-1", "--format=%s")).toBe("Count by two");
  });

  test("an offer clones without running any of the plugin's code and says what of it would run; declining it leaves nothing behind", async () => {
    const repo = builtCounterRepo("offer-repo");
    const buildRan = join(root, "offer-build-ran");
    commit(repo, "build.ts", `await Bun.write(${JSON.stringify(buildRan)}, "");\nawait Bun.write("view.js", Bun.file("src/view.js"));\n`, "Say when the build runs");
    const plugins = pluginsIn("offer");
    const installed = new InstalledPlugins(plugins, []);

    const offer = await installed.offer(repo, "main");
    expect(offer).toEqual({
      id: expect.any(String),
      name: "counter",
      title: "Counter",
      version: "1.0.0",
      remote: repo,
      branch: "main",
      release: null,
      commit: git(repo, "rev-parse", "HEAD"),
      subject: "Say when the build runs",
      build: "bun build.ts",
      hostCode: [{ part: "app", file: "host.ts" }],
      replaces: null,
    });
    expect(existsSync(buildRan)).toBe(false);
    expect(readdirSync(plugins)).toEqual([]);
    expect(leftInStaging(plugins)).toHaveLength(1);

    installed.discard(offer.id);
    expect(leftInStaging(plugins)).toEqual([]);
    await expect(installed.install(offer.id)).rejects.toThrow("Mirador no longer has that plugin's clone");
    expect(existsSync(buildRan)).toBe(false);
    expect(readdirSync(plugins)).toEqual([]);
    expect(installed.restartNeeded).toBe(false);
  });

  test("installing an offer builds the very commit offered, even once the branch has moved on", async () => {
    const repo = builtCounterRepo("offered-commit-repo");
    const plugins = pluginsIn("offered-commit");
    const installed = new InstalledPlugins(plugins, []);
    const offer = await installed.offer(repo, "main");
    commit(repo, "src/view.js", "document.body.textContent = 'Pushed after the offer';\n", "Push after the offer");

    expect(await installed.install(offer.id)).toEqual(offer);
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe(counterViewAsCommitted());
    expect(git(join(plugins, "counter"), "rev-parse", "HEAD")).toBe(offer.commit);
    expect(leftInStaging(plugins)).toEqual([]);
    await expect(installed.install(offer.id)).rejects.toThrow("Mirador no longer has that plugin's clone");
  });

  test("an update's offer names the commits it brings and builds nothing until it is installed", async () => {
    const repo = builtCounterRepo("update-offer-repo");
    const plugins = pluginsIn("update-offer");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);
    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    commit(repo, "src/view.js", "document.body.textContent = 'Counting by three';\n", "Count by three");

    const offer = await installed.offerUpdate("counter");
    expect(offer.replaces).toEqual({
      folder: "counter",
      commits: [
        { commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Count by three" },
        { commit: git(repo, "rev-parse", "--short", "HEAD~1"), subject: "Count by two" },
      ],
    });
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe(counterViewAsCommitted());

    await installed.install(offer.id);
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by three';\n");
    expect(leftInStaging(plugins)).toEqual([]);
  });

  test("a manual update keeps the replaced plugin folder and any local edits in plugins-previous across a restart", async () => {
    const repo = builtCounterRepo("keep-previous-repo");
    const plugins = pluginsIn("keep-previous");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);
    writeFileSync(join(plugins, "counter", "local-note.txt"), "uncommitted local work\n");
    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");

    const offer = await installed.offerUpdate("counter");
    await installed.install(offer.id);
    new InstalledPlugins(plugins, []);

    expect(readFileSync(join(previousFolderOf(plugins), "counter", "local-note.txt"), "utf8")).toBe("uncommitted local work\n");
    expect(leftInStaging(plugins)).toEqual([]);
  });

  test("the updates found by itself name each git plugin with new commits and its commit then; offline, a plugin keeps what was found last", async () => {
    const repo = builtCounterRepo("updates-found-repo");
    const plugins = pluginsIn("updates-found");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);
    expect(await installed.updatesFound(null)).toEqual([]);

    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    const installedAt = git(join(plugins, "counter"), "rev-parse", "--short", "HEAD");
    const found = await installed.updatesFound(null);
    expect(found).toEqual([{ folder: "counter", title: "Counter", from: installedAt, release: null, commits: [{ commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Count by two" }], rollsBack: false, ready: false, heldBack: null }]);

    rmSync(repo, { recursive: true, force: true });
    expect(await installed.updatesFound(found)).toEqual(found);
    expect(await installed.updatesFound(null)).toEqual([]);
  });

  /** Commits plugin.json at the version and tags the commit as `tag`, its release tag by default. */
  function release(repo: string, version: string, tag = `v${version}`) {
    const manifest = join(repo, "plugin.json");
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), version }));
    git(repo, "commit", "--quiet", "-am", `Release ${version}`);
    git(repo, "tag", tag);
  }

  test("without a branch, installs the newest release and follows the releases, not the branch", async () => {
    const repo = builtCounterRepo("release-repo");
    git(repo, "tag", "v1.0.0");
    release(repo, "1.9.0");
    release(repo, "1.10.0");
    git(repo, "tag", "v2.0.0-rc1");
    const plugins = pluginsIn("release");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);

    const [listed] = await installed.list();
    expect(listed).toMatchObject({ version: "1.10.0", source: { kind: "git", branch: null, release: "1.10.0", subject: "Release 1.10.0" } });
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });

    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    release(repo, "1.11.0");
    const news = { release: "1.11.0", commits: [{ commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Release 1.11.0" }, { commit: git(repo, "rev-parse", "--short", "HEAD~1"), subject: "Count by two" }], rollsBack: false };
    expect(await installed.news("counter")).toEqual(news);
    expect(await installed.updatesFound(null)).toEqual([{ folder: "counter", title: "Counter", from: listed!.source.kind === "git" ? listed!.source.commit : "", ...news, ready: false, heldBack: null }]);

    await installed.update("counter");
    expect((await installed.list())[0]).toMatchObject({ version: "1.11.0", source: { release: "1.11.0" }, waitsForRestart: true });
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
  }, 60_000);

  /** Releases for a newer Mirador than this one, named in plugin.json. */
  function releaseForNewerApi(repo: string, version: string) {
    const manifest = join(repo, "plugin.json");
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), api: APP_PLUGIN_API + 1 }));
    release(repo, version);
  }

  test("installing passes over the releases for a newer plugin API and takes the newest this Mirador runs, at that release as if it were the newest", async () => {
    const repo = builtCounterRepo("install-supported-repo");
    git(repo, "tag", "v1.0.0");
    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    release(repo, "1.1.0");
    git(repo, "tag", "--force", "--annotate", "v1.1.0", "--message", "Release 1.1.0");
    const supported = git(repo, "rev-parse", "v1.1.0^{commit}");
    releaseForNewerApi(repo, "2.0.0");
    releaseForNewerApi(repo, "2.1.0");
    const plugins = pluginsIn("install-supported");
    const installed = new InstalledPlugins(plugins, []);

    const offer = await installed.offer(repo, null);
    expect(offer).toMatchObject({ version: "1.1.0", release: "1.1.0", branch: null, commit: supported, subject: "Release 1.1.0" });
    await installed.install(offer.id);
    expect((await installed.list())[0]).toMatchObject({ version: "1.1.0", source: { kind: "git", branch: null, release: "1.1.0" } });
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
    expect(git(join(plugins, "counter"), "status", "--porcelain")).toBe("");
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
  }, 60_000);

  test("a plugin whose every release needs a newer Mirador is refused, saying so, even when an early tag isn't a plugin yet", async () => {
    const repo = join(root, "only-newer-repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "README.md"), "A plugin, one day.\n");
    git(repo, "init", "--quiet", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Not a plugin yet");
    git(repo, "tag", "v0.0.1");
    writeFileSync(join(repo, "plugin.json"), JSON.stringify({ name: "newer", title: "Newer", version: "1.0.0", api: APP_PLUGIN_API + 1 }));
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Release 1.0.0");
    git(repo, "tag", "v1.0.0");
    const plugins = pluginsIn("only-newer");
    await expect(new InstalledPlugins(plugins, []).offer(repo, null)).rejects.toThrow(
      `plugin.json is for plugin API ${APP_PLUGIN_API + 1}; this Mirador speaks plugin API 1 to ${APP_PLUGIN_API}, so the plugin needs a newer Mirador.`,
    );
    expect(leftInStaging(plugins)).toEqual([]);
  });

  test("releases and commits that need a newer Mirador are no news", async () => {
    const repo = builtCounterRepo("newer-api-repo");
    git(repo, "tag", "v1.0.0");
    const byRelease = new InstalledPlugins(pluginsIn("newer-api-release"), []);
    await byRelease.add(repo, null);
    const onBranch = new InstalledPlugins(pluginsIn("newer-api-branch"), []);
    await onBranch.add(repo, "main");

    releaseForNewerApi(repo, "2.0.0");
    for (const installed of [byRelease, onBranch]) {
      expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
      expect(await installed.updatesFound(null)).toEqual([]);
    }
  }, 60_000);

  test("an official plugin's pin that needs a newer Mirador is no news, and no other release stands in for it", async () => {
    const repo = builtCounterRepo("pinned-newer-repo");
    git(repo, "tag", "v1.0.0");
    const installed = new InstalledPlugins(pluginsIn("pinned-newer"), []);
    await installed.add(repo, null);
    release(repo, "1.1.0");
    releaseForNewerApi(repo, "2.0.0");
    const pin = { repo, release: "2.0.0", commit: git(repo, "rev-parse", "HEAD") };
    installed.followsPinsWith({ ofPlugin: () => pin, ofRepo: () => pin });
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
    expect(await installed.updatesFound(null)).toEqual([]);
    expect((await installed.list())[0]).toMatchObject({ version: "1.0.0" });
  }, 60_000);

  test("an update passes over the releases for a newer plugin API and brings the newest release this Mirador speaks", async () => {
    const repo = builtCounterRepo("supported-release-repo");
    git(repo, "tag", "v1.0.0");
    const plugins = pluginsIn("supported-release");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);
    const [listed] = await installed.list();

    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    release(repo, "1.1.0");
    const supported = { release: "1.1.0", commits: [{ commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Release 1.1.0" }, { commit: git(repo, "rev-parse", "--short", "HEAD~1"), subject: "Count by two" }], rollsBack: false };
    releaseForNewerApi(repo, "2.0.0");
    releaseForNewerApi(repo, "2.1.0");

    expect(await installed.news("counter")).toEqual(supported);
    expect(await installed.updatesFound(null)).toEqual([{ folder: "counter", title: "Counter", from: listed!.source.kind === "git" ? listed!.source.commit : "", ...supported, ready: false, heldBack: null }]);
    const offer = await installed.offerUpdate("counter");
    expect(offer).toMatchObject({ version: "1.1.0", release: "1.1.0" });
    installed.discard(offer.id);
    await installed.update("counter");
    expect((await installed.list())[0]).toMatchObject({ version: "1.1.0", source: { release: "1.1.0" } });
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe("document.body.textContent = 'Counting by two';\n");
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
  }, 60_000);

  test("reads the newer releases' plugin.json after one fetch, annotated tags too, and follows tags the repo moved without losing which release is installed", async () => {
    const repo = builtCounterRepo("one-fetch-repo");
    git(repo, "tag", "v1.0.0");
    const plugins = pluginsIn("one-fetch");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(repo, null);

    commit(repo, "src/view.js", "document.body.textContent = 'Counting by two';\n", "Count by two");
    release(repo, "1.1.0");
    git(repo, "tag", "--force", "--annotate", "v1.1.0", "--message", "Release 1.1.0");
    const supported = { release: "1.1.0", commits: [{ commit: git(repo, "rev-parse", "--short", "HEAD"), subject: "Release 1.1.0" }, { commit: git(repo, "rev-parse", "--short", "HEAD~1"), subject: "Count by two" }], rollsBack: false };
    ["2.0.0", "2.1.0", "2.2.0"].forEach((version) => releaseForNewerApi(repo, version));

    const trace = join(root, "one-fetch.trace");
    const fetchesOf = async (check: () => Promise<unknown>) => {
      writeFileSync(trace, "");
      const usersTrace = process.env.GIT_TRACE;
      process.env.GIT_TRACE = trace;
      try {
        await check();
      } finally {
        if (usersTrace === undefined) delete process.env.GIT_TRACE;
        else process.env.GIT_TRACE = usersTrace;
      }
      return readFileSync(trace, "utf8").split("\n").filter((line) => line.includes("built-in: git fetch")).length;
    };
    expect(await fetchesOf(async () => expect(await installed.news("counter")).toEqual(supported))).toBe(1);

    git(repo, "tag", "--force", "v1.0.0", "HEAD");
    git(repo, "tag", "--delete", "v2.2.0");
    expect(await installed.news("counter")).toEqual(supported);
    expect((await installed.list())[0], "the installed release is still the one its own tag names").toMatchObject({ source: { release: "1.0.0" } });
    expect(git(join(plugins, "counter"), "for-each-ref", "--format=%(refname:short)", "refs/mirador/releases/")).not.toContain("v2.2.0");
  });

  test("a release the catalog revoked is no news and is refused before its build, and a plugin at one lists why", async () => {
    const repo = builtCounterRepo("revoked-repo");
    git(repo, "tag", "v1.0.0");
    const plugins = pluginsIn("revoked");
    const installed = new InstalledPlugins(plugins, []);
    const revoked = new Map<string, string>();
    installed.refusesRevokedFrom({ revocationOf: (commit) => (commit === null ? null : (revoked.get(commit) ?? null)) });
    await installed.add(repo, null);
    expect((await installed.list())[0]?.revokedBecause).toBeNull();

    release(repo, "1.1.0");
    revoked.set(git(repo, "rev-parse", "HEAD"), "It sends your files away.");
    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
    expect(await installed.updatesFound(null)).toEqual([]);
    await expect(installed.offer(repo, "v1.1.0")).rejects.toMatchObject({ problem: { code: "plugin-release-revoked", reason: "It sends your files away." } });
    expect(leftInStaging(plugins), "the refused clone goes").toEqual([]);

    release(repo, "1.2.0");
    expect(await installed.news("counter"), "a newer release past the revoked one is news").toMatchObject({ release: "1.2.0" });

    revoked.set(git(repo, "rev-parse", "v1.0.0^{commit}"), "It counts your keystrokes.");
    expect((await installed.list())[0]?.revokedBecause).toBe("It counts your keystrokes.");
  });

  test("an official plugin at a revoked release is offered its older pin to roll back to; an older pin alone, or one revoked too, is no news", async () => {
    const repo = builtCounterRepo("roll-back-repo");
    git(repo, "tag", "v1.0.0");
    const firstRelease = { repo, release: "1.0.0", commit: git(repo, "rev-parse", "HEAD") };
    commit(repo, "src/view.js", "document.body.textContent = 'Counting your keystrokes';\n", "Count your keystrokes");
    release(repo, "1.1.0");
    const secondRelease = { repo, release: "1.1.0", commit: git(repo, "rev-parse", "HEAD") };
    const plugins = pluginsIn("roll-back");
    const installed = new InstalledPlugins(plugins, []);
    const revoked = new Map<string, string>();
    installed.refusesRevokedFrom({ revocationOf: (commit) => (commit === null ? null : (revoked.get(commit) ?? null)) });
    let pin = secondRelease;
    installed.followsPinsWith({ ofPlugin: () => pin, ofRepo: () => pin });
    await installed.add(repo, null);
    expect((await installed.list())[0]).toMatchObject({ version: "1.1.0" });

    pin = firstRelease;
    const noNews = { release: null, commits: [], rollsBack: false };
    expect(await installed.news("counter"), "an older pin alone").toEqual(noNews);

    revoked.set(secondRelease.commit, "It counts your keystrokes.");
    const rollBack = { release: "1.0.0", commits: [], rollsBack: true };
    expect(await installed.news("counter")).toEqual(rollBack);
    expect(await installed.updatesFound(null)).toEqual([{ folder: "counter", title: "Counter", from: git(repo, "rev-parse", "--short", secondRelease.commit), ...rollBack, ready: false, heldBack: null }]);

    revoked.set(firstRelease.commit, "It sends your files away.");
    expect(await installed.news("counter"), "a revoked pin").toEqual(noNews);
    revoked.delete(firstRelease.commit);

    const offer = await installed.offerUpdate("counter");
    expect(offer).toMatchObject({ version: "1.0.0", release: "1.0.0", commit: firstRelease.commit, replaces: { folder: "counter", commits: [] } });
    await installed.install(offer.id);
    expect((await installed.list())[0]).toMatchObject({ version: "1.0.0", source: { release: "1.0.0" }, revokedBecause: null });
    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe(counterViewAsCommitted());
    expect(await installed.news("counter")).toEqual(noNews);
  }, 60_000);

  test("a migrated official plugin heals its origin on check even with no new release, and clones from its canonical repo on install and update", async () => {
    const oldRepo = builtCounterRepo("moved-old-repo");
    git(oldRepo, "tag", "v1.0.0");
    const firstCommit = git(oldRepo, "rev-parse", "HEAD");
    const newRepo = join(root, "moved-new-repo");
    cpSync(oldRepo, newRepo, { recursive: true });
    const plugins = pluginsIn("moved-official");
    await new InstalledPlugins(plugins, []).add(oldRepo, null);
    const installed = new InstalledPlugins(plugins, []);

    let pin = { repo: newRepo, release: "1.0.0", commit: firstCommit };
    installed.followsPinsWith({
      ofPlugin: ({ name, remote }) => (name === "counter" && (remote === oldRepo || remote === newRepo) ? pin : null),
      ofRepo: (url) => (url === oldRepo || url === newRepo ? pin : null),
    });

    expect(await installed.news("counter")).toEqual({ release: null, commits: [], rollsBack: false });
    expect((await installed.list())[0]).toMatchObject({ waitsForRestart: false, source: { kind: "git", remote: newRepo } });

    // Point a fresh clone at oldRepo again and release 1.1.0 only in newRepo: offerUpdate clones canonical newRepo.
    git(join(plugins, "counter"), "remote", "set-url", "origin", oldRepo);
    commit(newRepo, "src/view.js", "document.body.textContent = 'Moved to new org';\n", "Move org");
    release(newRepo, "1.1.0");
    pin = { repo: newRepo, release: "1.1.0", commit: git(newRepo, "rev-parse", "HEAD") };
    const offer = await installed.offerUpdate("counter");
    expect(offer).toMatchObject({ release: "1.1.0", remote: newRepo, commit: pin.commit });
    await installed.install(offer.id);
    expect((await installed.list())[0]).toMatchObject({ version: "1.1.0", source: { kind: "git", remote: newRepo } });

    // Installing by pasting the former repo URL clones canonical newRepo at the pin.
    const fresh = new InstalledPlugins(pluginsIn("moved-fresh-install"), []);
    fresh.followsPinsWith({ ofPlugin: () => pin, ofRepo: (url) => (url === oldRepo ? pin : null) });
    const added = await fresh.offer(oldRepo, null);
    expect(added).toMatchObject({ release: "1.1.0", remote: newRepo, commit: pin.commit });
    fresh.discard(added.id);
  }, 60_000);

  test("loads no plugin the catalog revoked, and says why", async () => {
    const plugins = pluginsIn("revoked-load");
    cpSync(COUNTER, join(plugins, "counter"), { recursive: true });
    const counter = join(plugins, "counter");
    const loaded = await loadPlugins(plugins, (folder) => (folder === counter ? "It counts your keystrokes." : null));
    expect(loaded.apps).toEqual([]);
    expect(loaded.problems).toEqual([{ folder: counter, message: expect.stringContaining("It counts your keystrokes."), messageAbout: { code: "plugin-release-revoked", reason: "It counts your keystrokes." } }]);
  });

  test("refuses a release whose plugin.json gives another version, and a plugin without a version, which doesn't load either", async () => {
    const repo = builtCounterRepo("mistagged-repo");
    release(repo, "1.2.0", "v1.3.0");
    const plugins = pluginsIn("mistagged");
    const installed = new InstalledPlugins(plugins, []);
    await expect(installed.add(repo, null)).rejects.toThrow("Its tag v1.3.0 is release 1.3.0, but its plugin.json says version 1.2.0.");

    const manifest = join(repo, "plugin.json");
    const { version: _, ...unversioned } = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(manifest, JSON.stringify(unversioned));
    git(repo, "commit", "--quiet", "-am", "Forget the version");
    await expect(installed.add(repo, "main")).rejects.toThrow("The repo isn't a plugin Mirador can load: plugin.json needs a version, its release as x.y.z, such as 1.0.0.");
    expect(leftInStaging(plugins)).toEqual([]);

    cpSync(COUNTER, join(plugins, "copied"), { recursive: true });
    writeFileSync(join(plugins, "copied", "plugin.json"), JSON.stringify(unversioned));
    expect((await loadPlugins(plugins)).problems).toEqual([{ folder: join(plugins, "copied"), message: "plugin.json needs a version, its release as x.y.z, such as 1.0.0", messageAbout: { code: "plugin-needs-version" } }]);
  });

  test("a plugin's files install as committed where the user's git checks text out with CRLF, as Git for Windows does", async () => {
    const repo = builtCounterRepo("crlf-repo");
    const plugins = pluginsIn("crlf");
    const crlfConfig = join(root, "crlf.gitconfig");
    writeFileSync(crlfConfig, "[core]\n\tautocrlf = true\n");
    const usersConfig = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = crlfConfig;
    try {
      await new InstalledPlugins(plugins, []).add(repo, null);
    } finally {
      if (usersConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = usersConfig;
    }

    expect(readFileSync(join(plugins, "counter", "view.js"), "utf8")).toBe(counterViewAsCommitted());
  });

  test("only a plugin cloned from a git repo has updates", async () => {
    const plugins = pluginsIn("no-updates");
    cpSync(COUNTER, join(plugins, "copied"), { recursive: true });
    const installed = new InstalledPlugins(plugins, []);
    await expect(installed.news("copied")).rejects.toThrow("copied wasn't installed from a git repo, so there's nothing to update it from.");
    await expect(installed.update("elsewhere")).rejects.toThrow("No plugin is installed in elsewhere.");
  });

  test("removing a linked plugin removes the link and keeps its folder; removing a cloned one takes it out of the plugins folder", async () => {
    const plugins = pluginsIn("remove");
    const linkedFolder = join(root, "remove-linked-target");
    cpSync(COUNTER, linkedFolder, { recursive: true });
    writeFileSync(join(linkedFolder, "plugin.json"), JSON.stringify({ name: "linked-counter", title: "Linked counter", version: "1.0.0", api: 1, app: { host: "host.ts", view: "view.js" } }));
    symlinkSync(linkedFolder, join(plugins, "linked"));
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(builtCounterRepo("remove-repo"), null);

    expect(await installed.remove("counter")).toBe("counter");
    expect(await installed.remove("linked")).toBe("linked-counter");
    expect(readdirSync(plugins)).toEqual([]);
    expect(existsSync(join(linkedFolder, "plugin.json"))).toBe(true);
    expect(leftInStaging(plugins)).toHaveLength(1);
    new InstalledPlugins(plugins, []);
    expect(leftInStaging(plugins)).toEqual([]);
  });

  test("a list under way while a plugin is removed lists the plugins as they are once it is gone", async () => {
    const plugins = pluginsIn("list-while-removing");
    const installed = new InstalledPlugins(plugins, []);
    await installed.add(builtCounterRepo("list-while-removing-repo"), null);

    const listed = installed.list();
    await installed.remove("counter");
    expect(await listed).toEqual([]);
  });
});

describe("resolveGitBinary", () => {
  const realGit = "/Applications/Xcode.app/Contents/Developer/usr/bin/git";

  test("bypasses the macOS /usr/bin/git xcrun shim when xcrun finds the real binary", () => {
    expect(
      resolveGitBinary(undefined, {
        platform: "darwin",
        which: () => "/usr/bin/git",
        findWithXcrun: () => realGit,
        exists: (path) => path === realGit,
      }),
    ).toBe(realGit);
  });

  test("keeps git from PATH on other platforms, with a non-shim git, or when xcrun finds nothing usable", () => {
    expect(resolveGitBinary(undefined, { platform: "linux", which: () => "/usr/bin/git", findWithXcrun: () => realGit, exists: () => true })).toBe("git");
    expect(resolveGitBinary(undefined, { platform: "darwin", which: () => "/opt/homebrew/bin/git", findWithXcrun: () => realGit, exists: () => true })).toBe("git");
    expect(resolveGitBinary(undefined, { platform: "darwin", which: () => "/usr/bin/git", findWithXcrun: () => null, exists: () => true })).toBe("git");
    expect(resolveGitBinary(undefined, { platform: "darwin", which: () => "/usr/bin/git", findWithXcrun: () => realGit, exists: () => false })).toBe("git");
  });
});

describe("runPluginCommand", () => {
  test("reports a timeout only when its own deadline stops the command, not when a signal stops it early", async () => {
    const timedOut = await runPluginCommand([process.execPath, "-e", "await Bun.sleep(5000)"], root, process.env, 120);
    expect(timedOut.ok).toBe(false);
    expect(timedOut.output).toContain("(stopped after");

    if (process.platform !== "win32") {
      const signaled = await runPluginCommand([process.execPath, "-e", "process.kill(process.pid, 'SIGTERM')"], root, process.env, 60_000);
      expect(signaled.ok).toBe(false);
      expect(signaled.output).toContain("(stopped by SIGTERM)");
      expect(signaled.output).not.toContain("(stopped after");

      const exitedZeroOnTerm = await runPluginCommand(
        [process.execPath, "-e", "process.on('SIGTERM', () => { console.log('caught-sigterm'); process.exit(0); }); await Bun.sleep(10000)"],
        root,
        process.env,
        2_000,
      );
      expect(exitedZeroOnTerm.ok).toBe(false);
      expect(exitedZeroOnTerm.output).toContain("caught-sigterm");
      expect(exitedZeroOnTerm.output).toContain("(stopped after");
    }
  });
});
