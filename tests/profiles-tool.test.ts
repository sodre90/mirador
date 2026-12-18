import { expect, test } from "bun:test";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { CanvasMcpEndpoints } from "../host/canvas/mcp.ts";
import { MODELS_LISTED_PER_PROFILE } from "../host/canvas/profiles-tool.ts";
import type { CanvasService } from "../host/canvas/service.ts";
import type { ConversationService } from "../host/conversations.ts";
import type { Profile } from "../shared/model.ts";
import { storeWithConversation } from "./canvas-plugin-host.ts";

const SECRET_IN_ENVIRONMENT = "sk-ant-never-shown-0a34";

const profile = (id: string, name: string, harness: Profile["harness"], choices: Partial<Profile> = {}): Profile => ({
  id,
  name,
  harness,
  environment: `ANTHROPIC_API_KEY=${SECRET_IN_ENVIRONMENT}`,
  prelaunch: `echo ${SECRET_IN_ENVIRONMENT}`,
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
  ...choices,
});

const modelOption = (currentValue: string, models: { value: string; name: string }[]): SessionConfigOption[] => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue, options: models },
];

const CLAUDE_MODELS = [
  { value: "default", name: "Default (recommended)" },
  { value: "opus", name: "Opus" },
  { value: "haiku", name: "Haiku" },
];

/**
 * The canvas server of conversation c1, on the "Personal" Claude Code profile, beside a "Work" Claude Code profile
 * whose latest conversation listed Claude's models, and a Codex profile that has run none. The agent of a profile asked
 * by name answers with `askedChoices`, null when it couldn't start; `answeredBefore` holds what agents answered when
 * asked earlier, by profile id.
 */
function canvasServer(askedChoices: SessionConfigOption[] | null = null, answeredBefore: Record<string, SessionConfigOption[]> = {}) {
  const store = storeWithConversation();
  store.saveProfile(profile("personal", "Personal", "claude", { model: "opus", effort: "high" }));
  store.saveProfile(profile("work", "Work", "claude", { model: "haiku" }));
  store.saveProfile(profile("codex1", "ChatGPT plan", "codex"));
  const c1 = store.findConversation("c1")!;
  store.updateConversation({ ...c1, profileId: "personal", configOptions: modelOption("opus", CLAUDE_MODELS) });
  store.insertConversation({ ...c1, id: "c2", profileId: "work", configOptions: modelOption("haiku", CLAUDE_MODELS), updatedAt: 2 });
  const asked: string[] = [];
  const conversations = {
    profileChoices: async (profileId: string) => {
      asked.push(profileId);
      return askedChoices;
    },
    lastKnownProfileChoices: (profileId: string) => answeredBefore[profileId] ?? store.latestConfigOptionsOf(profileId),
  } as unknown as ConversationService;
  const endpoints = new CanvasMcpEndpoints({ canvas: {} as CanvasService, conversations, assetsOrigin: "http://127.0.0.1:4601", store });
  const mcpRequest = async (method: string, params: Record<string, unknown>) => {
    const response = await endpoints.handle(
      "c1",
      new Request("http://127.0.0.1/mcp/c1", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const body = await response.text();
    return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? body).result;
  };
  const callProfiles = async (args: Record<string, unknown> = {}) => {
    const result = await mcpRequest("tools/call", { name: "profiles", arguments: args });
    return { text: result.content[0].text as string, isError: result.isError === true };
  };
  return { store, asked, mcpRequest, callProfiles };
}

const claudeModels = CLAUDE_MODELS.map(({ value, name }) => ({ id: value, name }));

test("an agent lists every profile with its agent, the model and effort it starts on, the models its agent offered, and which one it runs on", async () => {
  const { text, isError } = await canvasServer().callProfiles();

  expect(isError).toBe(false);
  expect(JSON.parse(text)).toEqual({
    profiles: [
      { name: "ChatGPT plan", agent: "Codex", model: null, effort: null, models: null },
      { name: "Personal", agent: "Claude Code", model: { id: "opus", name: "Opus" }, effort: "high", thisConversation: true, models: claudeModels },
      { name: "Work", agent: "Claude Code", model: { id: "haiku", name: "Haiku" }, effort: null, models: claudeModels },
    ],
  });
});

test("every profile's models are named as its agent last answered when asked, over what an older conversation on it listed", async () => {
  const renamed = [{ value: "default", name: "Default (recommended)" }, { value: "opus", name: "deepseek-v4.1-flash" }, { value: "haiku", name: "qwen4-35b-a3b" }];
  const { text } = await canvasServer(null, { work: modelOption("haiku", renamed) }).callProfiles();

  expect(JSON.parse(text).profiles.find(({ name }: { name: string }) => name === "Work")).toEqual({
    name: "Work",
    agent: "Claude Code",
    model: { id: "haiku", name: "qwen4-35b-a3b" },
    effort: null,
    models: renamed.map(({ value, name }) => ({ id: value, name })),
  });
});

test("a profile's environment and pre-launch command, which hold its keys, never reach the agent", async () => {
  const { callProfiles } = canvasServer(modelOption("gpt-5", [{ value: "gpt-5", name: "GPT-5" }]));

  for (const args of [{}, { profile: "ChatGPT plan" }, { model: "haiku" }]) expect((await callProfiles(args)).text).not.toContain(SECRET_IN_ENVIRONMENT);
});

test("the description steers the agent to this conversation's profile or one the user named, as another may sign in to the user's work account", async () => {
  const { mcpRequest } = canvasServer();
  const { tools } = await mcpRequest("tools/list", {});
  const description = (tools as { name: string; description: string }[]).find(({ name }) => name === "profiles")?.description;

  expect(description).toContain("such as the user's work one: take one other than this conversation's only when the user named it or a plugin's settings chose it");
});

test("a model filter lists only the models whose id or name holds it, in any case", async () => {
  const { text } = await canvasServer().callProfiles({ model: "HAIKU" });

  expect(JSON.parse(text).profiles.map(({ name, models }: { name: string; models: unknown }) => ({ name, models }))).toEqual([
    { name: "ChatGPT plan", models: null },
    { name: "Personal", models: [{ id: "haiku", name: "Haiku" }] },
    { name: "Work", models: [{ id: "haiku", name: "Haiku" }] },
  ]);
});

test("a profile named in any case is listed alone, with the models its agent offers now", async () => {
  const { asked, callProfiles } = canvasServer(modelOption("gpt-5", [{ value: "gpt-5", name: "GPT-5" }, { value: "gpt-5-mini", name: "GPT-5 mini" }]));

  expect(JSON.parse((await callProfiles({ profile: "chatgpt PLAN" })).text)).toEqual({
    profiles: [{ name: "ChatGPT plan", agent: "Codex", model: null, effort: null, models: [{ id: "gpt-5", name: "GPT-5" }, { id: "gpt-5-mini", name: "GPT-5 mini" }] }],
  });
  expect(asked).toEqual(["codex1"]);
});

test("a named profile whose agent doesn't answer keeps the models its latest conversation listed", async () => {
  const { callProfiles } = canvasServer(null);

  expect(JSON.parse((await callProfiles({ profile: "Work" })).text).profiles).toEqual([{ name: "Work", agent: "Claude Code", model: { id: "haiku", name: "Haiku" }, effort: null, models: claudeModels }]);
});

test("a profile name that matches none hears which profiles there are", async () => {
  expect(await canvasServer().callProfiles({ profile: "Team" })).toEqual({ text: 'No profile is called "Team". The profiles: ChatGPT plan, Personal, Work.', isError: true });
});

test("an agent that offers hundreds of models lists the first of them and how many more there are, for the model filter to narrow", async () => {
  const { store, callProfiles } = canvasServer();
  const manyModels = Array.from({ length: MODELS_LISTED_PER_PROFILE + 470 }, (_, index) => ({ value: `provider/model-${index}`, name: `Model ${index}` }));
  store.saveProfile(profile("open1", "Open", "opencode"));
  store.insertConversation({ ...store.findConversation("c1")!, id: "c3", harness: "opencode", profileId: "open1", configOptions: modelOption("provider/model-0", manyModels) });

  const open = JSON.parse((await callProfiles()).text).profiles.find(({ name }: { name: string }) => name === "Open");
  expect(open.models).toHaveLength(MODELS_LISTED_PER_PROFILE);
  expect(open.moreModels).toBe(470);

  const narrowed = JSON.parse((await callProfiles({ model: "model-49" })).text).profiles.find(({ name }: { name: string }) => name === "Open");
  expect(narrowed).toMatchObject({ models: [{ id: "provider/model-49", name: "Model 49" }, { id: "provider/model-490", name: "Model 490" }, ...Array(9).fill(expect.anything())] });
  expect(narrowed.moreModels).toBeUndefined();
});
