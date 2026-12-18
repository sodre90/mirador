import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentProgramsOf } from "../host/agent-programs.ts";
import { AgentReleases } from "../host/agent-updates.ts";
import type { HarnessId, Profile } from "../shared/model.ts";

const scratch = mkdtempSync(join(tmpdir(), "agent-programs-"));
const feed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ version: "9.9.9" }) });
afterAll(() => {
  feed.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

function programSaying(name: string, version: string) {
  const path = join(scratch, name);
  writeFileSync(path, `#!/bin/sh\necho '${version}'\n`);
  chmodSync(path, 0o755);
  return path;
}

const profileOf = (id: string, harness: HarnessId, environment: string): Profile => ({
  id,
  name: id,
  harness,
  environment,
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
});

const codex = programSaying("codex", "codex-cli 0.170.0");
const otherCodex = programSaying("other-codex", "codex-cli 0.150.0");
const pi = programSaying("pi", "1.10.0");
const claude = programSaying("claude", "2.1.335 (Claude Code)");

test.skipIf(process.platform === "win32")("each program the profiles run is listed once, in the agents' order, at its version and with the newer release out", async () => {
  const profiles = [
    profileOf("pi profile", "pi", `PI_ACP_PI_COMMAND=${pi}`),
    profileOf("work codex", "codex", `CODEX_PATH=${codex}`),
    profileOf("home codex", "codex", `CODEX_PATH=${codex}`),
    profileOf("old codex", "codex", `CODEX_PATH=${otherCodex}`),
    profileOf("copilot", "copilot", `COPILOT_PATH=${codex}`),
    profileOf("deepseek", "deepseek", `DSH_PATH=${codex}`),
    profileOf("claude profile", "claude", `CLAUDE_CODE_EXECUTABLE=${claude}`),
    profileOf("vibe profile", "vibe", "VIBE_ACP_PATH=/opt/vibe-acp"),
  ];
  const releases = new AgentReleases({ codex: `http://127.0.0.1:${feed.port}/codex` });

  expect(await agentProgramsOf(profiles, "", releases)).toEqual([
    { harness: "claude", program: claude, version: "2.1.335", newer: null, profileId: "claude profile" },
    { harness: "codex", program: codex, version: "0.170.0", newer: "9.9.9", profileId: "work codex" },
    { harness: "codex", program: otherCodex, version: "0.150.0", newer: "9.9.9", profileId: "old codex" },
    { harness: "pi", program: pi, version: "1.10.0", newer: null, profileId: "pi profile" },
  ]);
});

test.skipIf(process.platform === "win32")("a profile whose agent can't be found, or whose program can't tell its version, is listed as far as it can be", async () => {
  const silent = join(scratch, "silent-codex");
  writeFileSync(silent, "#!/bin/sh\nexit 1\n");
  chmodSync(silent, 0o755);
  const profiles = [profileOf("broken", "pi", "NOT A VARIABLE LINE"), profileOf("silent", "codex", `CODEX_PATH=${silent}`)];

  expect(await agentProgramsOf(profiles, "", new AgentReleases({}))).toEqual([{ harness: "codex", program: silent, version: null, newer: null, profileId: "silent" }]);
});
