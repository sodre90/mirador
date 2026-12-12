import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { getAvailableModels, resolveModelPreference } from "@agentclientprotocol/claude-agent-acp/dist/session-model.js";
import { removeOnceFree } from "./remove-once-free.ts";

setDefaultTimeout(30_000);

const ADAPTER = join(import.meta.dir, "../node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const scratch = mkdtempSync(join(tmpdir(), "claude-agent-acp-model-override-"));
const started: Bun.Subprocess[] = [];
afterEach(() => started.splice(0).forEach((adapter) => adapter.kill()));
afterAll(() => removeOnceFree(scratch));

const OLD_OPUS_PICKER = [
  { value: "default", displayName: "Default (recommended)", description: "Opus 4.8 · Best for everyday, complex tasks", resolvedModel: "claude-opus-4-8" },
  { value: "opus", displayName: "Opus", description: "Opus 4.8 · Best for everyday, complex tasks", resolvedModel: "claude-opus-4-8" },
  { value: "sonnet", displayName: "Sonnet", description: "Sonnet 4.8", resolvedModel: "claude-sonnet-4-8" },
];

const UNVERSIONED_GATEWAY_PICKER = [
  { value: "default", displayName: "Default (recommended)", description: "Use the default model (currently claude-opus[1m])", resolvedModel: "claude-opus[1m]" },
  { value: "opus[1m]", displayName: "Opus (1M context)", description: "Opus with 1M context · Best for everyday, complex tasks", resolvedModel: "claude-opus[1m]" },
  { value: "fable", displayName: "Fable", description: "Fable 5.2", resolvedModel: "claude-fable-5-2" },
];

const STOCK_NEW_PICKER = [
  { value: "default", displayName: "Default (recommended)", description: "Opus 5.5 · Best for everyday, complex tasks", resolvedModel: "claude-opus-5-5" },
  { value: "opus", displayName: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks", resolvedModel: "claude-opus-5-5" },
  { value: "sonnet", displayName: "Sonnet", description: "Sonnet 5.5", resolvedModel: "claude-sonnet-5-5" },
];

const silentLogger = { log() {}, error() {} };

describe("resolveModelPreference version compatibility", () => {
  test("checks candidate.resolvedModel even when displayName and description omit the version", () => {
    const terse = [{ value: "opus", displayName: "Opus", description: "Best for complex tasks", resolvedModel: "claude-opus-4-8" }];
    expect(resolveModelPreference(terse, "claude-opus-5-5[1m]")).toBeNull();
    expect(resolveModelPreference(terse, "claude-opus-4-8[1m]")?.value).toBe("opus");
  });

  test("refuses to fuzzy-match a versioned preference onto an unversioned gateway row", () => {
    expect(resolveModelPreference(UNVERSIONED_GATEWAY_PICKER, "claude-opus-5-5[1m]")).toBeNull();
    expect(resolveModelPreference(UNVERSIONED_GATEWAY_PICKER, "claude-opus-5-5")).toBeNull();
    expect(resolveModelPreference(UNVERSIONED_GATEWAY_PICKER, "opus[1m]")?.value).toBe("opus[1m]");
    expect(resolveModelPreference(UNVERSIONED_GATEWAY_PICKER, "opus")?.value).toBe("opus[1m]");
    expect(resolveModelPreference(UNVERSIONED_GATEWAY_PICKER, "claude-opus[1m]")?.value).toBe("opus[1m]");
  });

  test("still matches versioned preferences when the picker row has the matching version", () => {
    expect(resolveModelPreference(STOCK_NEW_PICKER, "claude-opus-5-5[1m]")?.value).toBe("opus");
    expect(resolveModelPreference(STOCK_NEW_PICKER, "claude-opus-5-5")?.value).toBe("opus");
    expect(resolveModelPreference(OLD_OPUS_PICKER, "claude-opus-5-5[1m]")).toBeNull();
  });
});

describe("getAvailableModels with unlisted settings.model", () => {
  // The adapter prefers ANTHROPIC_MODEL over any settings, and Claude Code sets it in its agents' shells, where these tests run too
  const inheritedModel = process.env.ANTHROPIC_MODEL;
  beforeAll(() => {
    delete process.env.ANTHROPIC_MODEL;
  });
  afterAll(() => {
    if (inheritedModel !== undefined) process.env.ANTHROPIC_MODEL = inheritedModel;
  });

  type GetAvailableModels = (
    query: { setModel(model: string): Promise<void> },
    models: typeof OLD_OPUS_PICKER,
    sdkModels: typeof OLD_OPUS_PICKER,
    settingsManager: { getSettings(): Record<string, unknown>; getEffectiveModel?(override?: Record<string, unknown>): unknown },
    logger: typeof silentLogger,
    isResumedSession: boolean,
    sessionId: string,
    resumedModelHint?: string,
    narrowedByGateway?: boolean,
    cliSettings?: Record<string, unknown>,
    configuredSettings?: Record<string, unknown>,
  ) => Promise<{ availableModels: { modelId: string }[]; currentModelId: string }>;
  const runGetAvailableModels = getAvailableModels as unknown as GetAvailableModels;

  test("passes an unlisted settings.model through instead of dropping it or rewriting it to an unversioned alias", async () => {
    for (const picker of [OLD_OPUS_PICKER, UNVERSIONED_GATEWAY_PICKER]) {
      const switched: string[] = [];
      const result = await runGetAvailableModels(
        { setModel: async (model) => void switched.push(model) },
        picker,
        picker,
        { getSettings: () => ({ model: "claude-opus-5-5[1m]" }) },
        silentLogger,
        false,
        "s1",
      );
      expect(switched).toEqual(["claude-opus-5-5[1m]"]);
      expect(result.currentModelId).toBe("claude-opus-5-5[1m]");
    }
  });

  test("falls back to default without throwing when Claude Code refuses an unlisted settings.model on a fresh session", async () => {
    const result = await runGetAvailableModels(
      { setModel: async () => { throw new Error("Model not found"); } },
      OLD_OPUS_PICKER,
      OLD_OPUS_PICKER,
      { getSettings: () => ({ model: "claude-unknown-9-9" }) },
      silentLogger,
      false,
      "s1",
    );
    expect(result.currentModelId).toBe("default");
  });

  test("reads inline configuredSettings.model when file settings were excluded", async () => {
    const switched: string[] = [];
    const result = await runGetAvailableModels(
      { setModel: async (model) => void switched.push(model) },
      UNVERSIONED_GATEWAY_PICKER,
      UNVERSIONED_GATEWAY_PICKER,
      { getSettings: () => ({}), getEffectiveModel: (override) => override?.model },
      silentLogger,
      false,
      "s1",
      undefined,
      false,
      undefined,
      { model: "claude-opus-5-5[1m]" },
    );
    expect(switched).toEqual(["claude-opus-5-5[1m]"]);
    expect(result.currentModelId).toBe("claude-opus-5-5[1m]");
  });

  test("does not pass unlisted settings.model through when narrowedByGateway is true", async () => {
    const switched: string[] = [];
    const result = await runGetAvailableModels(
      { setModel: async (model) => void switched.push(model) },
      OLD_OPUS_PICKER,
      OLD_OPUS_PICKER,
      { getSettings: () => ({ model: "claude-opus-5-5[1m]" }) },
      silentLogger,
      false,
      "s1",
      undefined,
      true,
    );
    expect(switched).toEqual([]);
    expect(result.currentModelId).toBe("default");
  });
});

interface AdapterSessionResult {
  sessionId: string;
  configOptions: SessionConfigOption[];
  setModels: string[];
  setOption: (configId: string, value: string) => Promise<SessionConfigOption[]>;
}

/** Spawns the patched claude-agent-acp against a stub Claude Code binary that advertises `picker` and records every `set_model`. */
async function openAdapterSession({
  picker,
  userSettings,
  sessionMeta,
}: {
  picker: typeof OLD_OPUS_PICKER;
  userSettings?: Record<string, unknown>;
  sessionMeta?: Record<string, unknown>;
}): Promise<AdapterSessionResult> {
  const dir = join(scratch, `run-${crypto.randomUUID()}`);
  const configDir = join(dir, "config");
  const cwd = join(dir, "cwd");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  if (userSettings) writeFileSync(join(configDir, "settings.json"), JSON.stringify(userSettings));

  const setModelLog = join(dir, "set-model.json");
  const claude = join(dir, "claude.js");
  writeFileSync(
    claude,
    `
    import { appendFileSync } from "node:fs";
    if (process.argv.includes("--version")) { console.log("2.1.322 (Claude Code)"); process.exit(0); }
    const models = ${JSON.stringify(picker)};
    const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
    let rest = "";
    for await (const chunk of process.stdin) {
      rest += chunk;
      const lines = rest.split("\\n");
      rest = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.type !== "control_request") continue;
        if (message.request.subtype === "set_model") {
          appendFileSync(${JSON.stringify(setModelLog)}, JSON.stringify(message.request.model) + "\\n");
        }
        const response = message.request.subtype === "initialize"
          ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models, account: {}, settings_applied: true, mcp_servers_applied: true }
          : {};
        send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
      }
    }
    `,
  );

  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  delete env.ANTHROPIC_MODEL;
  env.CLAUDE_CODE_EXECUTABLE = claude;
  env.CLAUDE_CONFIG_DIR = configDir;
  env.ANTHROPIC_API_KEY = "sk-ant-none";

  const adapter = Bun.spawn([process.execPath, ADAPTER], { env, cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  started.push(adapter);

  let nextId = 0;
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (err: Error) => void }>();
  const reader = (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of adapter.stdout) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines.filter(Boolean)) {
        const msg = JSON.parse(line) as { id?: number; method?: string; result?: unknown; error?: unknown };
        if (msg.id !== undefined && !msg.method) {
          const entry = pending.get(msg.id);
          if (!entry) continue;
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      }
    }
  })();
  void reader;

  const call = <T>(method: string, params: object): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: resolve as (r: unknown) => void, reject });
      adapter.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      void adapter.stdin.flush();
    });

  const readSetModels = async () => {
    const file = Bun.file(setModelLog);
    if (!(await file.exists())) return [];
    return (await file.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line) as string);
  };

  await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const created = await call<{ sessionId: string; configOptions: SessionConfigOption[] }>("session/new", {
    cwd,
    mcpServers: [],
    ...(sessionMeta && { _meta: sessionMeta }),
  });

  return {
    sessionId: created.sessionId,
    configOptions: created.configOptions,
    setModels: await readSetModels(),
    setOption: async (configId, value) => {
      const updated = await call<{ configOptions: SessionConfigOption[] }>("session/set_config_option", {
        sessionId: created.sessionId,
        configId,
        value,
      });
      return updated.configOptions;
    },
  };
}

const modelOptionOf = (options: SessionConfigOption[]) => options.find((o) => o.id === "model");

describe("patched claude-agent-acp end-to-end model & settingSources handling", () => {
  test("respects _meta.claudeCode.options.settingSources: [] by ignoring ~/.claude/settings.json", async () => {
    const session = await openAdapterSession({
      picker: UNVERSIONED_GATEWAY_PICKER,
      userSettings: { model: "claude-opus-5-5[1m]" },
      sessionMeta: { claudeCode: { options: { settingSources: [] } } },
    });
    expect(session.setModels).toEqual([]);
    expect(modelOptionOf(session.configOptions)?.currentValue).toBe("default");
  });

  test("applies inline settings.model with settingSources: [] on both an Opus 4.8 picker and an unversioned gateway picker", async () => {
    for (const picker of [OLD_OPUS_PICKER, UNVERSIONED_GATEWAY_PICKER]) {
      const session = await openAdapterSession({
        picker,
        userSettings: { model: "claude-haiku-4-5" },
        sessionMeta: { claudeCode: { options: { settingSources: [], settings: { model: "claude-opus-5-5[1m]" } } } },
      });
      expect(session.setModels).toEqual(["claude-opus-5-5[1m]"]);
      const model = modelOptionOf(session.configOptions);
      expect(model?.currentValue).toBe("claude-opus-5-5[1m]");
      expect(model?.type === "select" && model.options.some((o) => "value" in o && o.value === "claude-opus-5-5[1m]")).toBe(true);
    }
  });

  test("preserves an explicit versioned model via session/set_config_option instead of collapsing it to an unversioned opus row", async () => {
    const session = await openAdapterSession({
      picker: UNVERSIONED_GATEWAY_PICKER,
    });
    const updated = await session.setOption("model", "claude-opus-5-5[1m]");
    expect(modelOptionOf(updated)?.currentValue).toBe("claude-opus-5-5[1m]");
  });
});
