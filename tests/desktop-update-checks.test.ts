import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discardDownload,
  followStatuses,
  hostRunsReplacedFiles,
  installRecordNamesAnotherApp,
  markUpdatePending,
  repairInstallRecord,
  replacedFolder,
  skippedBuilds,
  takePendingUpdate,
  teamIdentifierIn,
  updateBlockedBy,
  updateRestartStopsTheHost,
  verifyArchive,
  verifyDownloadedApp,
} from "../desktop/src/core/update-checks.ts";

let channel: string;
beforeEach(() => {
  channel = mkdtempSync(join(tmpdir(), "mirador-update-checks-"));
});
afterEach(() => rmSync(channel, { recursive: true, force: true }));

test("the team comes from codesign's details, and an app signed ad hoc or not at all has none", () => {
  expect(teamIdentifierIn("Identifier=com.sodre90.mirador\nTeamIdentifier=P8NM5HKXRJ\nSealed Resources version=2\n")).toBe("P8NM5HKXRJ");
  expect(teamIdentifierIn("Signature=adhoc\nTeamIdentifier=not set\n")).toBeNull();
  expect(teamIdentifierIn("code object is not signed at all\n")).toBeNull();
});

test("an app whose own team is unknown lets no update in, and checks again later rather than refusing the build", async () => {
  expect((await verifyDownloadedApp(join(channel, "missing.tar"), join(channel, "Missing.app"))).kind).toBe("unchecked");
});

const EXEC_FILE_DEFAULT_BUFFER = 1024 * 1024;

/** Only the Mac app checks an update's archive, and Windows can't hold the long paths that make its listing big. */
const checksUpdateArchives = process.platform !== "win32";

/** macOS tar otherwise reads each file's extended attributes, which takes seconds for this many files. */
const tarWithoutMacMetadata = { ...process.env, COPYFILE_DISABLE: "1" };

/** An archive of Mirador.app holding enough files that its listing outgrows execFile's default buffer, as 0.18.0's did, then `otherFolders` after it. */
function bigAppArchive(...otherFolders: string[]) {
  const deepFolder = join(channel, "Mirador.app", "a".repeat(200), "b".repeat(200), "c".repeat(200));
  mkdirSync(deepFolder, { recursive: true });
  Array.from({ length: 1800 }, (_, index) => `file-${index}.js`).forEach((name) => writeFileSync(join(deepFolder, name), ""));
  otherFolders.forEach((folder) => mkdirSync(join(channel, folder)));
  const archive = join(channel, "update.tar");
  Bun.spawnSync(["tar", "-cf", archive, "-C", channel, "Mirador.app", ...otherFolders], { env: tarWithoutMacMetadata });
  expect(Bun.spawnSync(["tar", "-tf", archive]).stdout.length).toBeGreaterThan(EXEC_FILE_DEFAULT_BUFFER);
  return archive;
}

test.if(checksUpdateArchives)("an update's archive holding only the app passes however long its listing", async () => {
  expect(await verifyArchive(bigAppArchive(), "Mirador.app")).toEqual({ kind: "trusted" });
});

test.if(checksUpdateArchives)("an update's archive with another folder listed after its first MiB is refused", async () => {
  expect(await verifyArchive(bigAppArchive("Other.app"), "Mirador.app")).toEqual({ kind: "refused", why: "its archive holds Mirador.app, Other.app where only Mirador.app belongs" });
});

test("an update's archive that cannot be listed is not refused but checked again later, saying why", async () => {
  const verdict = await verifyArchive(join(channel, "missing.tar"), "Mirador.app");

  expect(verdict.kind).toBe("unchecked");
  expect(verdict.kind === "unchecked" && verdict.why).toStartWith("tar could not list its files: ");
});

test.if(checksUpdateArchives)("an update's archive with an entry outside the app is refused, naming it", async () => {
  const archive = join(channel, "escape.tar");
  mkdirSync(join(channel, "inner", "Mirador.app"), { recursive: true });
  writeFileSync(join(channel, "outside.txt"), "");
  Bun.spawnSync(["tar", "-cPf", archive, "-C", join(channel, "inner"), "Mirador.app", "../outside.txt"], { env: tarWithoutMacMetadata });

  expect(await verifyArchive(archive, "Mirador.app")).toEqual({ kind: "refused", why: "its archive holds ../outside.txt, outside the app" });
});

test("an update replaces the app bundle on macOS, and the folder holding the launcher on Linux", () => {
  expect(replacedFolder("/Applications/Mirador.app", "darwin")).toBe("/Applications/Mirador.app");
  expect(replacedFolder("/home/me/.local/share/com.sodre90.mirador/stable/app/bin/launcher", "linux")).toBe("/home/me/.local/share/com.sodre90.mirador/stable/app");
});

test("an app opened from a read-only copy, or kept in a folder it may not write, cannot replace itself, and says what to do", () => {
  const writable = () => true;
  const readOnly = () => false;
  expect(updateBlockedBy("/private/var/folders/x/T/AppTranslocation/ABC/d/Mirador.app", "darwin", writable)).toBe("move Mirador to Applications to update it");
  expect(updateBlockedBy("/Applications/Mirador.app", "darwin", readOnly)).toBe("Mirador cannot replace itself in /Applications");
  expect(updateBlockedBy("/Applications/Mirador.app", "darwin", writable)).toBeNull();
  expect(updateBlockedBy("/home/me/.local/share/com.sodre90.mirador/stable/app", "linux", writable)).toBeNull();
});

test("discarding a download deletes it and its prepared note, and keeps the running build's archive that patches apply to", () => {
  const extraction = join(channel, "self-extraction");
  mkdirSync(extraction);
  ["running.tar", "downloaded.tar", ".electrobun-prepared-update.json"].forEach((name) => writeFileSync(join(extraction, name), name));

  discardDownload(channel, "downloaded");

  expect(existsSync(join(extraction, "running.tar"))).toBe(true);
  expect(existsSync(join(extraction, "downloaded.tar"))).toBe(false);
  expect(existsSync(join(extraction, ".electrobun-prepared-update.json"))).toBe(false);
});

test("skipped builds are remembered across starts, and an unreadable list skips nothing", () => {
  skippedBuilds(channel).add("bad1");
  skippedBuilds(channel).add("bad2");
  skippedBuilds(channel).add("bad1");

  expect(["bad1", "bad2", "good"].map(skippedBuilds(channel).has)).toEqual([true, true, false]);
  writeFileSync(join(channel, "mirador-skipped-updates.json"), "{not json");
  expect(skippedBuilds(channel).has("bad1")).toBe(false);
});

test("an update is remembered until the start that follows it, and only that start is told", () => {
  const file = join(channel, "desktop-update-pending");

  expect(takePendingUpdate(file)).toBe(false);
  markUpdatePending(file);
  expect(takePendingUpdate(file)).toBe(true);
  expect(takePendingUpdate(file)).toBe(false);
});

test("only a host running the copy inside the app, started in the background, is reloaded after an update", () => {
  expect(hostRunsReplacedFiles(true, true, "background")).toBe(true);
  expect(hostRunsReplacedFiles(true, false, "background")).toBe(false);
  expect(hostRunsReplacedFiles(true, true, "owned")).toBe(false);
  expect(hostRunsReplacedFiles(false, true, "background")).toBe(false);
  expect(hostRunsReplacedFiles(true, true, "external")).toBe(false);
});

test("the restart into an update stops the host the app started, and a background host running the app's copy, and no other", () => {
  expect(updateRestartStopsTheHost(true, "owned")).toBe(true);
  expect(updateRestartStopsTheHost(false, "owned")).toBe(true);
  expect(updateRestartStopsTheHost(true, "background")).toBe(true);
  expect(updateRestartStopsTheHost(false, "background")).toBe(false);
  expect(updateRestartStopsTheHost(true, "external")).toBe(false);
  expect(updateRestartStopsTheHost(true, "stopped")).toBe(false);
});

const recordAt = (appBundle: string) => writeFileSync(join(channel, ".electrobun-uninstall.json"), JSON.stringify({ identifier: "com.sodre90.mirador", app_bundle_path: appBundle }));
const recordedApp = () => JSON.parse(readFileSync(join(channel, ".electrobun-uninstall.json"), "utf8")).app_bundle_path;

/** The helper stands in as a shell script, which Windows can't run; only macOS repairs the record anyway. */
const hasPosixShell = process.platform !== "win32";

/** An app whose bundled helper notes each run, and records the app the way Electrobun's --bootstrap-install does, unless told to fail. */
function appWithHelper(records: boolean) {
  const app = join(channel, "Moved", "Mirador.app");
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  const helper = join(app, "Contents", "Resources", "uninstall");
  const record = records ? `printf '{"app_bundle_path":"%s"}' '${app}' > "$2/.electrobun-uninstall.json"` : "exit 1";
  writeFileSync(helper, `#!/bin/sh\necho "$@" >> '${join(channel, "helper-runs")}'\n${record}\n`, { mode: 0o755 });
  const runs = () => (existsSync(join(channel, "helper-runs")) ? readFileSync(join(channel, "helper-runs"), "utf8").trim().split("\n") : []);
  return { app, runs };
}

test("an install record naming another place than the app needs repair, and one naming the app, or none, or an unreadable one does not", () => {
  expect(installRecordNamesAnotherApp(channel, "/Users/me/Applications/Mirador.app")).toBe(false);
  recordAt("/Users/me/Applications/Mirador.app");
  expect(installRecordNamesAnotherApp(channel, "/Users/me/Applications/Mirador.app")).toBe(false);
  recordAt("/private/tmp/mount/Mirador.app");
  expect(installRecordNamesAnotherApp(channel, "/Users/me/Applications/Mirador.app")).toBe(true);
  writeFileSync(join(channel, ".electrobun-uninstall.json"), "{not json");
  expect(installRecordNamesAnotherApp(channel, "/Users/me/Applications/Mirador.app")).toBe(false);
});

test.if(hasPosixShell)("a record left at a place the app has moved from is rewritten by the helper inside the app, which then is not run again", async () => {
  const { app, runs } = appWithHelper(true);
  recordAt("/private/tmp/mount/Mirador.app");

  await repairInstallRecord(channel, app);
  await repairInstallRecord(channel, app);

  expect(recordedApp()).toBe(app);
  expect(runs()).toEqual([`--bootstrap-install ${channel} --quiet`]);
});

test.if(hasPosixShell)("a helper that cannot rewrite the record leaves the app starting, and warns that it cannot update itself", async () => {
  const { app, runs } = appWithHelper(false);
  recordAt("/private/tmp/mount/Mirador.app");
  const warn = spyOn(console, "warn").mockImplementation(() => {});

  await repairInstallRecord(channel, app);

  expect(runs()).toHaveLength(1);
  expect(recordedApp()).toBe("/private/tmp/mount/Mirador.app");
  expect(warn).toHaveBeenCalledWith(`Mirador could not record that it now lives in ${app}, so it cannot update itself there`);
  warn.mockRestore();
});

test("statuses the updater gave out before the app listened reach it first, then each new one, and none twice", () => {
  const history = ["Update to 0.4.2 failed during validating"];
  let notify = (_entry: string) => {};
  const heard: string[] = [];

  followStatuses({ getStatusHistory: () => [...history], onStatusChange: (listener) => (notify = listener) }, (entry) => heard.push(entry));
  notify("Update downloaded");

  expect(heard).toEqual(["Update to 0.4.2 failed during validating", "Update downloaded"]);
});

const SIGNED_AS_MIRADOR = "Identifier=com.sodre90.mirador\nTeamIdentifier=P8NM5HKXRJ";

/** A codesign first on PATH that names Mirador's team for any app, and answers --verify with the given exit code. */
function fakeCodesign(verifyExitCode: number) {
  const bin = join(channel, "bin");
  mkdirSync(bin, { recursive: true });
  const script = `#!/bin/sh\nif [ "$1" = "--verify" ]; then echo "verify said ${verifyExitCode}" >&2; exit ${verifyExitCode}; fi\nprintf '${SIGNED_AS_MIRADOR.replace("\n", "\\n")}\\n' >&2\n`;
  writeFileSync(join(bin, "codesign"), script, { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;
}

const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
});

/** A downloaded build's archive holding just Mirador.app at the given version. */
function buildArchive(version: string) {
  const contents = join(channel, "build", "Mirador.app", "Contents");
  mkdirSync(contents, { recursive: true });
  writeFileSync(join(contents, "Info.plist"), `<plist><dict><key>CFBundleShortVersionString</key>\n<string>${version}</string></dict></plist>`);
  const archive = join(channel, "build.tar");
  Bun.spawnSync(["tar", "-cf", archive, "-C", join(channel, "build"), "Mirador.app"], { env: tarWithoutMacMetadata });
  return archive;
}

const RUNNING_APP = "/Applications/Mirador.app";

test.if(hasPosixShell)("a download signed by the same team, with the same identifier and the version published, is trusted", async () => {
  fakeCodesign(0);

  expect(await verifyDownloadedApp(buildArchive("0.6.0"), RUNNING_APP, "0.6.0")).toEqual({ kind: "trusted" });
});

test.if(hasPosixShell)("a download of another version than the one published is refused, saying which", async () => {
  fakeCodesign(0);

  expect(await verifyDownloadedApp(buildArchive("0.5.9"), RUNNING_APP, "0.6.0")).toEqual({ kind: "refused", why: "it is version 0.5.9, not 0.6.0" });
});

test.if(hasPosixShell)("a download whose signature codesign finds invalid is refused, and one codesign could not check is checked again later", async () => {
  fakeCodesign(1);
  expect(await verifyDownloadedApp(buildArchive("0.6.0"), RUNNING_APP, "0.6.0")).toEqual({ kind: "refused", why: "codesign --verify says: verify said 1" });

  fakeCodesign(2);
  expect(await verifyDownloadedApp(buildArchive("0.6.0"), RUNNING_APP, "0.6.0")).toEqual({ kind: "unchecked", why: "codesign --verify says: verify said 2" });
});

test.if(hasPosixShell)("an error reading codesign -dv on a verified extracted app returns unchecked instead of permanently refusing it", async () => {
  const bin = join(channel, "bin-dv-fail");
  mkdirSync(bin, { recursive: true });
  const script = `#!/bin/sh
if [ "$1" = "--verify" ]; then exit 0; fi
if [ "$2" = "${RUNNING_APP}" ]; then printf '${SIGNED_AS_MIRADOR.replace("\n", "\\n")}\\n' >&2; exit 0; fi
echo "resource temporarily unavailable" >&2
exit 1
`;
  writeFileSync(join(bin, "codesign"), script, { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;

  expect(await verifyDownloadedApp(buildArchive("0.6.0"), RUNNING_APP, "0.6.0")).toEqual({
    kind: "unchecked",
    why: "codesign -dv could not read its signature: resource temporarily unavailable",
  });
});
