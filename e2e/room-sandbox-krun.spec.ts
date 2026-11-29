import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addWorkspace, createProfile, createRoom, openRoomSettings, openSettings, signIn } from "./helpers.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost({
  fakePrograms: true,
  environment: () => ({ ANTHROPIC_BASE_URL: "http://127.0.0.1:9", MIRADOR_SANDBOX: fakePodman(), MIRADOR_KVM: kvm(), MIRADOR_SELINUX_ENFORCE: join(host.root, "no-selinux") }),
});
const fakeFolder = () => join(host.root, "fake-podman");
const fakePodman = () => join(fakeFolder(), "podman");
const kvm = () => join(host.root, "kvm");
const podmanCalls = () => join(host.root, "podman-calls");

test.describe.configure({ mode: "serial" });
test.skip(process.platform !== "linux", "Podman's light VMs run on Linux only.");

/** Rootless Podman with krun installed beside it, whose base image is there already and whose installs succeed. */
function writeFakeEngine() {
  mkdirSync(fakeFolder(), { recursive: true });
  writeFileSync(
    fakePodman(),
    `#!/bin/sh
echo "$*" >> '${podmanCalls()}'
case "$1" in
  info) echo '{"host":{"security":{"rootless":true}}}' ;;
  ps|images|pod) echo '[]' ;;
esac
`,
  );
  chmodSync(fakePodman(), 0o755);
  writeFileSync(join(fakeFolder(), "krun"), "#!/bin/sh\n");
  chmodSync(join(fakeFolder(), "krun"), 0o755);
  const claude = join(host.fakeProgramsDir, "claude");
  writeFileSync(claude, `#!/bin/sh\necho "2.1.330 (Claude Code)"\n`);
  chmodSync(claude, 0o755);
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(host.fakeProgramsDir, { recursive: true });
  writeFakeEngine();
  writeFileSync(kvm(), "");
  mkdirSync(host.projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", host.projectDir]);
  await host.start();
  const page = await browser.newPage();
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const profiles = await createProfile(page, "Builder", "ANTHROPIC_API_KEY=sk-e2e-krun-profile-key", "", "Claude Code");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.close();
});
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const sandboxSwitch = (dialog: Locator) => dialog.getByRole("switch", { name: "Run the agents in a sandbox" });

async function sandboxSettings(page: Page) {
  const settings = await openSettings(page, "Agents");
  return { settings, section: settings.locator(".sandbox-engine-settings"), engine: settings.getByRole("combobox", { name: "Run sandboxes with" }) };
}

async function roomKind(page: Page, room: string) {
  await createRoom(page, room, ["Builder"], { workspace: "project" });
  const dialog = await openRoomSettings(page, room, "Permissions");
  return { dialog, kind: dialog.locator(".room-sandbox-kind") };
}

const LIGHT_VM = "Runs in a light VM of its own on this computer, made with Podman and krun.";
const NO_KVM = "Light VMs need KVM: /dev/kvm is missing here, or Mirador's user can't open it. Turn on virtualization in the firmware, or add the user to the kvm group.";

test("a sandbox in a light VM of krun says it has a VM of its own, and turns on without asking about the kernel", async ({ page }) => {
  await signIn(page, host);
  const { settings, section, engine } = await sandboxSettings(page);
  await expect(engine.locator("option")).toHaveText(["Podman with krun", "Podman"]);
  await expect(engine).toHaveValue("podman-krun");
  await expect(section.locator(".sandbox-engine-environment")).toHaveText("MIRADOR_SANDBOX chooses the program as Mirador starts.");
  await settings.getByRole("button", { name: "Close" }).click();

  const { dialog, kind } = await roomKind(page, "In a light VM");
  await expect(kind).toHaveText(LIGHT_VM);
  await expect(kind).not.toHaveClass(/shares-kernel/);
  await sandboxSwitch(dialog).click();
  await expect(sandboxSwitch(dialog)).toBeChecked();
  await expect(dialog.locator(".room-sandbox-shared-kernel")).toBeHidden();
  await expect(dialog.locator(".room-sandbox-setup")).toHaveText("Set up on this computer.");
  await dialog.getByRole("button", { name: "Close" }).click();

  await sandboxSettings(page);
  await engine.selectOption("podman");
  await expect(section.locator(".sandbox-engine-next-start")).toHaveText("Mirador switches to Podman when it restarts. Until then its sandboxes run with Podman with krun.");
});

test("Podman's containers chosen over the light VMs MIRADOR_SANDBOX's podman offers run the sandboxes once Mirador restarts", async ({ page }) => {
  await host.restart();
  await signIn(page, host);
  const { settings, section, engine } = await sandboxSettings(page);
  await expect(engine).toHaveValue("podman");
  await expect(section.locator(".sandbox-engine-next-start")).toHaveCount(0);
  await settings.getByRole("button", { name: "Close" }).click();

  const { dialog, kind } = await roomKind(page, "In a container");
  await expect(kind).toHaveText("Runs in a Podman container, which shares this computer's Linux kernel: weaker than a VM.");
  await expect(kind).toHaveClass(/shares-kernel/);
  await dialog.getByRole("button", { name: "Close" }).click();

  await test.step("the room turned on in a light VM asks before its agents run in a container", async () => {
    const turnedOnInVm = await openRoomSettings(page, "In a light VM", "Permissions");
    const warning = turnedOnInVm.locator(".room-sandbox-shared-kernel");
    await expect(sandboxSwitch(turnedOnInVm)).toBeChecked();
    await expect(warning).toContainText("The agents' turns fail until you allow it.");
    await warning.getByRole("button", { name: "Allow the container" }).click();
    await expect(warning).toBeHidden();
    await turnedOnInVm.getByRole("button", { name: "Close" }).click();
  });

  await sandboxSettings(page);
  await engine.selectOption("podman-krun");
  await expect(section.locator(".sandbox-engine-next-start")).toHaveText("Mirador switches to Podman with krun when it restarts. Until then its sandboxes run with Podman.");
});

test("a chosen krun whose KVM Mirador's user can't open stays chosen, and Settings and the room tell why it runs no sandbox", async ({ page }) => {
  rmSync(kvm());
  await host.restart();
  await signIn(page, host);
  const { settings, section, engine } = await sandboxSettings(page);
  await expect(engine).toHaveValue("podman-krun");
  await expect(engine.locator("option")).toHaveText(["Podman with krun: can't run sandboxes here", "Podman"]);
  await expect(section.locator(".sandbox-engine-why-not")).toHaveText(NO_KVM);
  await settings.getByRole("button", { name: "Close" }).click();

  const { dialog } = await roomKind(page, "Without KVM");
  await expect(dialog.locator(".room-sandbox-reasons li")).toHaveText([NO_KVM]);
});
