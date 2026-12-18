import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, callCanvasTool, createProfile, openProfiles, openProfileTab, signIn, startConversation } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

const host = new TestHost({ fakePrograms: true });
const SECRET = "never-shown-to-agents-0a34";
const OFFERS_MODELS = "FAKE_ACP_MODES=1\nFAKE_ACP_MODELS=1";

test.beforeAll(async () => {
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("an agent lists Mirador's profiles to choose one to delegate to, with the models each one's agent offers, and never their environment", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const personal = await createProfile(page, "Personal", `${OFFERS_MODELS}\nSOME_KEY=${SECRET}`, "", "opencode");
  await personal.getByRole("button", { name: "Close" }).click();
  const work = await createProfile(page, "Work", `${OFFERS_MODELS}\nFAKE_ACP_EXTRA_MODEL=work-only\nSOME_KEY=${SECRET}`, "", "opencode");
  await work.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Personal · opencode" });
  const conversationId = await startConversation(page);
  const claudeLikeModels = [
    { id: "default", name: "Default (recommended)" },
    { id: "opus", name: "Opus" },
    { id: "haiku", name: "Haiku" },
  ];
  const modelsOfPersonal = async () => JSON.parse(await callCanvasTool(host, conversationId, "profiles", {})).profiles.find(({ name }: { name: string }) => name === "Personal").models;
  const renamedOpus = [claudeLikeModels[0], { id: "opus", name: "Opus 4.7" }, claudeLikeModels[2]];

  await test.step("every profile, its own marked, with the models its agent offered when its editor asked it", async () => {
    const listed = async () => {
      const text = await callCanvasTool(host, conversationId, "profiles", {});
      expect(text).not.toContain(SECRET);
      return JSON.parse(text);
    };
    await expect.poll(listed, { timeout: 30_000 }).toEqual({
      profiles: [
        expect.objectContaining({ name: "Claude Code", agent: "Claude Code", model: null, effort: null }),
        { name: "Personal", agent: "opencode", model: null, effort: null, thisConversation: true, models: claudeLikeModels },
        { name: "Work", agent: "opencode", model: null, effort: null, models: [...claudeLikeModels, { id: "work-only", name: "work-only" }] },
      ],
    });
  });

  await test.step("a profile named alone, with the models its agent offers when asked", async () => {
    const named = await callCanvasTool(host, conversationId, "profiles", { profile: "work" });
    expect(named).not.toContain(SECRET);
    expect(JSON.parse(named)).toEqual({ profiles: [{ name: "Work", agent: "opencode", model: null, effort: null, models: [...claudeLikeModels, { id: "work-only", name: "work-only" }] }] });
  });

  await test.step("once a profile's environment renames a model, every profile is listed with the name its agent gives it now, not the one its conversation was offered", async () => {
    const dialog = await openProfiles(page);
    await dialog.locator(".profile-list li", { hasText: "Personal" }).click();
    await openProfileTab(dialog, "Launch");
    await dialog.getByRole("button", { name: "Edit environment" }).click();
    await dialog.getByLabel("Environment", { exact: true }).fill(`${OFFERS_MODELS}\nFAKE_ACP_OPUS_NAME="Opus 4.7"\nSOME_KEY=${SECRET}`);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByText("Saved")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect.poll(modelsOfPersonal, { timeout: 30_000 }).toEqual(renamedOpus);
  });

  await test.step("the names its agent gave stay once Mirador restarts, before anything asks it again", async () => {
    await host.stop();
    await host.start();
    expect(await modelsOfPersonal()).toEqual(renamedOpus);
  });
});
