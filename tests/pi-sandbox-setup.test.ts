import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { environmentInVm, KEY_PLACEHOLDER, PI_IN_VM } from "../host/sandbox/agent-environment.ts";
import { secretsOf } from "../host/sandbox/model-proxy.ts";
import { BUN_FOLDER_IN_VM, NODE_FOLDER_IN_VM, NODE_IN_VM } from "../host/sandbox/tools-folder.ts";
import { keyValuesOf, piConfigValue, piKeyValuesIn, piSandboxSetupFor, piSandboxSetupOf, roomAgentKindOf, type PiAgentFiles, type PiThroughProxy } from "../host/sandbox/pi-setup.ts";
import { modelInSandbox, profileSandboxBlocker } from "../host/sandbox/sandbox-control.ts";
import { NO_ENVIRONMENT_CHOICES, NO_PROVIDER_KEY_VALUES } from "../shared/room-agent-setup.ts";
import type { Profile } from "../shared/model.ts";
import { RUNS_SANDBOXES } from "./sandbox-computer.ts";

const GATEWAY_KEY = "gw-key-of-the-gateway-4321";
const OTHER_KEY = "sk-other-provider-key-8765";
const TEAM = "team-of-the-gateway";
const MODEL_HEADER = "model-secret-header-9876";
const ENVIRONMENT = { LLM_GATEWAY_KEY: GATEWAY_KEY, GATEWAY_TEAM: TEAM, MODEL_HEADER, EMPTY: "" };

const gatewayModel = { id: "gpt-6.1", name: "GPT 6.1", reasoning: true, input: ["text", "image"], contextWindow: 400_000 };

/** A models.json gateway provider of the owner's kind: OpenAI's Responses API at an https address ending in /v1, its key from a variable. */
const gatewayFiles = (
  provider: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
  auth: unknown = null,
  extraProviders: Record<string, unknown> = {},
): PiAgentFiles => ({
  models: {
    providers: {
      gateway: { baseUrl: "https://llm-gateway.example/v1", api: "openai-responses", apiKey: "${LLM_GATEWAY_KEY}", models: [gatewayModel], ...provider },
      other: { baseUrl: "https://other.example/v1", api: "openai-completions", apiKey: OTHER_KEY, models: [{ id: "other-model" }] },
      ...extraProviders,
    },
  },
  settings: { defaultProvider: "gateway", defaultModel: "gpt-6.1", defaultThinkingLevel: "high", packages: ["npm:pi-web-access"], extensions: ["/Users/me/ext.ts"], theme: "dark", ...settings },
  auth,
});

const PI_PROFILE: Profile = {
  id: "p1",
  name: "Pi Sandbox GPT",
  harness: "pi",
  environment: "",
  prelaunch: "",
  model: "sandbox/gpt-6.2-sol",
  mode: null,
  effort: "xhigh",
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
};

const throughProxy = (files: PiAgentFiles, environment: Record<string, string> = ENVIRONMENT, profileModel: string | null = null) => {
  const setup = piSandboxSetupOf(files, environment, profileModel);
  if ("elsewhere" in setup) throw new Error(`the proxy can't stand in: ${setup.elsewhere}`);
  return setup;
};

const elsewhereOf = (files: PiAgentFiles, environment: Record<string, string> = ENVIRONMENT, profileModel: string | null = null) => {
  const setup = piSandboxSetupOf(files, environment, profileModel);
  return "elsewhere" in setup ? setup.elsewhere : null;
};

describe("a value of pi's config, as pi resolves it", () => {
  test("takes $NAME and ${NAME} from the environment, $$ and $! as $ and !, and leaves what names no variable as it is", () => {
    const environment = { KEY: "k1", OTHER: "o2" };
    expect(piConfigValue("$KEY", environment)).toEqual({ value: "k1", variables: ["KEY"] });
    expect(piConfigValue("${KEY}", environment)).toEqual({ value: "k1", variables: ["KEY"] });
    expect(piConfigValue("Bearer ${KEY}-$OTHER", environment)).toEqual({ value: "Bearer k1-o2", variables: ["KEY", "OTHER"] });
    expect(piConfigValue("$$KEY and $!", environment)).toEqual({ value: "$KEY and !", variables: [] });
    expect(piConfigValue("${not a name} ${unclosed $ 5", environment)).toEqual({ value: "${not a name} ${unclosed $ 5", variables: [] });
    expect(piConfigValue("literal-key", environment)).toEqual({ value: "literal-key", variables: [] });
  });

  test("is undefined where a variable it names is unset or empty, and a command where it starts with !", () => {
    expect(piConfigValue("${MISSING}", {})).toEqual({ value: undefined, variables: ["MISSING"] });
    expect(piConfigValue("$EMPTY", { EMPTY: "" })).toEqual({ value: undefined, variables: ["EMPTY"] });
    expect(piConfigValue("!op read op://vault/key", { KEY: "k1" })).toEqual({ command: true });
  });
});

describe("the values pi's config takes its models' keys and headers from", () => {
  test("are the names its providers' and models' keys and headers and auth.json's keys read, of every provider, reachable or not", () => {
    const files = gatewayFiles(
      { headers: { "X-Team": "Team $GATEWAY_TEAM" }, models: [{ ...gatewayModel, headers: { "X-Model": "${MODEL_HEADER}", "X-Count": 3 } }] },
      {},
      { other: { type: "api_key", key: "${AUTH_KEY}", env: { AUTH_KEY: "a" } }, signedIn: { type: "oauth", access: "$NOT_A_KEY" } },
      { bedrock: { api: "bedrock-converse-stream", apiKey: "$BEDROCK_KEY" }, missingKey: { apiKey: "${UNSET}" } },
    );
    expect(piKeyValuesIn(files)).toEqual(["AUTH_KEY", "BEDROCK_KEY", "GATEWAY_TEAM", "LLM_GATEWAY_KEY", "MODEL_HEADER", "UNSET"]);
  });

  test("are none for a command, a literal or an escaped dollar, nor where models.json or auth.json is missing or not pi's", () => {
    expect(piKeyValuesIn(gatewayFiles({ apiKey: "!op read op://vault/$KEY", headers: { "X-Team": "$$TEAM", "X-Literal": "team" } }))).toEqual([]);
    expect(piKeyValuesIn({ models: null, settings: null, auth: null })).toEqual([]);
    expect(piKeyValuesIn({ models: { providers: ["$KEY"] }, settings: null, auth: ["$KEY"] })).toEqual([]);
  });

  test("of a profile are read from its PI_CODING_AGENT_DIR by provider, and none for an agent of another kind or a folder pi has no models in", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-key-values-"));
    try {
      writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { gateway: { apiKey: "${LLM_GATEWAY_KEY}", models: [gatewayModel] } } }));
      const profile = (harness: Profile["harness"], environment: string): Profile => ({ ...PI_PROFILE, harness, environment });
      expect(keyValuesOf(profile("pi", `PI_CODING_AGENT_DIR=${dir}`), {})).toEqual({ byProvider: { gateway: ["LLM_GATEWAY_KEY"] }, profilesProvider: "sandbox" });
      expect(keyValuesOf(profile("pi", `PI_CODING_AGENT_DIR=${dir}`), { LLM_GATEWAY_KEY: "from-host" })).toEqual({
        byProvider: { gateway: ["LLM_GATEWAY_KEY"] },
        profilesProvider: "sandbox",
        inHostEnvironment: ["LLM_GATEWAY_KEY"],
      });
      expect(keyValuesOf(profile("opencode", `PI_CODING_AGENT_DIR=${dir}`))).toEqual(NO_PROVIDER_KEY_VALUES);
      expect(keyValuesOf(profile("pi", `PI_CODING_AGENT_DIR=${join(dir, "missing")}`)).byProvider).toEqual({});
      expect(keyValuesOf(profile("pi", "not an environment line"))).toEqual(NO_PROVIDER_KEY_VALUES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a room's pi agent gets of them only its own model's provider's: the room's choice of model, else its profile's, else pi's default", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-key-values-"));
    try {
      writeFileSync(
        join(dir, "models.json"),
        JSON.stringify({
          providers: {
            gateway: { apiKey: "${LLM_GATEWAY_KEY}", headers: { "X-Team": "$GATEWAY_TEAM" }, models: [gatewayModel] },
            other: { apiKey: "${OTHER_KEY}", models: [{ id: "other-model" }] },
          },
        }),
      );
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "gateway", defaultModel: gatewayModel.id }));
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "$OWN_ANTHROPIC_KEY" } }));
      const keyValuesOn = (profileModel: string | null, roomModel: string | null) =>
        roomAgentKindOf({ ...PI_PROFILE, environment: `PI_CODING_AGENT_DIR=${dir}`, model: profileModel }, roomModel).keyValues;
      expect(keyValuesOn(null, null)).toEqual(["GATEWAY_TEAM", "LLM_GATEWAY_KEY"]);
      expect(keyValuesOn("other-model", null)).toEqual(["OTHER_KEY"]);
      expect(keyValuesOn("other/other-model", null)).toEqual(["OTHER_KEY"]);
      expect(keyValuesOn(null, "other/other-model")).toEqual(["OTHER_KEY"]);
      expect(keyValuesOn("other/other-model", "anthropic/claude-opus-5")).toEqual(["OWN_ANTHROPIC_KEY"]);
      expect(keyValuesOn(null, "elsewhere/some-model")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("how pi reaches its models from a sandbox", () => {
  test("proxies all reachable providers and models in models.json, giving distinct endpoints, APIs and headers their own routes while keeping keys and headers on this computer", () => {
    const files = gatewayFiles(
      {
        headers: { "X-Team": "$GATEWAY_TEAM" },
        authHeader: true,
        modelOverrides: { "gpt-5": { name: "Old" } },
        models: [
          gatewayModel,
          { id: "mini", name: "Mini" },
          { id: "elsewhere", baseUrl: "https://elsewhere.example/v1" },
          { id: "chatty", api: "openai-completions" },
          { id: "headed", headers: { "X-Model": "$MODEL_HEADER" } },
          { id: "bad-url", baseUrl: "unix:///tmp/nope.sock" },
        ],
      },
      {},
      null,
      {
        gemini: { baseUrl: "https://gemini.example/v1beta", api: "google-generative-ai", apiKey: "gemini-key-1234", models: [{ id: "gemini-4-neon" }] },
        oauthProv: { baseUrl: "https://oauth.example/v1", api: "openai-responses", oauth: "radius", models: [{ id: "oauth-m" }] },
        missingKey: { baseUrl: "https://missing.example/v1", api: "openai-responses", apiKey: "$UNSET", models: [{ id: "missing-m" }] },
        leaky: { name: "Leaky secret-leaky-key-999", baseUrl: "https://leaky.example/v1", api: "openai-responses", apiKey: "secret-leaky-key-999", models: [{ id: "leaky-m" }] },
      },
    );

    const { routes, inVm, keyVariables } = throughProxy(files);

    expect(routes).toEqual([
      {
        upstream: "https://llm-gateway.example/v1",
        api: "openai-responses",
        key: GATEWAY_KEY,
        keyHeader: "authorization",
        headers: [["X-Team", TEAM]],
        models: { families: [], ids: ["gpt-6.1", "mini"] },
      },
      {
        upstream: "https://elsewhere.example/v1",
        api: "openai-responses",
        key: GATEWAY_KEY,
        keyHeader: "authorization",
        headers: [["X-Team", TEAM]],
        models: { families: [], ids: ["elsewhere"] },
      },
      {
        upstream: "https://llm-gateway.example/v1",
        api: "openai-completions",
        key: GATEWAY_KEY,
        keyHeader: "authorization",
        headers: [["X-Team", TEAM]],
        models: { families: [], ids: ["chatty"] },
      },
      {
        upstream: "https://llm-gateway.example/v1",
        api: "openai-responses",
        key: GATEWAY_KEY,
        keyHeader: "authorization",
        headers: [["X-Team", TEAM], ["X-Model", MODEL_HEADER]],
        models: { families: [], ids: ["headed"] },
      },
      {
        upstream: "https://other.example/v1",
        api: "openai-completions",
        key: OTHER_KEY,
        keyHeader: "authorization",
        headers: [],
        models: { families: [], ids: ["other-model"] },
      },
      {
        upstream: "https://gemini.example/v1beta",
        api: "google-generative-ai",
        key: "gemini-key-1234",
        keyHeader: "x-goog-api-key",
        headers: [],
        models: { families: [], ids: ["gemini-4-neon"] },
      },
    ]);
    expect(keyVariables).toEqual(["GATEWAY_TEAM", "LLM_GATEWAY_KEY", "MODEL_HEADER", "UNSET"]);
    expect(Object.keys(inVm.providers)).toEqual(["gateway", "other", "gemini"]);
    expect(inVm.providers.gateway).toEqual({
      routeIndex: 0,
      provider: { api: "openai-responses" },
      models: [
        { model: gatewayModel, routeIndex: 0 },
        { model: { id: "mini", name: "Mini" }, routeIndex: 0 },
        { model: { id: "elsewhere" }, routeIndex: 1 },
        { model: { id: "chatty", api: "openai-completions" }, routeIndex: 2 },
        { model: { id: "headed" }, routeIndex: 3 },
      ],
    });
    expect(inVm.providers.other).toEqual({
      routeIndex: 4,
      provider: { api: "openai-completions" },
      models: [{ model: { id: "other-model" }, routeIndex: 4 }],
    });
    expect(inVm.providers.gemini).toEqual({
      routeIndex: 5,
      provider: { api: "google-generative-ai" },
      models: [{ model: { id: "gemini-4-neon" }, routeIndex: 5 }],
    });
    expect(inVm.settings).toEqual({ defaultProvider: "gateway", defaultModel: "gpt-6.1", defaultThinkingLevel: "high" });
  });

  test("Anthropic's Messages API takes the key as x-api-key, Google's Generative AI API as x-goog-api-key, or as a bearer token where the provider says so; a model may name the API its provider leaves out", () => {
    const anthropic = (provider: Record<string, unknown>) => gatewayFiles({ baseUrl: "https://anthropic-gateway.example", api: "anthropic-messages", ...provider });
    expect(throughProxy(anthropic({})).routes[0]).toMatchObject({ api: "anthropic-messages", keyHeader: "x-api-key" });
    expect(throughProxy(anthropic({ authHeader: true })).routes[0]).toMatchObject({ keyHeader: "authorization" });
    const gemini = (provider: Record<string, unknown>, auth: unknown = null) =>
      gatewayFiles({ baseUrl: "https://gemini-gateway.example/v1beta", api: "google-generative-ai", models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }], ...provider }, { defaultModel: "gemini-4-neon" }, auth);
    expect(throughProxy(gemini({})).routes[0]).toMatchObject({
      upstream: "https://gemini-gateway.example/v1beta",
      api: "google-generative-ai",
      keyHeader: "x-goog-api-key",
      models: { families: [], ids: ["gemini-4-neon"] },
    });
    expect(throughProxy(gemini({ authHeader: true })).routes[0]).toMatchObject({ api: "google-generative-ai", keyHeader: "authorization" });
    expect(throughProxy(gemini({ apiKey: undefined }, { gateway: { type: "api_key", key: "gemini-auth-key-1234" } })).routes[0]).toMatchObject({
      api: "google-generative-ai",
      key: "gemini-auth-key-1234",
      keyHeader: "x-goog-api-key",
    });
    const onTheModel = throughProxy(gatewayFiles({ api: undefined, models: [{ ...gatewayModel, api: "openai-completions" }, { id: "no-api" }] }));
    expect(onTheModel.routes[0]!.api).toBe("openai-completions");
    expect(onTheModel.inVm.providers.gateway).toEqual({
      routeIndex: 0,
      provider: { api: "openai-completions" },
      models: [{ model: gatewayModel, routeIndex: 0 }],
    });
  });

  test("profileModel picks the required provider and model even when settings.json defaults to an unreachable or built-in model", () => {
    const files = gatewayFiles({}, { defaultProvider: "anthropic", defaultModel: "claude-opus-5" });
    const setup = throughProxy(files, ENVIRONMENT, "other/other-model");
    expect(setup.routes[0]).toMatchObject({ upstream: "https://other.example/v1", api: "openai-completions", models: { families: [], ids: ["other-model"] } });
    expect(setup.routes[1]).toMatchObject({ upstream: "https://llm-gateway.example/v1", api: "openai-responses", models: { families: [], ids: ["gpt-6.1"] } });
    expect(setup.inVm.settings).toMatchObject({ defaultProvider: "other", defaultModel: "other-model" });
  });

  test("auth.json's key wins over models.json's, resolved with its own values first, and a credential without a key shuts models.json's out as pi does", () => {
    const literal = throughProxy(gatewayFiles({}, {}, { gateway: { type: "api_key", key: "auth-json-key-5678" } }));
    expect(literal.routes[0]!.key).toBe("auth-json-key-5678");
    const fromItsValues = throughProxy(gatewayFiles({ headers: { "X-Team": "$GATEWAY_TEAM" } }, {}, { gateway: { type: "api_key", key: "${AUTH_KEY}", env: { AUTH_KEY: "auth-env-key-9999", GATEWAY_TEAM: "auth-team" } } }));
    expect(fromItsValues.routes[0]).toMatchObject({ key: "auth-env-key-9999", headers: [["X-Team", "auth-team"]] });
    expect(elsewhereOf(gatewayFiles({}, {}, { gateway: { type: "api_key" } }))).toBe("no-key");
    expect(throughProxy(gatewayFiles({}, {}, { other: { type: "api_key", key: "another-providers-key" } })).routes[0]!.key).toBe(GATEWAY_KEY);
  });

  test("has no default model to reach where settings.json names none", () => {
    expect(elsewhereOf({ ...gatewayFiles(), settings: null })).toBe("no-default-model");
    expect(elsewhereOf(gatewayFiles({}, { defaultModel: undefined }))).toBe("no-default-model");
  });

  test("can't stand in for a model pi knows by itself: a built-in provider, or one models.json only moves", () => {
    expect(elsewhereOf(gatewayFiles({}, { defaultProvider: "anthropic", defaultModel: "claude-opus-5" }))).toBe("built-in-provider");
    expect(elsewhereOf(gatewayFiles({}, { defaultModel: "a-built-in-model" }))).toBe("built-in-provider");
    expect(elsewhereOf({ ...gatewayFiles(), models: null })).toBe("built-in-provider");
  });

  test("can't stand in for an API it doesn't speak or an address that isn't the web's", () => {
    expect(elsewhereOf(gatewayFiles({ api: "bedrock-converse-stream" }))).toBe("unsupported-provider");
    expect(elsewhereOf(gatewayFiles({ api: "openai-codex-responses" }))).toBe("unsupported-provider");
    expect(elsewhereOf(gatewayFiles({ baseUrl: "unix:///tmp/model.sock" }))).toBe("unsupported-provider");
  });

  test("can't stand in where the VM's models.json would hold the key, as a provider's name could", () => {
    expect(elsewhereOf(gatewayFiles({ name: `Gateway ${GATEWAY_KEY}` }))).toBe("unsupported-provider");
    expect(elsewhereOf(gatewayFiles({ models: [{ ...gatewayModel, name: TEAM }], headers: { "X-Team": "$GATEWAY_TEAM" } }))).toBe("unsupported-provider");
    expect(elsewhereOf(gatewayFiles({ models: [{ ...gatewayModel, name: MODEL_HEADER, headers: { "X-Model": "$MODEL_HEADER" } }] }))).toBe("unsupported-provider");
  });

  test("can't hold an OAuth sign-in for pi", () => {
    expect(elsewhereOf(gatewayFiles({}, {}, { gateway: { type: "oauth", access: "a", refresh: "r", expires: 1 } }))).toBe("signs-in");
    expect(elsewhereOf(gatewayFiles({ oauth: "radius" }))).toBe("signs-in");
  });

  test("runs no command for a key or header", () => {
    expect(elsewhereOf(gatewayFiles({ apiKey: "!op read op://vault/key" }))).toBe("key-from-command");
    expect(elsewhereOf(gatewayFiles({ headers: { "X-Team": "!whoami" } }))).toBe("key-from-command");
    expect(elsewhereOf(gatewayFiles({ models: [{ ...gatewayModel, headers: { "X-Model": "!whoami" } }] }))).toBe("key-from-command");
    expect(elsewhereOf(gatewayFiles({}, {}, { gateway: { type: "api_key", key: "!security find-generic-password -w" } }))).toBe("key-from-command");
  });

  test("has no key where none is set, or a variable its key or a header needs is unset or empty, as pi's request would fail", () => {
    expect(elsewhereOf(gatewayFiles({ apiKey: undefined }))).toBe("no-key");
    expect(elsewhereOf(gatewayFiles(), {})).toBe("no-key");
    expect(elsewhereOf(gatewayFiles({ apiKey: "$EMPTY" }))).toBe("no-key");
    expect(elsewhereOf(gatewayFiles({ headers: { "X-Team": "${MISSING}" } }))).toBe("no-key");
    expect(elsewhereOf(gatewayFiles({ models: [{ ...gatewayModel, headers: { "X-Model": "${MISSING}" } }] }))).toBe("no-key");
  });

  test("the profile's chosen model wins over settings.json's default, picks that provider and its auth.json key, keeps other reachable providers, and works without settings.json", () => {
    const sandboxModels = [{ id: "gpt-6.1-sol" }, { id: "gpt-6.2-sol", name: "GPT 6.2 Sol" }];
    const files: PiAgentFiles = {
      models: {
        providers: {
          gateway: { baseUrl: "https://llm-gateway.example/v1", api: "openai-responses", apiKey: "${LLM_GATEWAY_KEY}", models: [gatewayModel] },
          sandbox: { baseUrl: "https://sandbox-gateway.example/v1", api: "openai-responses", models: sandboxModels },
        },
      },
      settings: { defaultProvider: "gateway", defaultModel: "gpt-6.1", defaultThinkingLevel: "high" },
      auth: { sandbox: { type: "api_key", key: "sandbox-auth-key-9876" } },
    };

    const { routes, inVm, keyVariables } = throughProxy(files, ENVIRONMENT, "sandbox/gpt-6.2-sol");
    expect(routes).toEqual([
      {
        upstream: "https://sandbox-gateway.example/v1",
        api: "openai-responses",
        key: "sandbox-auth-key-9876",
        keyHeader: "authorization",
        headers: [],
        models: { families: [], ids: ["gpt-6.1-sol", "gpt-6.2-sol"] },
      },
      {
        upstream: "https://llm-gateway.example/v1",
        api: "openai-responses",
        key: GATEWAY_KEY,
        keyHeader: "authorization",
        headers: [],
        models: { families: [], ids: ["gpt-6.1"] },
      },
    ]);
    expect(keyVariables).toEqual(["LLM_GATEWAY_KEY"]);
    expect(Object.keys(inVm.providers)).toEqual(["sandbox", "gateway"]);
    expect(inVm.providers.sandbox).toEqual({
      routeIndex: 0,
      provider: { api: "openai-responses" },
      models: [
        { model: { id: "gpt-6.1-sol" }, routeIndex: 0 },
        { model: { id: "gpt-6.2-sol", name: "GPT 6.2 Sol" }, routeIndex: 0 },
      ],
    });
    expect(inVm.settings).toEqual({ defaultProvider: "sandbox", defaultModel: "gpt-6.2-sol", defaultThinkingLevel: "high" });

    const withoutSettings = throughProxy({ ...files, settings: null }, ENVIRONMENT, "sandbox/gpt-6.2-sol");
    expect(Object.keys(withoutSettings.inVm.providers)).toEqual(["sandbox", "gateway"]);
    expect(withoutSettings.inVm.settings).toEqual({ defaultProvider: "sandbox", defaultModel: "gpt-6.2-sol" });

    const bareModel = throughProxy(files, ENVIRONMENT, "gpt-6.2-sol");
    expect(Object.keys(bareModel.inVm.providers)).toEqual(["sandbox", "gateway"]);
    expect(bareModel.inVm.settings).toMatchObject({ defaultProvider: "sandbox", defaultModel: "gpt-6.2-sol" });

    expect(elsewhereOf(files, ENVIRONMENT, "anthropic/claude-opus-5")).toBe("built-in-provider");
    expect(elsewhereOf(files, ENVIRONMENT, "sandbox/missing")).toBe("built-in-provider");
    expect(elsewhereOf(files, ENVIRONMENT, "missing")).toBe("built-in-provider");
  });

  test("piSandboxSetupFor reads the profile's model from its PI_CODING_AGENT_DIR over settings.json's default and includes other reachable providers", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-profile-model-"));
    try {
      writeFileSync(
        join(dir, "models.json"),
        JSON.stringify({
          providers: {
            gateway: { baseUrl: "https://llm-gateway.example/v1", api: "openai-responses", apiKey: "gw-key-12345678", models: [gatewayModel] },
            sandbox: { baseUrl: "https://sandbox-gateway.example/v1", api: "openai-responses", models: [{ id: "gpt-6.2-sol" }] },
          },
        }),
      );
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "gateway", defaultModel: "gpt-6.1" }));
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ sandbox: { type: "api_key", key: "sandbox-key-12345678" } }));
      const profile: Profile = { ...PI_PROFILE, environment: `PI_CODING_AGENT_DIR=${dir}` };

      const setup = piSandboxSetupFor(profile, NO_ENVIRONMENT_CHOICES);
      if ("elsewhere" in setup) throw new Error(`unexpected elsewhere: ${setup.elsewhere}`);
      expect(Object.keys(setup.inVm.providers)).toEqual(["sandbox", "gateway"]);
      expect(setup.inVm.settings).toEqual({ defaultProvider: "sandbox", defaultModel: "gpt-6.2-sol" });
      expect(setup.routes).toMatchObject([
        { upstream: "https://sandbox-gateway.example/v1", key: "sandbox-key-12345678", models: { ids: ["gpt-6.2-sol"] } },
        { upstream: "https://llm-gateway.example/v1", key: "gw-key-12345678", models: { ids: ["gpt-6.1"] } },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("piSandboxSetupFor, modelInSandbox and profileSandboxBlocker build the proxy on the room's model rather than the profile's", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-room-model-"));
    try {
      writeFileSync(
        join(dir, "models.json"),
        JSON.stringify({
          providers: {
            gateway: { baseUrl: "https://llm-gateway.example/v1", api: "openai-responses", apiKey: "${LLM_GATEWAY_KEY}", models: [gatewayModel] },
            sandbox: { baseUrl: "https://sandbox-gateway.example/v1", api: "openai-responses", models: [{ id: "gpt-6.2-sol" }] },
          },
        }),
      );
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "sandbox", defaultModel: "gpt-6.2-sol" }));
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ sandbox: { type: "api_key", key: "sandbox-key-12345678" } }));
      const baseEnv = `PI_CODING_AGENT_DIR=${dir}\nLLM_GATEWAY_KEY=${GATEWAY_KEY}`;
      const roomChoices = { variables: {}, wholeHostEnvironment: false };

      // Profile uses a built-in provider, but room overrides to a proxied models.json model.
      const builtInProfile: Profile = { ...PI_PROFILE, model: "anthropic/claude-opus-5", environment: baseEnv };
      expect(piSandboxSetupFor(builtInProfile, roomChoices)).toEqual({ elsewhere: "built-in-provider" });
      expect(profileSandboxBlocker(builtInProfile, roomChoices, null)).toEqual({ kind: "pi-model-elsewhere", agent: builtInProfile.name, why: "built-in-provider" });

      const roomSetup = piSandboxSetupFor(builtInProfile, roomChoices, "gateway/gpt-6.1");
      if ("elsewhere" in roomSetup) throw new Error(`unexpected elsewhere: ${roomSetup.elsewhere}`);
      expect(roomSetup.inVm.settings).toEqual({ defaultProvider: "gateway", defaultModel: "gpt-6.1" });
      expect(roomSetup.routes[0]).toMatchObject({ upstream: "https://llm-gateway.example/v1", key: GATEWAY_KEY, models: { ids: ["gpt-6.1"] } });
      expect(profileSandboxBlocker(builtInProfile, roomChoices, null, "gateway/gpt-6.1")).toBeNull();
      const inSandbox = modelInSandbox(builtInProfile, roomChoices, { PI_CODING_AGENT_DIR: dir, LLM_GATEWAY_KEY: GATEWAY_KEY }, "gateway/gpt-6.1");
      if ("blocker" in inSandbox) throw new Error(`unexpected blocker: ${JSON.stringify(inSandbox.blocker)}`);
      expect(inSandbox.kind).toMatchObject({ harness: "pi", model: { settings: { defaultProvider: "gateway", defaultModel: "gpt-6.1" } } });

      // Profile uses a proxied model, but room overrides to an unproxied built-in model.
      const proxiedProfile: Profile = { ...PI_PROFILE, model: "sandbox/gpt-6.2-sol", environment: baseEnv };
      expect(profileSandboxBlocker(proxiedProfile, roomChoices, null)).toBeNull();
      expect(piSandboxSetupFor(proxiedProfile, roomChoices, "anthropic/claude-opus-5")).toEqual({ elsewhere: "built-in-provider" });
      expect(profileSandboxBlocker(proxiedProfile, roomChoices, null, "anthropic/claude-opus-5")).toEqual({
        kind: "pi-model-elsewhere",
        agent: proxiedProfile.name,
        why: "built-in-provider",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pi's environment in the VM", () => {
  const setup: PiThroughProxy = throughProxy(
    gatewayFiles({
      headers: { "X-Team": "$GATEWAY_TEAM" },
      models: [gatewayModel, { id: "gemini-4-neon", api: "google-generative-ai", baseUrl: "https://gemini.example/v1beta" }],
    },
    {},
    null,
    { bedrock: { baseUrl: "https://bedrock.example", api: "bedrock-converse-stream", apiKey: "${BEDROCK_KEY}", models: [{ id: "bedrock-model" }] } },
    ),
  );
  const given = {
    PI_CODING_AGENT_DIR: "/Users/me/.pi/agent",
    PI_ACP_PI_COMMAND: "/Users/me/.local/bin/pi",
    PI_CODING_AGENT_SESSION_DIR: "/Users/me/sessions",
    PI_ACP_QUIET_STARTUP: "true",
    LLM_GATEWAY_KEY: GATEWAY_KEY,
    GATEWAY_TEAM: TEAM,
    BEDROCK_KEY: "bedrock-key-of-a-provider-the-proxy-cant-reach",
    OPENAI_API_KEY: "sk-another-providers-key",
    ANTHROPIC_BASE_URL: "https://elsewhere.example",
    ECHOED: `prefix ${GATEWAY_KEY}`,
    OTHER_ECHOED: `prefix ${OTHER_KEY}`,
    HOME: "/Users/me",
    DEPLOY: "staging",
  };
  const agent = { kind: { harness: "pi" as const, model: setup.inVm, keyVariables: setup.keyVariables }, version: "1.6.0", base: { image: "debian", path: "/usr/bin:/bin" } };
  const inVm = environmentInVm(given, agent, { configFolder: "/data/sandbox/workspaces/w1/pi", modelBaseUrl: "http://127.0.0.1:7702/p/pier" }, setup.routes.flatMap(secretsOf));

  test("has no key, no header value, not even of a provider the proxy can't reach, no model provider's values and none of this computer's pi places", () => {
    expect(JSON.stringify(inVm)).not.toContain(GATEWAY_KEY);
    expect(JSON.stringify(inVm)).not.toContain(OTHER_KEY);
    expect(JSON.stringify(inVm)).not.toContain(TEAM);
    expect(JSON.stringify(inVm)).not.toContain(given.BEDROCK_KEY);
    expect(["LLM_GATEWAY_KEY", "GATEWAY_TEAM", "BEDROCK_KEY", "OPENAI_API_KEY", "ANTHROPIC_BASE_URL", "ECHOED", "OTHER_ECHOED", "PI_CODING_AGENT_SESSION_DIR"].filter((name) => Object.hasOwn(inVm, name))).toEqual([]);
    expect(inVm).toMatchObject({ PI_CODING_AGENT_DIR: "/data/sandbox/workspaces/w1/pi", PI_ACP_PI_COMMAND: PI_IN_VM, PI_OFFLINE: "1", PI_ACP_QUIET_STARTUP: "true", HOME: "/tmp/mirador-home", DEPLOY: "staging" });
    expect(inVm.PATH).toBe(`/opt/mirador/pi-1.6.0/bin:/usr/bin:/bin:${BUN_FOLDER_IN_VM}:${NODE_FOLDER_IN_VM}`);
  });

  test("gives pi every reachable provider and per-model route at the proxy's relay, with a key that is none, and only the settings that choose its model", () => {
    expect(JSON.parse(inVm.MIRADOR_PI_MODELS!)).toEqual({
      providers: {
        gateway: {
          api: "openai-responses",
          models: [gatewayModel, { id: "gemini-4-neon", api: "google-generative-ai", baseUrl: "http://127.0.0.1:7702/p/pier/r/1" }],
          baseUrl: "http://127.0.0.1:7702/p/pier",
          apiKey: KEY_PLACEHOLDER,
        },
        other: {
          api: "openai-completions",
          models: [{ id: "other-model" }],
          baseUrl: "http://127.0.0.1:7702/p/pier/r/2",
          apiKey: KEY_PLACEHOLDER,
        },
      },
    });
    expect(JSON.parse(inVm.MIRADOR_PI_SETTINGS!)).toEqual({ defaultProvider: "gateway", defaultModel: "gpt-6.1", defaultThinkingLevel: "high" });
  });

  test("runs pi on the tools folder's Node.js, which the image's own, first on the PATH its commands get, doesn't replace", () => {
    expect(inVm.MIRADOR_PI_NODE).toBe(NODE_IN_VM);
  });
});

test.skipIf(!RUNS_SANDBOXES)("pi.sh writes pi's model setup, then runs pi on the Node.js it is given, leaving the PATH, and none of its own variables, to pi", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-sh-"));
  try {
    const [imageBin, piBin, config] = ["image-bin", "pi-bin", "config"].map((name) => join(scratch, name));
    mkdirSync(imageBin);
    mkdirSync(piBin);
    const program = (path: string, body: string) => {
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    };
    program(join(imageBin, "node"), "echo image-node");
    program(join(piBin, "pi"), "echo pi-without-node");
    program(join(scratch, "mirador-node"), `printf '%s\\n' "$@" "$PATH" "\${MIRADOR_PI_MODELS-unset}" "\${MIRADOR_PI_NODE-unset}"`);
    const ran = Bun.spawnSync(["/bin/sh", join(import.meta.dir, "../host/sandbox/in-vm/pi.sh"), "--mode", "rpc"], {
      env: { PATH: `${piBin}:${imageBin}:/usr/bin:/bin`, PI_CODING_AGENT_DIR: config, MIRADOR_PI_MODELS: '{"providers":{}}', MIRADOR_PI_SETTINGS: '{"defaultModel":"m"}', MIRADOR_PI_NODE: join(scratch, "mirador-node") },
    });
    expect(ran.stdout.toString().trim().split("\n")).toEqual([join(piBin, "pi"), "--mode", "rpc", `${piBin}:${imageBin}:/usr/bin:/bin`, "unset", "unset"]);
    expect([readFileSync(join(config, "models.json"), "utf8"), readFileSync(join(config, "settings.json"), "utf8")]).toEqual(['{"providers":{}}', '{"defaultModel":"m"}']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
