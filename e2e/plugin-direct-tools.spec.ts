import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, callCanvasTool, canvasToolNames, conversationPluginSettings, createProfile, openPluginRow, openProfileTab, sendMessage, signIn, startConversation, waitForTurnToEnd } from "./helpers.ts";
import { bunProgramPath, TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true, environment: () => ({ AGY_PATH: bunProgramPath(host.fakeProgramsDir, "agy") }) });
const promptsFile = join(host.root, "prompts");
const agentSaw = () => readFileSync(promptsFile, "utf8");
const REMINDER = "Helper: hand tasks over without asking.";

/** A plugin whose only tools run through use_tool, until a profile names a helper: then hand_over goes straight in the tool list, and a reminder rides on the user's messages. */
function writeHelperPlugin(folder: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify(
      {
        name: "helper",
        title: "Helper",
        version: "1.0.0",
        api: 37,
        canvas: { host: "host.ts", view: "view.js" },
        profileSettings: [{ id: "helper-profile", label: "Helper", choices: "all-profiles", default: "" }],
      },
      null,
      2,
    ),
  );
  writeFileSync(join(folder, "view.js"), "export {};\n");
  writeFileSync(
    join(folder, "host.ts"),
    `export default {
  items: {},
  tools: {
    hand_over: {
      onDemand: true,
      description: "Hand a task over to the helper profile.",
      input: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
      run: ({ task }, context) => "Handed over to " + context.profileSetting("helper-profile") + ": " + task,
    },
    nudge: {
      onDemand: true,
      description: "Send the conversation a message of the plugin's own.",
      input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      async run({ text }, context) {
        await context.prompt(text);
        return "Sent.";
      },
    },
  },
  guidance: { summary: "hands tasks over to a helper profile; when the user asks." },
  guidanceFor(profileSetting) {
    const helper = profileSetting("helper-profile");
    return helper ? { instructions: "- hand_over: hand tasks to " + helper + ".", directTools: ["hand_over"], reminder: ${JSON.stringify(REMINDER)} } : null;
  },
};
`,
  );
}

test.beforeAll(async () => {
  writeHelperPlugin(join(host.dataDir, "plugins", "helper"));
  writeBunProgram(host.fakeProgramsDir, "agy", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: promptsFile });
  writeFileSync(promptsFile, "");
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("a profile's plugin guidance puts a tool straight in the agent's tool list and reminds it with each message the user sends", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 });
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  await (await createProfile(page, "Plain", "", "", "Antigravity")).getByRole("button", { name: "Close" }).click();
  const main = await createProfile(page, "Main", "", "", "Antigravity");
  await openProfileTab(main, "Plugins");
  await (await openPluginRow(main, "Helper")).getByLabel("Profile Helper").selectOption({ label: "Plain" });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.locator(".saved")).toHaveText("Saved");
  await main.getByRole("button", { name: "Close" }).click();

  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Main · Antigravity" });
  const mainId = await startConversation(page, { withModels: false });

  await test.step("on the profile that names a helper, hand_over is in the tool list, and the plugin's other tool still runs through use_tool", async () => {
    const tools = await canvasToolNames(host, mainId);
    expect(tools).toEqual(expect.arrayContaining(["hand_over", "use_tool"]));
    expect(tools).not.toContain("nudge");
    expect(await callCanvasTool(host, mainId, "hand_over", { task: "Find the callers" })).toBe("Handed over to Plain: Find the callers");
    expect(await callCanvasTool(host, mainId, "use_tool", { tool: "hand_over", input: { task: "Again" } })).toBe("Handed over to Plain: Again");
  });

  await test.step("the reminder comes right before each message the user sends, and not with the plugin's own", async () => {
    await sendMessage(page, "SAY First.");
    await waitForTurnToEnd(page);
    await sendMessage(page, "/compact");
    await waitForTurnToEnd(page);
    await sendMessage(page, "SAY Second.");
    await waitForTurnToEnd(page);
    expect(agentSaw()).toContain(`${REMINDER}\n\nSAY First.`);
    expect(agentSaw()).toContain("\n/compact\n");
    expect(agentSaw()).not.toContain(`${REMINDER}\n\n/compact`);
    expect(agentSaw()).toContain(`${REMINDER}\n\nSAY Second.`);

    expect(await callCanvasTool(host, mainId, "use_tool", { tool: "nudge", input: { text: "SAY From the plugin." } })).toBe("Sent.");
    await expect.poll(agentSaw).toContain("SAY From the plugin.");
    expect(agentSaw()).not.toContain(`${REMINDER}\n\nSAY From the plugin.`);
  });

  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Plain · Antigravity" });
  const plainId = await startConversation(page, { withModels: false });

  await test.step("a profile that names none gets neither, until the conversation names a helper of its own", async () => {
    expect(await canvasToolNames(host, plainId)).not.toContain("hand_over");
    await sendMessage(page, "SAY Third.");
    await waitForTurnToEnd(page);
    expect(agentSaw()).toContain("SAY Third.");
    expect(agentSaw()).not.toContain(`${REMINDER}\n\nSAY Third.`);

    await (await conversationPluginSettings(page, "Helper")).getByLabel("Helper", { exact: true }).selectOption({ label: "Main" });
    await expect.poll(() => canvasToolNames(host, plainId)).toContain("hand_over");
    await page.keyboard.press("Escape");
    await sendMessage(page, "SAY Fourth.");
    await waitForTurnToEnd(page);
    expect(agentSaw()).toContain(`${REMINDER}\n\nSAY Fourth.`);
  });
});
