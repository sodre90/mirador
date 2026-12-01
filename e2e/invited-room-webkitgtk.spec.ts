import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, inviteIntoRoom, joinRoom, nameMachine, nameOwnProfile, reachedAtOwnPort, signIn } from "./helpers.ts";
import { TestHost, writeBunProgram } from "./test-host.ts";

/**
 * The Linux desktop app runs on the system's WebKitGTK, where `'self'` in a sandboxed opaque-origin frame's CSP
 * matches nothing across every directive (scripts, styles, fonts, images, and `ws:` sockets). Chromium and Playwright's
 * WebKit build allow them anyway, so only WebKitGTK catches an invited room rendering as a blank white page.
 */
const miniBrowser = ["x86_64-linux-gnu", "aarch64-linux-gnu"].map((triplet) => `/usr/lib/${triplet}/webkit2gtk-4.1/MiniBrowser`).find(existsSync);

const owners = new TestHost({ fakePrograms: true, environment: reachedAtOwnPort });
const visitors = new TestHost();

test.skip(!miniBrowser, "needs WebKitGTK's MiniBrowser, which the Linux test image has");

test.beforeAll(async () => {
  const version = execFileSync("xvfb-run", ["-a", miniBrowser!, "--version"], { encoding: "utf8" }).split("\n").find((line) => line.startsWith("WebKitGTK"));
  console.log(`Shown in ${version}: an engine without the opaque-origin 'self' quirk would pass this on the old relay policy too.`);
  writeBunProgram(owners.fakeProgramsDir, "opencode", join(import.meta.dirname, "fake-acp-agent.ts"));
  await Promise.all([owners.start(), visitors.start()]);
});

test.afterAll(async () => {
  await Promise.all([owners.stop(), visitors.stop()]);
  await Promise.all([owners.cleanUp(), visitors.cleanUp()]);
});

test("in WebKitGTK, an invited room loads its bundle, opens its relayed socket, and joins the room instead of showing a blank page", async ({ page, browser }) => {
  await signIn(page, owners);
  await nameOwnProfile(page, "Ann");
  await nameMachine(page, "Ann's machine");
  const profiles = await createProfile(page, "Builder", "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await addWorkspace(page, owners.projectDir, "Builder · opencode");
  await createRoom(page, "Workshop", ["Builder"]);
  const invite = await inviteIntoRoom(page, "Workshop");

  const visitor = await browser.newPage();
  await signIn(visitor, visitors);
  await nameOwnProfile(visitor, "Dora");
  await addWorkspace(visitor, visitors.projectDir);
  const join = await joinRoom(visitor, invite);
  await expect(join).toHaveCount(0);
  await expect(visitor.frameLocator('iframe[title="Ann\'s machine"]').getByRole("heading", { name: "# Workshop" })).toBeVisible();
  const joinedHash = new URL(visitor.url()).hash;
  expect(joinedHash).toMatch(/^#\/j\/[\w-]+\/[\w-]+$/);
  await visitor.close();

  const hereCount = page.locator(".room-here-count");
  await expect(hereCount).toHaveText("1 here");

  const browserProcess = spawn("xvfb-run", ["-a", miniBrowser!, `${visitors.authUrl}${joinedHash}`], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: "1" },
  });
  try {
    // Only a live RoomsOnlyApp inside the sandboxed relay frame opens its WebSocket and sends room.subscribe, making Dora appear here.
    await expect(hereCount).toHaveText("2 here", { timeout: 30_000 });
  } finally {
    try {
      process.kill(-browserProcess.pid!, "SIGTERM");
    } catch {
      // xvfb-run that failed at once took its process group with it.
    }
  }
});
