import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fakeMicrophone } from "./fake-microphone.ts";
import { addWorkspace, createProfile, dictateInto, openSettings, signIn, useOwnVoiceServer, voiceSection } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";
import { toneWav } from "./wav.ts";

test.use(fakeMicrophone);

/** `opencode` here is the fake agent, asking for a token as Codex does with `ASK FORM`, and writing what came back to a file. */
const host = new TestHost({ fakePrograms: true });
const formAnswers = () => join(host.root, "form-answers");
const SECRET = "s3cret-token-4217";
const SECRET_FIELD = "Your answer, which goes to the agent and stays out of the conversation";
const POINTED_TO_THE_SCREEN = "The agent is asking for a secret. Type your answer on the screen.";
const secretField = (title: string) => ({ type: "string", title, _meta: { codex: { isOther: false, isSecret: true } } });
/** The first message asks for the token; once its reply is read, a lone "thank you" ends the conversation. */
const said = () => [`ASK FORM ${JSON.stringify({ token: secretField("Your API token") })}`, "Thank you."];

let heard = 0;
/** Every sentence the reply voice was asked to say, in order. */
let spoken: string[] = [];

const voiceServer = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString();
    if (request.url!.endsWith("/audio/transcriptions")) {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify({ text: said()[heard++] ?? "Too many.", language: "en" }));
    }
    if (request.url!.endsWith("/chat/completions")) {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "The agent answered." }, finish_reason: "stop" }] }));
    }
    spoken.push(JSON.parse(body).input);
    response.setHeader("content-type", "audio/wav");
    response.end(toneWav(0.2));
  });
});

test.beforeAll(async () => {
  await new Promise<void>((resolve) => voiceServer.listen(0, "127.0.0.1", resolve));
  writeBunProgram(host.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts"), FAKE_ACP_FORM_ANSWERS: formAnswers() });
  await host.start();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
  voiceServer.close();
});

const voiceAddress = () => `http://127.0.0.1:${(voiceServer.address() as AddressInfo).port}/v1`;

test("with Keep talking, a secret the agent asks for is left to the screen: pointed to once, never listened for, and the reply read once it is typed", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "voice", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: "voice · opencode" });
  await page.getByRole("button", { name: "+ New conversation" }).click();

  const settings = await openSettings(page, "Voice");
  await useOwnVoiceServer(voiceSection(settings, "When you speak"), "Speech recognition", { url: voiceAddress(), model: "whisper-turbo" });
  await useOwnVoiceServer(voiceSection(settings, "Translating and summing up"), "Voice model", { url: voiceAddress(), model: "gemma" });
  const replies = voiceSection(settings, "When the agent replies");
  await useOwnVoiceServer(replies, "Read aloud", { url: voiceAddress(), model: "kokoro", voice: "af_heart" });
  await replies.getByLabel("Keep talking").check();
  await expect(replies.getByRole("status")).toHaveText("Saved.");
  await settings.getByRole("button", { name: "Close" }).click();

  const composer = page.locator(".composer:visible");
  const dictate = composer.getByRole("button", { name: "Dictate" });
  await dictateInto(composer, said()[0]!, () => heard);
  spoken = [];
  await composer.locator("textarea").press("Enter");

  await test.step("the question isn't read aloud: the screen is pointed to once, and the microphone stays closed", async () => {
    await expect.poll(() => spoken, { timeout: 30_000 }).toEqual([POINTED_TO_THE_SCREEN]);
    await page.waitForTimeout(3_000);
    expect(spoken, "said only once").toEqual([POINTED_TO_THE_SCREEN]);
    expect(heard, "nothing was listened for").toBe(1);
    await expect(dictate).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("typed on the screen, the secret reaches the agent, and its reply is read before the microphone opens again", async () => {
    const ask = page.locator(".ask:visible");
    await ask.getByLabel(SECRET_FIELD).fill(SECRET);
    await ask.getByLabel(SECRET_FIELD).press("Enter");
    await expect.poll(() => spoken.slice(1), { timeout: 30_000 }).toEqual(["The agent answered."]);
    expect(JSON.parse(readFileSync(formAnswers(), "utf8"))).toEqual({ action: "accept", content: { token: SECRET } });
    await expect.poll(() => heard, { timeout: 30_000 }).toBe(2);
    await expect(dictate).toHaveAttribute("aria-pressed", "false", { timeout: 30_000 });
    expect(spoken.join(" ")).not.toContain(SECRET);
  });
});
