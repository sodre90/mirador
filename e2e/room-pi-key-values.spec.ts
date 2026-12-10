import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, openRoomAgent, openRoomSettings, roomCard, signIn } from "./helpers.ts";
import { ScriptedModel, forgetPiAcpSessionsUnder, piProgram } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const HOST_KEY = "key-from-the-hosts-environment";
const host = new TestHost({ environment: { HOST_GATEWAY_KEY: HOST_KEY } });
const model = new ScriptedModel();
const AGENT = "Gateway pi";
const HOST_AGENT = "Host-keyed pi";
const ROOM = "Gateway";
const HOST_ROOM = "Host gateway";
const GATEWAY_KEY = "key-of-the-gateway-account";
const FALLBACK_KEY = "key-of-another-account";

test.skip(piProgram() === null, "pi is not installed");
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await model.start();
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  forgetPiAcpSessionsUnder(realpathSync(host.root));
  forgetPiAcpSessionsUnder(host.root);
  await host.cleanUp();
  model.stop();
});

/**
 * A pi agent folder of the owner's kind: the models it answers on take their key from a value of the profile, another
 * account's model, keyed in the file itself, is what pi falls back to where that value is missing, and a spare
 * account's model takes its key from another value of the profile.
 */
function gatewayPiFolder(name = "pi-agent", gatewayKeyVariable = "GATEWAY_KEY") {
  const folder = join(host.root, name);
  mkdirSync(folder, { recursive: true });
  const provider = (apiKey: string, ...ids: string[]) => ({ baseUrl: model.url, api: "openai-completions", apiKey, models: ids.map((id) => ({ id, name: id, input: ["text"] })) });
  const providers = { gateway: provider(`\${${gatewayKeyVariable}}`, "gateway-model", "gateway-mini"), fallback: provider(FALLBACK_KEY, "fallback-model"), spare: provider("${SPARE_KEY}", "spare-model") };
  writeFileSync(join(folder, "models.json"), JSON.stringify({ providers }));
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ defaultProvider: "gateway", defaultModel: "gateway-model", retry: { baseDelayMs: 100 } }));
  return folder;
}

const valueSwitch = (values: Locator, name: string) => values.getByRole("switch", { name });

async function tagAgent(page: Page, line: string, room = ROOM, agent = AGENT) {
  const composer = page.getByRole("textbox", { name: `Write in ${room}, @ tags an agent…` });
  await composer.fill(`@${agent.slice(0, 2)}`);
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${agent}` }).click();
  await composer.fill(`@${agent}\n${line}`);
  await composer.press("Enter");
  return page.locator(".room-timeline .room-entry", { hasText: line }).last().locator(".room-thread-summary");
}

test("a room's pi agent gets the value its own model's key comes from in models.json without the owner turning it on, not another provider's, and answers on that key's account", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const environment = `PI_CODING_AGENT_DIR=${gatewayPiFolder()}\nPI_OFFLINE=1\nGATEWAY_KEY=${GATEWAY_KEY}\nSPARE_KEY=key-of-a-spare-account\nDEPLOY_TOKEN=deploy`;
  const profiles = await createProfile(page, AGENT, environment, "", "pi");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, ROOM, [AGENT]);

  const settings = await openRoomSettings(page, ROOM, "Agents");
  await openRoomAgent(settings, AGENT);
  const heldBack = settings.getByRole("list", { name: `Values held back from ${AGENT}` });
  await expect(heldBack.getByRole("switch")).toHaveCount(2);
  await expect(valueSwitch(heldBack, "SPARE_KEY")).not.toBeChecked();
  await expect(valueSwitch(heldBack, "DEPLOY_TOKEN")).not.toBeChecked();
  await settings.getByText(/^Given \(\d+\)$/).click();
  await expect(valueSwitch(settings.getByRole("list", { name: `Values ${AGENT} gets from its profile` }), "GATEWAY_KEY")).toBeChecked();
  await settings.getByRole("button", { name: "Close" }).click();

  await expect(await tagAgent(page, "hello gateway")).toContainText("Echo:", { timeout: 60_000 });
  expect(model.headerValues("authorization")).toEqual([`Bearer ${GATEWAY_KEY}`]);
});

test("the owner who moves the room's pi agent to another provider's model is told it starts afresh, and once they change it, it answers on that provider's account", async ({ page }) => {
  await signIn(page, host);
  await roomCard(page, ROOM).click();
  const settings = await openRoomSettings(page, ROOM, "Agents");
  const modelOf = settings.getByRole("combobox", { name: `Model of ${AGENT}` });
  const warning = settings.locator(".room-starts-afresh");

  await test.step("another model of its own provider, which gives it the same values, applies at once", async () => {
    await modelOf.selectOption("gateway/gateway-mini");
    await expect(modelOf).toHaveValue("gateway/gateway-mini");
    await expect(warning).toHaveCount(0);
  });

  await test.step("another provider's model waits for the owner, told the agent starts afresh; Cancel keeps the model it has", async () => {
    await modelOf.selectOption("fallback/fallback-model");
    await expect(warning).toContainText(`${AGENT} starts afresh and reads the room again, once.`);
    await warning.getByRole("button", { name: "Cancel" }).click();
    await expect(warning).toHaveCount(0);
    await expect(modelOf).toHaveValue("gateway/gateway-mini");
  });

  await test.step("changed, the agent answers on the other provider's account", async () => {
    await modelOf.selectOption("fallback/fallback-model");
    await warning.getByRole("button", { name: "Change" }).click();
    await expect(warning).toHaveCount(0);
    await expect(modelOf).toHaveValue("fallback/fallback-model");
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(await tagAgent(page, "hello fallback")).toContainText("Echo:", { timeout: 60_000 });
    expect(model.headerValues("authorization").at(-1)).toBe(`Bearer ${FALLBACK_KEY}`);
  });
});

test("a room's pi agent also gets a key value that models.json reads from the host's environment, lists it in Agents settings, and respects holding it back", async ({ page }) => {
  await signIn(page, host);
  const environment = `PI_CODING_AGENT_DIR=${gatewayPiFolder("pi-agent-host-key", "HOST_GATEWAY_KEY")}\nPI_OFFLINE=1`;
  const profiles = await createProfile(page, HOST_AGENT, environment, "", "pi");
  await profiles.getByRole("button", { name: "Close" }).click();
  await createRoom(page, HOST_ROOM, [HOST_AGENT]);

  const settings = await openRoomSettings(page, HOST_ROOM, "Agents");
  await openRoomAgent(settings, HOST_AGENT);
  await settings.getByText(/^Given \(\d+\)$/).click();
  const givenList = settings.getByRole("list", { name: `Values ${HOST_AGENT} gets from its profile` });
  await expect(valueSwitch(givenList, "HOST_GATEWAY_KEY")).toBeChecked();
  await settings.getByRole("button", { name: "Close" }).click();

  await expect(await tagAgent(page, "hello host key", HOST_ROOM, HOST_AGENT)).toContainText("Echo:", { timeout: 60_000 });
  expect(model.headerValues("authorization").at(-1)).toBe(`Bearer ${HOST_KEY}`);

  // Holding the host-only key back stops the agent from receiving it on the next session.
  const holdBack = await openRoomSettings(page, HOST_ROOM, "Agents");
  await openRoomAgent(holdBack, HOST_AGENT);
  await holdBack.getByText(/^Given \(\d+\)$/).click();
  const keySwitch = valueSwitch(holdBack.getByRole("list", { name: `Values ${HOST_AGENT} gets from its profile` }), "HOST_GATEWAY_KEY");
  await keySwitch.uncheck();
  await holdBack.locator(".room-starts-afresh").getByRole("button", { name: "Change" }).click();
  await expect(keySwitch).not.toBeChecked();
  await holdBack.getByRole("button", { name: "Close" }).click();
});
