import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, openRoomAgent, openRoomSettings, signIn } from "./helpers.ts";
import { ScriptedModel, forgetPiAcpSessionsUnder, piProgram } from "./scripted-model.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();
const model = new ScriptedModel();
const AGENT = "Gateway pi";
const ROOM = "Gateway";
const GATEWAY_KEY = "key-of-the-gateway-account";
const FALLBACK_KEY = "key-of-another-account";

test.skip(piProgram() === null, "pi is not installed");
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
 * A pi agent folder of the owner's kind: the model it answers on takes its key from a value of the profile, another
 * account's model, keyed in the file itself, is what pi falls back to where that value is missing, and a spare
 * account's model takes its key from another value of the profile.
 */
function gatewayPiFolder() {
  const folder = join(host.root, "pi-agent");
  mkdirSync(folder, { recursive: true });
  const provider = (apiKey: string, id: string) => ({ baseUrl: model.url, api: "openai-completions", apiKey, models: [{ id, name: id, input: ["text"] }] });
  const providers = { gateway: provider("${GATEWAY_KEY}", "gateway-model"), fallback: provider(FALLBACK_KEY, "fallback-model"), spare: provider("${SPARE_KEY}", "spare-model") };
  writeFileSync(join(folder, "models.json"), JSON.stringify({ providers }));
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ defaultProvider: "gateway", defaultModel: "gateway-model", retry: { baseDelayMs: 100 } }));
  return folder;
}

const valueSwitch = (values: Locator, name: string) => values.getByRole("switch", { name });

async function tagAgent(page: Page, line: string) {
  const composer = page.getByRole("textbox", { name: `Write in ${ROOM}, @ tags an agent…` });
  await composer.fill(`@${AGENT.slice(0, 2)}`);
  await page.getByRole("listbox", { name: "Agents and people of the room" }).getByRole("option", { name: `@${AGENT}` }).click();
  await composer.fill(`@${AGENT}\n${line}`);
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
