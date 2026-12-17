import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdatableHarness } from "../shared/agent-updates.ts";
import { agentProgramOf, agentUpdateCommand, agentUpdateInTerminal } from "../host/acp/harnesses.ts";
import { AgentReleases, installedAgentVersion, versionSaidIn } from "../host/agent-updates.ts";
import { loadConfig } from "../host/config.ts";

/** `bun --version` prints a release version as the agents' programs do, on every system the tests run on. */
const program = process.execPath;
const installed = Bun.version;

const scratch = mkdtempSync(join(tmpdir(), "agent-updates-"));

let announced: unknown = {};
let requests = 0;
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => {
    requests += 1;
    return Response.json(announced);
  },
});
const feedUrl = `http://127.0.0.1:${feed.port}/latest`;
afterAll(() => {
  feed.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

/** A feed announcing `body` for `harness`, as a fresh cache hears it. */
const releasesAnnouncing = (harness: UpdatableHarness, body: unknown, now = Date.now) => {
  announced = body;
  requests = 0;
  return new AgentReleases({ [harness]: feedUrl }, now);
};

describe("an agent program's version", () => {
  test("is the first release version it says, however each agent says it", () => {
    expect(versionSaidIn("2.1.335 (Claude Code)")).toBe("2.1.335");
    expect(versionSaidIn("codex-cli 0.170.0")).toBe("0.170.0");
    expect(versionSaidIn("opencode v2.4.3")).toBe("2.4.3");
    expect(versionSaidIn("1.10.0\n")).toBe("1.10.0");
    expect(versionSaidIn("1.5.31")).toBe("1.5.31");
    expect(versionSaidIn("v2.5.1")).toBe("2.5.1");
    expect(versionSaidIn("0.159.0-alpha.12")).toBe("0.159.0-alpha.12");
  });

  test("is none where nothing it says is a release version", () => {
    expect(versionSaidIn("soon")).toBeNull();
    expect(versionSaidIn("1.2.3.4")).toBeNull();
    expect(versionSaidIn("")).toBeNull();
    expect(versionSaidIn(undefined)).toBeNull();
    expect(versionSaidIn(3)).toBeNull();
  });

  test("is asked of the program itself, and is none where it can't run", async () => {
    expect(await installedAgentVersion("codex", program, {})).toBe(installed);
    expect(await installedAgentVersion("claude", program, {})).toBe(installed);
    expect(await installedAgentVersion("codex", join(scratch, "no-such-codex"), {})).toBeNull();
  });
});

describe("an agent's newest release", () => {
  test("is read where each agent's feed puts it", async () => {
    expect(await releasesAnnouncing("claude", { version: "2.1.345" }).latest("claude")).toBe("2.1.345");
    expect(await releasesAnnouncing("codex", { version: "0.177.4" }).latest("codex")).toBe("0.177.4");
    expect(await releasesAnnouncing("opencode", { tag_name: "v2.5.1" }).latest("opencode")).toBe("2.5.1");
    expect(await releasesAnnouncing("pi", { version: "1.10.0", packageName: "@earendil-works/pi-coding-agent" }).latest("pi")).toBe("1.10.0");
    expect(await releasesAnnouncing("antigravity", { latest: { cli: { version: "1.5.30" }, hub: { version: "2.41.0" } } }).latest("antigravity")).toBe("1.5.30");
  });

  test("is none for an agent whose feed is off", async () => {
    expect(await new AgentReleases({}).latest("codex")).toBeNull();
  });

  test("is kept for hours once heard, and asked again sooner when the feed did not say", async () => {
    let now = 1_000_000;
    const releases = releasesAnnouncing("codex", { version: "9.0.0" }, () => now);
    await releases.latest("codex");
    now += 5 * 60 * 60_000;
    expect(await releases.latest("codex")).toBe("9.0.0");
    expect(requests).toBe(1);

    const unanswered = releasesAnnouncing("codex", { note: "no version" }, () => now);
    expect(await unanswered.latest("codex")).toBeNull();
    now += 5 * 60_000;
    await unanswered.latest("codex");
    expect(requests).toBe(1);
    now += 10 * 60_000;
    await unanswered.latest("codex");
    expect(requests).toBe(2);
  });

  test("is asked once while two ask at the same time", async () => {
    const releases = releasesAnnouncing("pi", { version: "9.0.0" });
    expect(await Promise.all([releases.latest("pi"), releases.latest("pi")])).toEqual(["9.0.0", "9.0.0"]);
    expect(requests).toBe(1);
  });
});

describe("a newer agent", () => {
  test("is the release announced when it is newer than the one the program says it is", async () => {
    expect(await releasesAnnouncing("codex", { version: "999.0.0" }).newer("codex", program, {})).toEqual({ installed, latest: "999.0.0" });
    expect(await releasesAnnouncing("opencode", { tag_name: "v999.1.0" }).newer("opencode", program, {})).toEqual({ installed, latest: "999.1.0" });
  });

  test("is none when the program is as new or newer than the feed says", async () => {
    expect(await releasesAnnouncing("codex", { version: installed }).newer("codex", program, {})).toBeNull();
    expect(await releasesAnnouncing("antigravity", { latest: { cli: { version: "0.0.1" } } }).newer("antigravity", program, {})).toBeNull();
  });

  test("is none when either version can't be told, and a program that isn't there costs no request", async () => {
    expect(await releasesAnnouncing("pi", { version: "soon" }).newer("pi", program, {})).toBeNull();
    expect(await new AgentReleases({ pi: "http://127.0.0.1:9/latest" }).newer("pi", program, {})).toBeNull();
    const releases = releasesAnnouncing("pi", { version: "999.0.0" });
    expect(await releases.newer("pi", join(scratch, "no-such-pi"), {})).toBeNull();
    expect(requests).toBe(0);
  });

  test("is not asked for where the agent keeps its own update check offline", async () => {
    const offline: [UpdatableHarness, string][] = [
      ["pi", "PI_OFFLINE"],
      ["pi", "PI_SKIP_VERSION_CHECK"],
      ["claude", "DISABLE_AUTOUPDATER"],
      ["claude", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"],
      ["opencode", "OPENCODE_DISABLE_AUTOUPDATE"],
    ];
    for (const [harness, variable] of offline) {
      const releases = releasesAnnouncing(harness, { version: "999.0.0", tag_name: "v999.0.0" });
      expect(await releases.newer(harness, program, { [variable]: "1" })).toBeNull();
      expect(await releases.newerThan(harness, installed, { [variable]: "1" })).toBeNull();
      expect(requests).toBe(0);
    }
  });
});

describe("an agent's updater", () => {
  test("is the program's own update command; opencode's is upgrade, and Claude Code as a script runs on Bun", () => {
    expect(agentUpdateCommand("codex", "/bin/codex")).toEqual(["/bin/codex", "update"]);
    expect(agentUpdateCommand("opencode", "/bin/opencode")).toEqual(["/bin/opencode", "upgrade"]);
    expect(agentUpdateCommand("pi", "/bin/pi")).toEqual(["/bin/pi", "update"]);
    expect(agentUpdateCommand("antigravity", "/bin/agy")).toEqual(["/bin/agy", "update"]);
    expect(agentUpdateCommand("claude", "/bin/claude")).toEqual(["/bin/claude", "update"]);
    expect(agentUpdateCommand("claude", "/npm/claude-code/cli.js")).toEqual([process.execPath, "/npm/claude-code/cli.js", "update"]);
  });

  test.skipIf(process.platform === "win32")("runs in a terminal through the shell and exits with the updater's status", async () => {
    const updater = join(scratch, "failing updater");
    writeFileSync(updater, '#!/bin/sh\necho "updating with $1"\nexit 3\n');
    chmodSync(updater, 0o755);
    const command = agentUpdateInTerminal("codex", updater, { kind: "posix", program: "/bin/sh" });
    const run = Bun.spawn(command, { stdout: "pipe" });
    expect(await run.exited).toBe(3);
    expect(await new Response(run.stdout).text()).toBe("updating with update\n");
  });

  test("runs through PowerShell where that is the shell, which then exits with the updater's status", () => {
    const command = agentUpdateInTerminal("opencode", "C:\\npm\\opencode.cmd", { kind: "powershell", program: "pwsh.exe" });
    expect(command.slice(0, 4)).toEqual(["pwsh.exe", "-NoLogo", "-NoProfile", "-Command"]);
    expect(command[4]).toBe("& 'C:\\npm\\opencode.cmd' 'upgrade'\nexit $LASTEXITCODE");
  });

  test("updates the program the agent runs: opencode's agent process itself, the others' from their environment", () => {
    const environment = { CLAUDE_CODE_EXECUTABLE: "/c", CODEX_PATH: "/x", PI_ACP_PI_COMMAND: "/p", AGY_PATH: "/a", COPILOT_PATH: "/g" };
    expect(agentProgramOf({ id: "claude", command: ["bun", "acp.js"], environment })).toBe("/c");
    expect(agentProgramOf({ id: "codex", command: ["bun", "acp.js"], environment })).toBe("/x");
    expect(agentProgramOf({ id: "pi", command: ["bun", "acp.js"], environment })).toBe("/p");
    expect(agentProgramOf({ id: "antigravity", command: ["/a", "acp"], environment })).toBe("/a");
    expect(agentProgramOf({ id: "opencode", command: ["/o", "acp"], environment })).toBe("/o");
    expect(agentProgramOf({ id: "codex", command: [], environment: {} })).toBeNull();
  });
});

describe("the feeds Mirador asks", () => {
  const configWith = (environment: Record<string, string>) => loadConfig({ MIRADOR_DATA_DIR: join(scratch, `data-${crypto.randomUUID()}`), ...environment });

  test("are each agent's own updater's by default", () => {
    expect(configWith({}).agentReleaseFeeds).toEqual({
      claude: "https://registry.npmjs.org/@anthropic-ai/claude-code/stable",
      codex: "https://registry.npmjs.org/@openai/codex/latest",
      opencode: "https://api.github.com/repos/anomalyco/opencode/releases/latest",
      pi: "https://pi.dev/api/latest-version",
      antigravity: "https://antigravity.google/api/releases.json",
    });
  });

  test("are none with MIRADOR_AGENT_RELEASES=off, save one an agent's own variable gives", () => {
    expect(configWith({ MIRADOR_AGENT_RELEASES: "off" }).agentReleaseFeeds).toEqual({});
    expect(configWith({ MIRADOR_AGENT_RELEASES: "off", MIRADOR_PI_RELEASE_URL: feedUrl }).agentReleaseFeeds).toEqual({ pi: feedUrl });
    expect(Object.keys(configWith({ MIRADOR_CODEX_RELEASE_URL: "off" }).agentReleaseFeeds)).toEqual(["claude", "opencode", "pi", "antigravity"]);
  });
});
