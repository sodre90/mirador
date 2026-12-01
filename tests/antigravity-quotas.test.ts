import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AntigravityQuotaReader,
  antigravityAccountFromLog,
  antigravityQuotasFrom,
  antigravityUsageFrom,
  quotasForAntigravityModel,
  readAntigravityQuotas,
} from "../host/antigravity-quotas.ts";

const sampleUsageJson = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-01T21:20:54Z\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Orchestrator (Neon), Gemini 3.8 Flash",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.88, reset_time: "2026-12-01T21:20:54Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.63, reset_time: "2026-11-25T02:20:54Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B",
          buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
          ],
        },
      ],
    },
  },
});

describe("antigravityQuotasFrom", () => {
  test("parses model groups, converts remaining_fraction to usedPercent, and turns epoch-zero resets into null", () => {
    const groups = antigravityQuotasFrom(sampleUsageJson);
    expect(groups).toHaveLength(2);
    expect(groups![0]).toEqual({
      name: "Gemini Models",
      models: ["Gemini 4 Neon", "Gemini 4 Carbon", "Orchestrator (Neon)", "Gemini 3.8 Flash"],
      quotas: {
        fiveHour: { usedPercent: expect.closeTo(37, 6), resetsAt: Date.parse("2026-11-25T02:20:54Z") },
        sevenDay: { usedPercent: expect.closeTo(12, 6), resetsAt: Date.parse("2026-12-01T21:20:54Z") },
      },
    });
    expect(groups![1]).toEqual({
      name: "Claude and GPT models",
      models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "GPT-OSS 120B"],
      quotas: {
        fiveHour: { usedPercent: 0, resetsAt: null },
        sevenDay: { usedPercent: 0, resetsAt: null },
      },
    });
  });

  test("returns an empty array for a successful response with no quota groups (such as an LLM gateway)", () => {
    expect(antigravityQuotasFrom(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }))).toEqual([]);
  });

  test("returns null for non-JSON or unsuccessful output", () => {
    expect(antigravityQuotasFrom("not json")).toBeNull();
    expect(antigravityQuotasFrom(JSON.stringify({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }))).toBeNull();
  });
});

describe("antigravityAccountFromLog and antigravityUsageFrom", () => {
  test("extracts the signed-in account email from applyAuthResult or falls back to the OAuth line", () => {
    const consumerLog = [
      "I1201 15:45:30.731916       1 server_oauth.go:221] applyAuthResult: email=alice@example.com, authMethod=consumer, quotaProject=",
      "I1201 15:45:30.731925       1 server_oauth.go:226] OAuth: authenticated successfully as alice@example.com",
    ].join("\n");
    expect(antigravityAccountFromLog(consumerLog)).toBe("alice@example.com");

    const oauthOnlyLog = "I1201 15:45:30.731925       1 server_oauth.go:226] OAuth: authenticated successfully as bob@example.com\n";
    expect(antigravityAccountFromLog(oauthOnlyLog)).toBe("bob@example.com");

    const switchedLog = [
      "I1201 15:45:30.731916       1 server_oauth.go:221] applyAuthResult: email=old@example.com, authMethod=consumer, quotaProject=",
      "I1201 15:45:31.000000       1 server_oauth.go:221] applyAuthResult: email=new@example.com, authMethod=enterprise, quotaProject=p",
    ].join("\n");
    expect(antigravityAccountFromLog(switchedLog)).toBe("new@example.com");
  });

  test("returns null when gateway or unauthenticated auth logs an empty email", () => {
    const gatewayLog = [
      "I1201 15:47:47.229310       1 server_oauth.go:221] applyAuthResult: email=, authMethod=gateway, quotaProject=",
      "I1201 15:47:47.229315       1 server_oauth.go:226] OAuth: authenticated successfully as ",
    ].join("\n");
    expect(antigravityAccountFromLog(gatewayLog)).toBeNull();
    expect(antigravityAccountFromLog("")).toBeNull();
  });

  test("prefers an explicit account or email field in JSON over the log and preserves account even without quota groups", () => {
    const log = "I1201 15:45:30.731916 1 server_oauth.go:221] applyAuthResult: email=from-log@example.com, authMethod=consumer, quotaProject=\n";
    const fromLog = antigravityUsageFrom(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }), log);
    expect(fromLog).toEqual({ groups: [], account: "from-log@example.com" });

    const fromJson = antigravityUsageFrom(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { account: "from-json@example.com", groups: [] } } }), log);
    expect(fromJson).toEqual({ groups: [], account: "from-json@example.com" });
  });
});

describe("quotasForAntigravityModel", () => {
  const groups = antigravityQuotasFrom(sampleUsageJson)!;

  test("picks the group matching the conversation's chosen model name, with or without an effort suffix", () => {
    expect(quotasForAntigravityModel(groups, { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" })).toEqual(groups[0]!.quotas);
    expect(quotasForAntigravityModel(groups, { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" })).toEqual(groups[0]!.quotas);
    expect(quotasForAntigravityModel(groups, { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" })).toEqual(groups[1]!.quotas);
    expect(quotasForAntigravityModel(groups, { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" })).toEqual(groups[1]!.quotas);
  });

  test("falls back to model family keywords and then the first group", () => {
    expect(quotasForAntigravityModel(groups, { id: "claude-future-high", name: "Claude Future (High)" })).toEqual(groups[1]!.quotas);
    expect(quotasForAntigravityModel(groups, { id: "gemini-future", name: "Gemini Future" })).toEqual(groups[0]!.quotas);
    expect(quotasForAntigravityModel(groups, null)).toEqual(groups[0]!.quotas);
  });
});

describe("AntigravityQuotaReader", () => {
  const usage = { groups: antigravityQuotasFrom(sampleUsageJson)!, account: "alice@example.com" };

  test("coalesces concurrent refreshes per profile and re-runs once when forced mid-flight", async () => {
    let clock = 10_000;
    const updates: Array<{ profileId: string | null; conversations: string[]; account: string | null }> = [];
    const reader = new AntigravityQuotaReader((profileId, reported, conversations) => updates.push({ profileId, conversations, account: reported.account }), () => clock);

    let resolves: Array<() => void> = [];
    let calls = 0;
    const load = () =>
      new Promise<typeof usage>((resolve) => {
        calls += 1;
        resolves.push(() => resolve(usage));
      });

    reader.refresh("p1", "c1", load);
    reader.refresh("p1", "c2", load);
    expect(calls).toBe(1);

    reader.refresh("p1", "c2", load, { force: true });
    expect(calls).toBe(1);

    resolves.shift()!();
    await Bun.sleep(0);
    expect(updates).toEqual([{ profileId: "p1", conversations: ["c1", "c2"], account: "alice@example.com" }]);
    expect(calls).toBe(2);

    resolves.shift()!();
    await Bun.sleep(0);
    expect(updates).toHaveLength(2);

    // Within the 60s refresh interval, non-forced refreshes do not spawn again.
    clock += 30_000;
    reader.refresh("p1", "c1", load);
    expect(calls).toBe(2);

    // Past the 60s interval, a non-forced refresh runs again.
    clock += 31_000;
    reader.refresh("p1", "c1", load);
    expect(calls).toBe(3);
    reader.stopAll();
  });

  test("backs off for 5 minutes after an empty response unless forced", async () => {
    let clock = 10_000;
    const reader = new AntigravityQuotaReader(() => {}, () => clock);
    let calls = 0;
    const load = async () => {
      calls += 1;
      return { groups: [], account: null };
    };

    reader.refresh("p1", "c1", load);
    await Bun.sleep(0);
    expect(calls).toBe(1);

    clock += 60_000;
    reader.refresh("p1", "c1", load);
    await Bun.sleep(0);
    expect(calls).toBe(1);

    clock += 4 * 60_000;
    reader.refresh("p1", "c1", load);
    await Bun.sleep(0);
    expect(calls).toBe(2);
    reader.stopAll();
  });
});

if (process.platform !== "win32") {
  test("readAntigravityQuotas runs agy with -p /usage --output-format json --log-file, reads the account, and deletes the temp log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mirador-agy-quotas-"));
    const recordedLogPath = join(dir, "log-path.txt");
    try {
      const fakeAgy = join(dir, "agy");
      writeFileSync(
        fakeAgy,
        [
          "#!/bin/sh",
          'if [ "$1" = "-p" ] && [ "$2" = "/usage" ] && [ "$3" = "--output-format" ] && [ "$4" = "json" ] && [ "$5" = "--log-file" ] && [ -n "$6" ]; then',
          `  printf '%s' "$6" > '${recordedLogPath}'`,
          `  printf 'I1201 15:45:30.731916 1 server_oauth.go:221] applyAuthResult: email=alice@example.com, authMethod=consumer, quotaProject=\\n' > "$6"`,
          `  printf '%s' '${sampleUsageJson.replace(/'/g, "'\\''")}'`,
          "else",
          "  exit 1",
          "fi",
          "",
        ].join("\n"),
      );
      chmodSync(fakeAgy, 0o755);
      const result = await readAntigravityQuotas(fakeAgy, process.env as Record<string, string>);
      expect(result?.groups).toHaveLength(2);
      expect(result?.groups[0]!.name).toBe("Gemini Models");
      expect(result?.account).toBe("alice@example.com");
      const usedLogPath = readFileSync(recordedLogPath, "utf8");
      expect(existsSync(usedLogPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
