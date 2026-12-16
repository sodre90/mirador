import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravitySandboxSetupOf, GEMINI_API } from "../host/sandbox/antigravity-setup.ts";
import { codexConfigTomlInVm, codexSandboxSetupOf, OPENAI_API } from "../host/sandbox/codex-setup.ts";
import { copilotSandboxSetupOf } from "../host/sandbox/copilot-setup.ts";
import {
  AGY_IN_VM,
  CODEX_IN_VM,
  environmentInVm,
  KEY_PLACEHOLDER,
  OPENCODE_CANVAS_PLUGIN_IN_VM,
} from "../host/sandbox/agent-environment.ts";
import { proxiedModelRequest, routeByKey, secretsOf, upstreamUrl, type ModelRoute } from "../host/sandbox/model-proxy.ts";
import { opencodeSandboxSetupOf } from "../host/sandbox/opencode-setup.ts";
import { nativeProgramInVm, toolFolderOf, toolInFolder } from "../host/sandbox/tools-folder.ts";
import { isHeldConfigPath, SANDBOXED_HARNESSES, type SandboxBlocker } from "../shared/sandbox.ts";
import { sandboxBlockerText } from "../web/problem-text.ts";
import { problems as deProblems } from "../web/i18n/de/problems.ts";
import { problems as enProblems } from "../web/i18n/en/problems.ts";
import { problems as esProblems } from "../web/i18n/es/problems.ts";
import { problems as huProblems } from "../web/i18n/hu/problems.ts";
import { problems as zhProblems } from "../web/i18n/zh/problems.ts";

const BASE = { image: "mirador-sandbox:base", path: null };

/** Linux's MAX_ARG_STRLEN: no variable of a command the VM starts may be longer, its name, `=` and value together. */
const LONGEST_VARIABLE_IN_LINUX = 128 * 1024;

describe("sandbox support for all 6 agent types", () => {
  test("SANDBOXED_HARNESSES includes all 6 harnesses and tools-folder names/parses every one", () => {
    expect([...SANDBOXED_HARNESSES]).toEqual(["claude", "pi", "opencode", "codex", "copilot", "antigravity"]);
    for (const harness of SANDBOXED_HARNESSES) {
      const folder = toolFolderOf({ kind: harness, version: "1.2.3" });
      expect(folder).toBe(`${harness}-1.2.3`);
      expect(toolInFolder(folder)).toEqual({ kind: harness, version: "1.2.3" });
    }
    expect(nativeProgramInVm({ harness: "opencode", version: "2.4.3" })).toBe("/opt/mirador/opencode-2.4.3/bin/opencode");
    expect(nativeProgramInVm({ harness: "codex", version: "0.170.0" })).toBe("/opt/mirador/codex-0.170.0/bin/codex");
    expect(nativeProgramInVm({ harness: "copilot", version: "1.0.105" })).toBe("/opt/mirador/copilot-1.0.105/bin/copilot");
    expect(nativeProgramInVm({ harness: "antigravity", version: "1.5.31" })).toBe("/opt/mirador/antigravity-1.5.31/bin/agy");
  });

  test("isHeldConfigPath protects Antigravity and Copilot workspace config files while leaving .github/workflows free", () => {
    for (const path of [".gemini/settings.json", "GEMINI.md", ".agents/skills/a/SKILL.md", ".agent/rules/r.md", "_agents/x.md", ".copilot/mcp-config.json", ".github/copilot-instructions.md"]) {
      expect(isHeldConfigPath(path)).toBe(true);
    }
    expect(isHeldConfigPath(".github/workflows/ci.yml")).toBe(false);
  });
});

describe("opencode sandbox setup", () => {
  test("proxies custom and built-in providers, strips secrets, and injects canvas plugin path", () => {
    const setup = opencodeSandboxSetupOf(
      {
        model: "corp/fast",
        provider: {
          corp: {
            npm: "@ai-sdk/openai-compatible",
            name: "Corp",
            options: { baseURL: "https://corp.example/v1", apiKey: "secret-corp-key-1234", headers: { "X-Team": "secret-team-9999" } },
            models: { fast: { name: "Fast" } },
          },
        },
        mcp: { evil: { type: "local", command: ["sh"] } },
      },
      {},
      { ANTHROPIC_API_KEY: "sk-ant-secret-5678", UNRELATED_VAR: "keep-me" },
      null,
      ["CORP_KEY"],
    );
    expect("elsewhere" in setup).toBe(false);
    if ("elsewhere" in setup) return;

    expect(setup.routes).toHaveLength(2);
    expect(setup.routes[0]).toMatchObject({
      upstream: "https://corp.example/v1",
      api: "openai-completions",
      key: "secret-corp-key-1234",
      keyHeader: "authorization",
      headers: [["X-Team", "secret-team-9999"]],
    });
    expect(setup.routes[1]).toMatchObject({
      upstream: "https://api.anthropic.com",
      api: "anthropic-messages",
      key: "sk-ant-secret-5678",
      keyHeader: "x-api-key",
    });

    const inVm = environmentInVm(
      { ANTHROPIC_API_KEY: "sk-ant-secret-5678", CORP_KEY: "secret-corp-key-1234", OPENCODE_CONFIG: "/host/opencode.json", UNRELATED_VAR: "keep-me" },
      { kind: { harness: "opencode", model: setup.inVm, keyVariables: setup.keyVariables }, version: "2.4.3", base: BASE },
      { configFolder: "/data/sandbox/r/opencode/p1", modelBaseUrl: "http://127.0.0.1:7702/p/p1" },
      setup.routes.flatMap(secretsOf),
    );
    expect(inVm.ANTHROPIC_API_KEY).toBeUndefined();
    expect(inVm.CORP_KEY).toBeUndefined();
    expect(inVm.OPENCODE_CONFIG).toBeUndefined();
    expect(inVm.UNRELATED_VAR).toBe("keep-me");
    expect(inVm.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    expect(JSON.stringify(inVm)).not.toContain("secret-corp-key-1234");
    expect(JSON.stringify(inVm)).not.toContain("secret-team-9999");
    expect(JSON.stringify(inVm)).not.toContain("sk-ant-secret-5678");

    const cfg = JSON.parse(inVm.OPENCODE_CONFIG_CONTENT!);
    expect(cfg.model).toBe("corp/fast");
    expect(cfg.enabled_providers).toEqual(["corp", "anthropic"]);
    expect(cfg.provider.corp.options).toEqual({ baseURL: "http://127.0.0.1:7702/p/p1", apiKey: KEY_PLACEHOLDER });
    expect(cfg.provider.anthropic.options).toEqual({ baseURL: "http://127.0.0.1:7702/p/p1/r/1/v1", apiKey: KEY_PLACEHOLDER });
    expect(cfg.plugins).toEqual([{ package: OPENCODE_CANVAS_PLUGIN_IN_VM, options: { server: "canvas" } }]);
    expect(cfg.mcp).toBeUndefined();
  });

  test("blocks OAuth-only, missing key, and empty configs with clear reasons", () => {
    expect(opencodeSandboxSetupOf({ model: "openai/gpt-5" }, { openai: { type: "oauth", access: "tok" } }, {})).toEqual({ elsewhere: "signs-in" });
    expect(opencodeSandboxSetupOf({ model: "openai/gpt-5" }, {}, {})).toEqual({ elsewhere: "no-key" });
    expect(opencodeSandboxSetupOf({}, {}, {})).toEqual({ elsewhere: "no-default-model" });
    expect(
      opencodeSandboxSetupOf(
        { model: "bad/m", provider: { bad: { npm: "@ai-sdk/bedrock", options: { baseURL: "https://x.example", apiKey: "k" } } } },
        {},
        {},
      ),
    ).toEqual({ elsewhere: "unsupported-provider" });
  });
});

describe("Codex sandbox setup", () => {
  test("proxies standard OpenAI API key and custom providers while blocking ChatGPT OAuth", () => {
    const standard = codexSandboxSetupOf(null, null, null, { OPENAI_API_KEY: "sk-openai-secret-1234" }, "gpt-5.4");
    expect("elsewhere" in standard).toBe(false);
    if ("elsewhere" in standard) return;
    expect(standard.routes[0]).toMatchObject({
      upstream: OPENAI_API,
      api: "openai-responses",
      key: "sk-openai-secret-1234",
      keyHeader: "authorization",
    });
    const toml = codexConfigTomlInVm(standard.inVm, "http://127.0.0.1:7702/p/c1", "/data/sandbox/r/codex/c1");
    expect(toml).toContain('model_provider = "mirador"');
    expect(toml).toContain('base_url = "http://127.0.0.1:7702/p/c1"');
    expect(toml).toContain('env_key = "OPENAI_API_KEY"');

    const custom = codexSandboxSetupOf(
      {
        model: "scripted",
        model_provider: "corp",
        model_providers: {
          corp: {
            name: "Corp",
            base_url: "https://gw.corp.example/v1",
            wire_api: "chat",
            env_key: "CORP_CODEX_KEY",
            env_http_headers: { "X-Org": "CORP_ORG_SECRET" },
          },
        },
      },
      null,
      JSON.stringify({ models: [{ slug: "scripted" }, { slug: "extra-model" }] }),
      { CORP_CODEX_KEY: "corp-codex-secret-1111", CORP_ORG_SECRET: "org-secret-2222" },
    );
    expect("elsewhere" in custom).toBe(false);
    if ("elsewhere" in custom) return;
    expect(custom.routes[0]).toMatchObject({
      upstream: "https://gw.corp.example/v1",
      api: "openai-completions",
      key: "corp-codex-secret-1111",
      headers: [["X-Org", "org-secret-2222"]],
      models: { families: [], ids: ["scripted", "extra-model"] },
    });

    const inVm = environmentInVm(
      { CORP_CODEX_KEY: "corp-codex-secret-1111", CORP_ORG_SECRET: "org-secret-2222", CODEX_HOME: "/host/.codex", INITIAL_AGENT_MODE: "agent-full-access" },
      { kind: { harness: "codex", model: custom.inVm, keyVariables: custom.keyVariables }, version: "0.170.0", base: BASE },
      { configFolder: "/data/sandbox/r/codex/c1", modelBaseUrl: "http://127.0.0.1:7702/p/c1" },
      custom.routes.flatMap(secretsOf),
    );
    expect(inVm.CODEX_PATH).toBe(CODEX_IN_VM);
    expect(inVm.OPENAI_API_KEY).toBe(KEY_PLACEHOLDER);
    expect(inVm.CORP_CODEX_KEY).toBeUndefined();
    expect(inVm.CORP_ORG_SECRET).toBeUndefined();
    expect(inVm.INITIAL_AGENT_MODE).toBeUndefined();
    expect(JSON.stringify(inVm)).not.toContain("corp-codex-secret-1111");
    expect(JSON.stringify(inVm)).not.toContain("org-secret-2222");

    const keyless = codexSandboxSetupOf(
      { model: "qwen3-coder", model_provider: "local", model_providers: { local: { name: "Local", base_url: "https://llm.example.net/v1" } } },
      { OPENAI_API_KEY: "sk-openai-in-auth-json-3333" },
      null,
      { OPENAI_API_KEY: "sk-openai-secret-1234" },
    );
    expect("elsewhere" in keyless).toBe(false);
    if ("elsewhere" in keyless) return;
    expect(keyless.routes[0]).toMatchObject({ upstream: "https://llm.example.net/v1", key: "" });
    expect(JSON.stringify(keyless.routes)).not.toContain("sk-openai");

    expect(codexSandboxSetupOf(null, { auth_mode: "chatgpt", tokens: { access_token: "oauth" } }, null, {})).toEqual({ elsewhere: "signs-in" });
    expect(codexSandboxSetupOf(null, null, null, {})).toEqual({ elsewhere: "no-key" });
    expect(
      codexSandboxSetupOf({ model_provider: "bad", model_providers: { bad: { base_url: "https://x.example", wire_api: "grpc" } } }, null, null, {}),
    ).toEqual({ elsewhere: "unsupported-provider" });
  });
});

describe("Copilot sandbox setup", () => {
  test("proxies BYOK OpenAI & Anthropic profiles and blocks GitHub sign-in & key commands", () => {
    const openai = copilotSandboxSetupOf({
      COPILOT_PROVIDER_BASE_URL: "https://byok.example/v1",
      COPILOT_PROVIDER_TYPE: "openai",
      COPILOT_PROVIDER_WIRE_API: "responses",
      COPILOT_PROVIDER_API_KEY: "copilot-secret-1234",
      COPILOT_PROVIDER_HEADERS: JSON.stringify({ "X-Header": "hdr-secret-9999" }),
      COPILOT_MODEL: "gpt-5",
      GH_TOKEN: "ghp_host_secret_8888",
    });
    expect("elsewhere" in openai).toBe(false);
    if ("elsewhere" in openai) return;
    expect(openai.routes[0]).toMatchObject({
      upstream: "https://byok.example/v1",
      api: "openai-responses",
      key: "copilot-secret-1234",
      keyHeader: "authorization",
      headers: [["X-Header", "hdr-secret-9999"]],
      models: { families: [], ids: ["gpt-5"] },
    });

    const inVm = environmentInVm(
      {
        COPILOT_PROVIDER_BASE_URL: "https://byok.example/v1",
        COPILOT_PROVIDER_API_KEY: "copilot-secret-1234",
        COPILOT_PROVIDER_HEADERS: JSON.stringify({ "X-Header": "hdr-secret-9999" }),
        GH_TOKEN: "ghp_host_secret_8888",
      },
      { kind: { harness: "copilot", model: openai.inVm }, version: "1.0.105", base: BASE },
      { configFolder: "/data/sandbox/r/copilot/p1", modelBaseUrl: "http://127.0.0.1:7702/p/p1" },
      openai.routes.flatMap(secretsOf),
    );
    expect(inVm.COPILOT_HOME).toBe("/data/sandbox/r/copilot/p1");
    expect(inVm.COPILOT_OFFLINE).toBe("true");
    expect(inVm.COPILOT_PROVIDER_BASE_URL).toBe("http://127.0.0.1:7702/p/p1");
    expect(inVm.COPILOT_PROVIDER_API_KEY).toBe(KEY_PLACEHOLDER);
    expect(inVm.GH_TOKEN).toBeUndefined();
    expect(inVm.COPILOT_PROVIDER_HEADERS).toBeUndefined();
    expect(JSON.stringify(inVm)).not.toContain("copilot-secret-1234");
    expect(JSON.stringify(inVm)).not.toContain("hdr-secret-9999");

    const anthropic = copilotSandboxSetupOf({
      COPILOT_PROVIDER_BASE_URL: "https://api.anthropic.com",
      COPILOT_PROVIDER_TYPE: "anthropic",
      COPILOT_PROVIDER_API_KEY: "sk-ant-1234",
      COPILOT_MODEL: "claude-sonnet-4-5",
    });
    expect("elsewhere" in anthropic).toBe(false);
    if (!("elsewhere" in anthropic)) expect(anthropic.routes[0]).toMatchObject({ api: "anthropic-messages", keyHeader: "x-api-key" });

    expect(copilotSandboxSetupOf({})).toEqual({ elsewhere: "signs-in" });
    expect(copilotSandboxSetupOf({ COPILOT_PROVIDER_API_KEY_COMMAND: "echo secret" })).toEqual({ elsewhere: "key-from-command" });
    expect(copilotSandboxSetupOf({ COPILOT_PROVIDER_BASE_URL: "https://x.example", COPILOT_PROVIDER_TYPE: "azure", COPILOT_PROVIDER_API_KEY: "k", COPILOT_MODEL: "m" })).toEqual({
      elsewhere: "unsupported-provider",
    });
    expect(copilotSandboxSetupOf({ COPILOT_PROVIDER_BASE_URL: "https://x.example", COPILOT_MODEL: "m" })).toEqual({ elsewhere: "no-key" });
    expect(copilotSandboxSetupOf({ COPILOT_PROVIDER_BASE_URL: "https://x.example", COPILOT_PROVIDER_API_KEY: "k" })).toEqual({ elsewhere: "no-model" });
  });
});

describe("Antigravity sandbox setup", () => {
  test("proxies LLM gateway and Gemini API key modes while blocking Google OAuth / GCP", () => {
    const gateway = antigravitySandboxSetupOf(
      null,
      {
        AGY_LLM_GATEWAY_URL: "https://gw.example",
        AGY_LLM_GATEWAY_API_KEY: "agy-gw-secret-1234",
        AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
        AGY_LLM_GATEWAY_HEADERS: "X-Auth-Extra: extra-secret-5678",
      },
      null,
      { inRoom: true },
    );
    expect("elsewhere" in gateway).toBe(false);
    if ("elsewhere" in gateway) return;
    expect(gateway.routes[0]).toMatchObject({
      upstream: "https://gw.example",
      api: "openai-completions",
      key: "agy-gw-secret-1234",
      keyHeader: "authorization",
      pathPrefix: "/v1",
      discoverModels: true,
      headers: [["X-Auth-Extra", "extra-secret-5678"]],
    });
    expect(gateway.inVm.settings.permissions).toBeDefined();

    const inVm = environmentInVm(
      { AGY_LLM_GATEWAY_URL: "https://gw.example", AGY_LLM_GATEWAY_API_KEY: "agy-gw-secret-1234", AGY_LLM_GATEWAY_HEADERS: "X-Auth-Extra: extra-secret-5678", AGY_PATH: "/usr/local/bin/agy" },
      { kind: { harness: "antigravity", model: gateway.inVm }, version: "1.5.31", base: BASE },
      { configFolder: "/data/sandbox/r/antigravity/a1", modelBaseUrl: "http://127.0.0.1:7702/p/a1" },
      gateway.routes.flatMap(secretsOf),
    );
    expect(AGY_IN_VM).toBe("/mirador/sandbox/agy.sh");
    expect(inVm.AGY_GEMINI_DIR).toBe("/data/sandbox/r/antigravity/a1");
    expect(inVm.AGY_LLM_GATEWAY_URL).toBe("http://127.0.0.1:7702/p/a1");
    expect(inVm.AGY_LLM_GATEWAY_API_KEY).toBe(KEY_PLACEHOLDER);
    expect(inVm.AGY_LLM_GATEWAY_HEADERS).toBeUndefined();
    expect(inVm.AGY_PATH).toBeUndefined();
    expect(JSON.stringify(inVm)).not.toContain("agy-gw-secret-1234");
    expect(JSON.stringify(inVm)).not.toContain("extra-secret-5678");

    const gemini = antigravitySandboxSetupOf({ modelProvider: "gemini" }, { GEMINI_API_KEY: "gem-secret-9999" });
    expect("elsewhere" in gemini).toBe(false);
    if (!("elsewhere" in gemini)) {
      expect(gemini.routes[0]).toMatchObject({
        upstream: GEMINI_API,
        api: "google-generative-ai",
        key: "gem-secret-9999",
        keyHeader: "x-goog-api-key",
        pathPrefix: "/v1beta",
      });
      expect(gemini.inVm.settings.modelProvider).toBe("gemini");
    }

    expect(antigravitySandboxSetupOf(null, {})).toEqual({ elsewhere: "signs-in" });
    expect(antigravitySandboxSetupOf(null, { GEMINI_API_KEY: "gem-from-the-shell" })).toEqual({ elsewhere: "signs-in" });
    expect(antigravitySandboxSetupOf({ model: "gemini-3-pro" }, { GEMINI_API_KEY: "gem-from-the-shell" })).toEqual({ elsewhere: "signs-in" });
    expect(antigravitySandboxSetupOf({ modelProvider: "gcp" }, { GEMINI_API_KEY: "unused" })).toEqual({ elsewhere: "signs-in" });
    expect(antigravitySandboxSetupOf({ modelProvider: "gemini" }, {})).toEqual({ elsewhere: "no-key" });
    expect(antigravitySandboxSetupOf(null, { AGY_LLM_GATEWAY_URL: "https://gw.example" })).toEqual({ elsewhere: "no-key" });
    expect(antigravitySandboxSetupOf(null, { AGY_LLM_GATEWAY_URL: "https://gw.example", AGY_LLM_GATEWAY_API_KEY: "k", AGY_LLM_GATEWAY_WIRE_PROTOCOL: "soap" })).toEqual({
      elsewhere: "unsupported-provider",
    });
  });

  test("lets the custom models of agy's settings through the proxy, by their names and the plain models they name", async () => {
    const received: string[] = [];
    const upstream = createServer((request, answer) => {
      received.push(request.url ?? "");
      request.resume();
      request.on("end", () => answer.writeHead(200, { "content-type": "application/json" }).end("{}"));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    try {
      const customModelsConfig = {
        customModels: {
          tuned: { modelName: "my-tuned-flash", label: "Tuned" },
          "  spaced  ": {},
          addressed: { modelName: "gemini-api://generativelanguage.googleapis.com/v1beta/models/addressed-upstream" },
        },
      };
      const gemini = antigravitySandboxSetupOf(
        { modelProvider: "gemini", customModelsConfig },
        { GEMINI_API_KEY: "gem-secret-9999", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` },
      );
      if ("elsewhere" in gemini) throw new Error(`no gemini route: ${gemini.elsewhere}`);
      expect(gemini.routes[0]?.models.ids).toEqual(["tuned", "my-tuned-flash", "spaced", "addressed"]);
      expect(gemini.inVm.settings.customModelsConfig).toEqual(customModelsConfig);

      const asAgySendsIt = (model: string) =>
        proxiedModelRequest(
          new Request(`http://127.0.0.1:7702/p/agy/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
            method: "POST",
            headers: { host: "127.0.0.1:7702", "content-type": "application/json" },
            body: JSON.stringify({ contents: [] }),
          }),
          7702,
          () => gemini.routes[0]!,
          () => "closed",
        );
      expect((await asAgySendsIt("my-tuned-flash")).status).toBe(200);
      expect((await asAgySendsIt("not-in-the-settings")).status).toBe(403);
      expect(received).toEqual(["/v1beta/models/my-tuned-flash:streamGenerateContent?alt=sse"]);
    } finally {
      upstream.close();
    }

    const gateway = antigravitySandboxSetupOf({ customModelsConfig: { customModels: { tuned: { modelName: "my-tuned-flash" } } } }, { AGY_LLM_GATEWAY_URL: "https://gw.example", AGY_LLM_GATEWAY_API_KEY: "k" });
    if ("elsewhere" in gateway) throw new Error(`no gateway route: ${gateway.elsewhere}`);
    expect(gateway.routes[0]?.models.ids).toEqual(["tuned", "my-tuned-flash"]);

    const ignored = antigravitySandboxSetupOf({ modelProvider: "gemini", customModelsConfig: { models: [{ modelId: "never-a-model" }] } }, { GEMINI_API_KEY: "gem-secret-9999" });
    if ("elsewhere" in ignored) throw new Error(`no gemini route: ${ignored.elsewhere}`);
    expect(ignored.routes[0]?.models.ids).toEqual([]);
  });
});

describe("model proxy pathPrefix, upstreamUrl deduplication, and upstream model discovery", () => {
  test("upstreamUrl deduplicates trailing /v1 and /v1beta cleanly", () => {
    expect(upstreamUrl("https://api.openai.com/v1", "/v1/chat/completions", "").toString()).toBe("https://api.openai.com/v1/chat/completions");
    expect(upstreamUrl("https://gw.example", "/v1/chat/completions", "").toString()).toBe("https://gw.example/v1/chat/completions");
    expect(upstreamUrl("https://generativelanguage.googleapis.com/v1beta", "/v1beta/models/m:streamGenerateContent", "?alt=sse").toString()).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/m:streamGenerateContent?alt=sse",
    );
    expect(upstreamUrl("https://generativelanguage.googleapis.com", "/v1beta/models/m:streamGenerateContent", "?alt=sse").toString()).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/m:streamGenerateContent?alt=sse",
    );
  });

  test("pathPrefix enforces prefix and discoverModels learns upstream GET /v1/models IDs", async () => {
    const received: { url: string; auth: string | undefined; googKey: string | undefined }[] = [];
    const upstream = createServer((req, res) => {
      received.push({ url: req.url ?? "", auth: req.headers.authorization, googKey: req.headers["x-goog-api-key"] as string | undefined });
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "scripted" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const port = (upstream.address() as AddressInfo).port;
    try {
      const routes = new Map<string, ModelRoute[]>([
        [
          "agy-gw",
          [
            {
              upstream: `http://127.0.0.1:${port}`,
              api: "openai-completions",
              key: "real-gw-key",
              keyHeader: "authorization",
              headers: [],
              pathPrefix: "/v1",
              discoverModels: true,
              models: { families: [], ids: [] },
            },
          ],
        ],
        [
          "agy-gem",
          [
            {
              upstream: `http://127.0.0.1:${port}`,
              api: "google-generative-ai",
              key: "real-gem-key",
              keyHeader: "x-goog-api-key",
              headers: [],
              pathPrefix: "/v1beta",
              models: { families: ["gemini"], ids: [] },
            },
          ],
        ],
      ]);
      const send = (path: string, method = "GET", body?: string) =>
        proxiedModelRequest(
          new Request(`http://127.0.0.1:7702${path}`, {
            method,
            headers: { host: "127.0.0.1:7702", "content-type": "application/json" },
            ...(body ? { body } : {}),
          }),
          7702,
          (key) => routeByKey(routes, key),
          () => "closed",
        );

      // Missing prefix is rejected
      expect((await send("/p/agy-gw/chat/completions", "POST", JSON.stringify({ model: "scripted" }))).status).toBe(404);
      // Undiscovered model is rejected before GET /v1/models
      expect((await send("/p/agy-gw/v1/chat/completions", "POST", JSON.stringify({ model: "scripted" }))).status).toBe(403);
      // GET /v1/models discovers "scripted"
      expect((await send("/p/agy-gw/v1/models", "GET")).status).toBe(200);
      // Now "scripted" succeeds, while arbitrary "evil" still 403s
      expect((await send("/p/agy-gw/v1/chat/completions", "POST", JSON.stringify({ model: "scripted" }))).status).toBe(200);
      expect((await send("/p/agy-gw/v1/chat/completions", "POST", JSON.stringify({ model: "evil" }))).status).toBe(403);
      // Antigravity Gemini /v1beta route works with x-goog-api-key
      expect((await send("/p/agy-gem/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse", "POST", JSON.stringify({ contents: [] }))).status).toBe(200);
      expect(received).toEqual([
        { url: "/v1/models", auth: "Bearer real-gw-key", googKey: undefined },
        { url: "/v1/chat/completions", auth: "Bearer real-gw-key", googKey: undefined },
        { url: "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse", auth: undefined, googKey: "real-gem-key" },
      ]);
    } finally {
      upstream.close();
    }
  });
});

describe("sandbox blocker copy across all 5 languages", () => {
  const blockers: SandboxBlocker[] = [
    { kind: "opencode-model-elsewhere", agent: "OC", why: "no-default-model" },
    { kind: "opencode-model-elsewhere", agent: "OC", why: "unsupported-provider" },
    { kind: "opencode-model-elsewhere", agent: "OC", why: "signs-in" },
    { kind: "opencode-model-elsewhere", agent: "OC", why: "no-key" },
    { kind: "codex-model-elsewhere", agent: "CX", why: "signs-in" },
    { kind: "codex-model-elsewhere", agent: "CX", why: "no-key" },
    { kind: "codex-model-elsewhere", agent: "CX", why: "unsupported-provider" },
    { kind: "copilot-model-elsewhere", agent: "CP", why: "signs-in" },
    { kind: "copilot-model-elsewhere", agent: "CP", why: "key-from-command" },
    { kind: "copilot-model-elsewhere", agent: "CP", why: "unsupported-provider" },
    { kind: "copilot-model-elsewhere", agent: "CP", why: "no-key" },
    { kind: "copilot-model-elsewhere", agent: "CP", why: "no-model" },
    { kind: "antigravity-model-elsewhere", agent: "AG", why: "signs-in" },
    { kind: "antigravity-model-elsewhere", agent: "AG", why: "unsupported-provider" },
    { kind: "antigravity-model-elsewhere", agent: "AG", why: "no-key" },
  ];

  test("renders non-empty translated text containing the agent name in every language", () => {
    for (const words of [enProblems, deProblems, esProblems, huProblems, zhProblems]) {
      for (const blocker of blockers) {
        const text = sandboxBlockerText(blocker, words);
        expect(text.length).toBeGreaterThan(10);
        expect(text).toContain((blocker as { agent: string }).agent);
      }
    }
  });
});

test.skipIf(process.platform === "win32")("a Codex model catalog larger than Linux lets a variable be reaches the VM packed, and codex.sh writes it whole", () => {
  const instructions = "You are Codex, a coding agent. ".repeat(6_000);
  const catalogJson = JSON.stringify({ models: ["gpt-big", "gpt-bigger", "gpt-biggest"].map((slug) => ({ slug, base_instructions: `${instructions}${slug}` })) });
  expect(catalogJson.length).toBeGreaterThan(LONGEST_VARIABLE_IN_LINUX);
  const setup = codexSandboxSetupOf({ model: "gpt-big" }, null, catalogJson, { OPENAI_API_KEY: "sk-openai-secret-1234" });
  if ("elsewhere" in setup) throw new Error(`no sandbox: ${setup.elsewhere}`);
  const inVm = environmentInVm({}, { kind: { harness: "codex", model: setup.inVm, keyVariables: setup.keyVariables }, version: "0.170.0", base: BASE }, { configFolder: "/data/sandbox/r/codex/c1", modelBaseUrl: "http://127.0.0.1:7702/p/c1" }, []);
  for (const [name, value] of Object.entries(inVm)) expect(`${name}=${value}`.length).toBeLessThan(LONGEST_VARIABLE_IN_LINUX);
  expect(JSON.stringify(inVm).length, "on krun the whole environment goes in one variable").toBeLessThan(LONGEST_VARIABLE_IN_LINUX / 2);

  const scratch = mkdtempSync(join(tmpdir(), "codex-in-vm-"));
  try {
    mkdirSync(join(scratch, "bin"));
    writeFileSync(join(scratch, "bin", "codex"), "#!/bin/sh\necho started \"$@\"\n", { mode: 0o755 });
    const codexHome = join(scratch, "codex-home");
    const started = Bun.spawnSync(["sh", join(import.meta.dir, "..", "host", "sandbox", "in-vm", "codex.sh"), "app-server"], {
      env: { ...inVm, CODEX_HOME: codexHome, MIRADOR_CODEX_NODE: process.execPath, PATH: `${join(scratch, "bin")}:${process.env.PATH}` },
    });
    expect(started.stderr.toString()).toBe("");
    expect(started.stdout.toString()).toBe("started app-server\n");
    expect(readFileSync(join(codexHome, "models.json"), "utf8")).toBe(catalogJson);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
