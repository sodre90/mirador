import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { dshHomeOf, findDeepseek, quoteForWindowsBatch, runDeepseekCommand } from "../host/acp/deepseek-program.ts";
import { harnessSpec, installedHarnesses, isDeepseekAuthError, launchEnvironment, loginCommand, refuseUnrunnableDeepseek, sessionMeta, sessionSystemPrompt } from "../host/acp/harnesses.ts";
import { canvasInstructions, canvasUseGuidance, titleGuidance } from "../host/canvas/guidance.ts";
import { canvasServerInstructions } from "../host/canvas/mcp.ts";
import { canvasToolAskedFor, isPreAllowedCanvasTool } from "../host/canvas/permission.ts";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { modelInSandbox } from "../host/sandbox/sandbox-control.ts";
import { deepseekSessionExists, sessionStoreKeyFor } from "../host/session-transcripts.ts";
import { Store } from "../host/store.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { isUpdatableHarness } from "../shared/agent-updates.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { harnessForks, harnessLabels, harnessRewinds, type Profile } from "../shared/model.ts";
import { heldToAskingInRooms, NO_ENVIRONMENT_CHOICES } from "../shared/room-agent-setup.ts";
import { isHeldConfigPath, runsInSandbox } from "../shared/sandbox.ts";
import { canHoldSideChatsToReading } from "../shared/side-chats.ts";
import { buildTimeline } from "../shared/timeline.ts";
import { readableToolTitle } from "../shared/tool-title.ts";
import { harnessSteers } from "../web/busy-sending.ts";
import { fakeProgram } from "./fake-program.ts";
import { removeOnceFree } from "./remove-once-free.ts";

const skipOnWindows = process.platform === "win32" ? test.skip : test;
/** Mirador also looks in the installer's folders, so a machine with its own dsh there cannot show an absent one. */
const skipWhereDeepseekIsInstalled = findDeepseek("") !== null ? test.skip : test;

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "mirador-deepseek-unit-")));
afterAll(() => removeOnceFree(scratch));

const deepseekProfile = {
  id: "p-deepseek-1234",
  name: "Work",
  harness: "deepseek",
  environment: "",
  prelaunch: "",
  model: null,
  mode: null,
  effort: null,
  bypassPermissions: false,
  askMode: "wait",
  color: null,
  pluginsOff: [],
  createdAt: 1,
} as Profile;
const origin = "http://127.0.0.1:4601";
const posixShell = { kind: "posix", program: "/bin/sh" } as const;

function withPath<T>(path: string, run: () => T): T {
  const saved = process.env.PATH;
  const savedDsh = process.env.DSH_PATH;
  process.env.PATH = path;
  delete process.env.DSH_PATH;
  try {
    return run();
  } finally {
    process.env.PATH = saved;
    if (savedDsh === undefined) delete process.env.DSH_PATH;
    else process.env.DSH_PATH = savedDsh;
  }
}

const folderWithDsh = () => {
  const folder = mkdtempSync(join(scratch, "dsh-bin-"));
  return { folder, program: fakeProgram(folder, "dsh", "") };
};

test("DeepSeek Harness runs as dsh --profile acp", () => {
  const { folder, program } = folderWithDsh();
  const spec = withPath(folder, () => harnessSpec(deepseekProfile, ""));
  expect(spec.command).toEqual([program, "--profile", "acp"]);
  expect(spec.label).toBe("DeepSeek Harness (Work)");
  expect(spec.startsOneAtATime).toBe(false);
  expect(harnessLabels.deepseek).toBe("DeepSeek Harness");
});

test("a profile's DSH_PATH is the dsh DeepSeek Harness runs and signs in with, as it is", () => {
  const profile = { ...deepseekProfile, environment: "DSH_PATH=/opt/other/dsh" };
  expect(harnessSpec(profile, "").command).toEqual(["/opt/other/dsh", "--profile", "acp"]);
  const env = launchEnvironment("deepseek", profile, "");
  expect(loginCommand("deepseek", env, posixShell, true).slice(-2)).toEqual(["/opt/other/dsh", "web"]);
  expect(loginCommand("deepseek", env, posixShell, false).slice(-3)).toEqual(["/opt/other/dsh", "web", "--no-open"]);
});

skipOnWindows("dsh is looked up on the profile's PATH, not only the host's", () => {
  const { folder, program } = folderWithDsh();
  const empty = mkdtempSync(join(scratch, "dsh-none-"));
  const profile = { ...deepseekProfile, environment: `PATH=${folder}${delimiter}${empty}` };
  expect(withPath(empty, () => harnessSpec(profile, "")).command[0]).toBe(program);
});

skipWhereDeepseekIsInstalled("without a dsh program the agent does not start and says DeepSeek Harness is not installed", () => {
  const empty = mkdtempSync(join(scratch, "dsh-none-"));
  const error = withPath(empty, () => {
    try {
      harnessSpec(deepseekProfile, "");
    } catch (caught) {
      return caught;
    }
  });
  expect(error).toBeInstanceOf(HostProblemError);
  expect((error as HostProblemError).problem).toEqual({ code: "deepseek-not-installed" });
});

test("DeepSeek Harness counts as installed when dsh is on PATH", () => {
  const { folder } = folderWithDsh();
  expect(withPath(folder, () => installedHarnesses("")).includes("deepseek")).toBe(true);
});

test("DeepSeek Harness gets canvas instructions and optional canvas use guidance through the canvas MCP server", () => {
  expect(canvasServerInstructions("deepseek", "often", origin, { toolNames: [], instructions: [], often: [] })).toBe(
    `${canvasInstructions(origin)}\n\n${canvasUseGuidance()}\n\n${titleGuidance()}`,
  );
  expect(canvasServerInstructions("deepseek", "as-needed", origin, { toolNames: [], instructions: [], often: [] })).toBe(
    `${canvasInstructions(origin)}\n\n${titleGuidance()}`,
  );
  expect(sessionMeta("deepseek", "often", { canvasAssetsOrigin: origin })).toBeUndefined();
  expect(sessionSystemPrompt("deepseek", "often")).toBeUndefined();
});

test("DeepSeek Harness capabilities reflect its ACP contract", () => {
  expect(harnessForks.deepseek).toBe(false);
  expect(harnessRewinds.deepseek).toBe(false);
  expect(harnessSteers.deepseek).toBe(false);
  expect(canHoldSideChatsToReading("deepseek")).toBe(false);
  expect(heldToAskingInRooms("deepseek")).toBe(false);
  expect(isUpdatableHarness("deepseek")).toBe(false);
  expect(runsInSandbox("deepseek")).toBe(false);
  expect(isHeldConfigPath(".dsh/config.yaml")).toBe(true);
});

test("DeepSeek Harness sandbox check reports the coming-soon agent blocker", () => {
  const check = modelInSandbox(deepseekProfile, NO_ENVIRONMENT_CHOICES, {});
  expect(check).toEqual({ blocker: { kind: "agent-kind-coming", agent: "Work", harness: "deepseek" } });
});

test("dshHomeOf and sessionStoreKeyFor follow DSH_HOME, ignore blank values, respect Windows USERPROFILE, and default to ~/.dsh", () => {
  const fakeHome = join(scratch, "fake-home");
  expect(dshHomeOf({ HOME: fakeHome })).toBe(join(fakeHome, ".dsh"));
  expect(dshHomeOf({ HOME: fakeHome, DSH_HOME: "   " })).toBe(join(fakeHome, ".dsh"));
  expect(dshHomeOf({ HOME: fakeHome, DSH_HOME: "~/custom-dsh" })).toBe(resolve(join(fakeHome, "custom-dsh")));
  expect(dshHomeOf({ HOME: fakeHome, DSH_HOME: "/opt/dsh-home" })).toBe(resolve("/opt/dsh-home"));
  expect(dshHomeOf({ HOME: "/git-bash-home", USERPROFILE: "/win-home" }, undefined, "win32")).toBe(join("/win-home", ".dsh"));
  expect(dshHomeOf({ HOME: "/posix-home", USERPROFILE: "/win-home" }, undefined, "darwin")).toBe(join("/posix-home", ".dsh"));
  expect(sessionStoreKeyFor("deepseek", { HOME: fakeHome })).toBe(`deepseek:${join(fakeHome, ".dsh")}`);
  expect(sessionStoreKeyFor("deepseek", { HOME: fakeHome, DSH_HOME: join(scratch, "alt-dsh") })).toBe(`deepseek:${resolve(join(scratch, "alt-dsh"))}`);
  expect(dshHomeOf({})).toBe(join(homedir(), ".dsh"));
});

test("quoteForWindowsBatch leaves plain flags alone and quotes paths with spaces, parentheses and trailing backslashes", () => {
  expect(quoteForWindowsBatch("--profile")).toBe("--profile");
  expect(quoteForWindowsBatch("acp")).toBe("acp");
  expect(quoteForWindowsBatch("C:\\Users\\Jane Doe\\.mirador\\rooms-workspace.patch.yml")).toBe('"C:\\Users\\Jane Doe\\.mirador\\rooms-workspace.patch.yml"');
  expect(quoteForWindowsBatch("canvas(show)")).toBe('"canvas(show)"');
  expect(quoteForWindowsBatch("C:\\Users\\Jane Doe\\")).toBe('"C:\\Users\\Jane Doe\\\\"');
});

test("refuseUnrunnableDeepseek rejects a dsh launcher that exits 0 with no output (Node < 24)", async () => {
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));

  const silent = fakeProgram(mkdtempSync(join(scratch, "dsh-silent-")), "dsh", "");
  const refused = await refuseUnrunnableDeepseek({ ...baseEnv, DSH_PATH: silent }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(HostProblemError);
  expect((refused as HostProblemError).problem.code).toBe("deepseek-needs-newer-node");

  const working = fakeProgram(mkdtempSync(join(scratch, "dsh-ok-")), "dsh", 'console.log("0.3.0-rc.3");');
  expect(await runDeepseekCommand(working, ["--version"], baseEnv)).toMatchObject({ status: 0, stdout: expect.stringContaining("0.3.0-rc.3") });
  await expect(refuseUnrunnableDeepseek({ ...baseEnv, DSH_PATH: working })).resolves.toBeUndefined();

  const failing = fakeProgram(mkdtempSync(join(scratch, "dsh-fail-")), "dsh", "process.exit(1);");
  expect(await runDeepseekCommand(failing, ["--version"], baseEnv)).toMatchObject({ status: 1, stdout: "" });
  await expect(refuseUnrunnableDeepseek({ ...baseEnv, DSH_PATH: failing })).resolves.toBeUndefined();
});

test("isDeepseekAuthError recognises missing credentials, account sign-in errors and HTTP 401", () => {
  expect(isDeepseekAuthError('llm-deepseek: no API key for provider route "deepseek-official"')).toBe(true);
  expect(isDeepseekAuthError("Sign in to DeepSeek to use the account provider.")).toBe(true);
  expect(isDeepseekAuthError("llm-deepseek: the API key resolved from DEEPSEEK_API_KEY is blank")).toBe(true);
  expect(isDeepseekAuthError("HTTP 401 Authentication Fails")).toBe(true);
  expect(isDeepseekAuthError("Connection reset by peer")).toBe(false);
});

test("deepseekSessionExists finds persisted v4 session logs and encodes special characters without glob expansion", async () => {
  const dshHome = join(scratch, "sessions-home");
  const sessionDir = join(dshHome, "sessions", "--tmp-ws--", "7eb4eec7-25e4-4b12-90f4-a33d78fc68e5");
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(sessionDir, "session.v4.jsonl.zstd"), "stub");

  expect(await deepseekSessionExists(dshHome, "7eb4eec7-25e4-4b12-90f4-a33d78fc68e5")).toBe(true);
  expect(await deepseekSessionExists(dshHome, "*")).toBe(false);
  expect(await deepseekSessionExists(dshHome, "missing-session")).toBe(false);
  expect(await deepseekSessionExists(dshHome, "../escape")).toBe(false);
  expect(await deepseekSessionExists(dshHome, "")).toBe(false);
});

test("DeepSeek Harness canvas tool calls render as canvas · show and toolCallId-only permission lookups resolve prior tool_call reports", () => {
  const toolCall = { toolCallId: "call_1", title: "mcp__canvas__show", kind: "other" as const };
  const updates = [
    { sessionUpdate: "tool_call", ...toolCall, status: "in_progress", rawInput: { title: "Diagram", html: "<p>hi</p>" } },
    { sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed" },
  ] as SessionUpdate[];
  const [block] = buildTimeline(updates.map((update, seq) => ({ seq, at: seq, event: { type: "acp", update } })));
  expect(block?.kind).toBe("tool");
  expect(readableToolTitle((block as { title: string }).title, {})).toBe("canvas · show");

  // dsh-acp sends only { toolCallId } in session/request_permission for built-in tools; Mirador resolves prior tool_call reports by id.
  const asked = canvasToolAskedFor({ toolCallId: "call_1" }, [toolCall]);
  expect(asked).toBe("show");
  expect(isPreAllowedCanvasTool(asked, [])).toBe(true);
});

test("continuing an external DeepSeek Harness session falls back to session/resume when loadSession is absent", async () => {
  const dataDir = mkdtempSync(join(scratch, "adopt-data-"));
  const projectDir = mkdtempSync(join(scratch, "adopt-proj-"));
  const store = new Store(":memory:");
  const profile: Profile = {
    id: "dsh-adopt",
    name: "DeepSeek",
    harness: "deepseek",
    environment: "",
    prelaunch: "",
    model: null,
    mode: null,
    effort: null,
    bypassPermissions: false,
    askMode: "wait",
    color: null,
    pluginsOff: [],
    createdAt: 1,
  };
  store.saveProfile(profile);
  const workspace = {
    id: "w-dsh-adopt",
    name: "app",
    path: projectDir,
    defaultLaunch: { harness: "deepseek" as const, profileId: profile.id },
    createdAt: 1,
  };
  store.insertWorkspace(workspace);
  const hub = new Hub();
  const config = loadConfig({ ...process.env, MIRADOR_DATA_DIR: dataDir });
  const conversations = new ConversationService(store, hub, config, {} as never, {} as never, { mute() {} } as never, new SystemNotifications(store, hub));

  const resumedIds: string[] = [];
  const fakeAgent = {
    spec: { id: "deepseek" as const, label: "DeepSeek Harness (DeepSeek)", environment: {} },
    start: async () => ({ agentCapabilities: { sessionCapabilities: { close: {}, list: {}, resume: {} } } }),
    listSessions: async () => ({
      sessions: [
        { sessionId: "dsh-folder", cwd: projectDir, title: "In project folder" },
        { sessionId: "dsh-wt", cwd: join(dataDir, "worktrees", "app-00000000", "wt-1"), title: "In old worktree" },
      ],
    }),
    resumeSession: async ({ sessionId }: { sessionId: string }) => {
      resumedIds.push(sessionId);
      return { configOptions: [] };
    },
    closeSession: async () => {},
    stop: async () => ({ kind: "stopped" as const }),
  };
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set(profile.id, fakeAgent);

  // Agents without session/load hide unadopted worktree sessions because session/resume requires the exact original cwd.
  const listed = await conversations.listSessionsInWorkspace(workspace.id, { harness: "deepseek", profileId: profile.id });
  expect(listed.sessions.map((session) => session.sessionId)).toEqual(["dsh-folder"]);

  // Direct adopt() of a DeepSeek worktree session refuses immediately without leaving a pending-adoption conversation behind.
  await expect(
    conversations.adopt(
      workspace.id,
      { harness: "deepseek", profileId: profile.id },
      { sessionId: "dsh-wt", title: "In old worktree", inWorktree: true },
      "continue",
    ),
  ).rejects.toMatchObject({ problem: { code: "agent-cannot-load-sessions", agent: "DeepSeek Harness" } });
  expect(store.listConversations()).toHaveLength(0);

  const adopted = await conversations.adopt(
    workspace.id,
    { harness: "deepseek", profileId: profile.id },
    { sessionId: "dsh-session-42", title: "Earlier session", inWorktree: false },
    "continue",
  );
  // adopt() triggers ensureSession() immediately, which resumes the session without requiring loadSession.
  const openedId = await (conversations as unknown as { ensureSession(id: string): Promise<string> }).ensureSession(adopted.id);
  expect(openedId).toBe("dsh-session-42");
  expect(resumedIds).toEqual(["dsh-session-42"]);
  expect(store.pendingAdoptionOf(adopted.id)).toBeNull();

  // DeepSeek auth errors surface authRequired: true so Mirador offers Log in.
  (conversations as unknown as { recordTurnFailure(id: string, error: unknown, sent: boolean, spent: Record<string, unknown>): unknown }).recordTurnFailure(
    adopted.id,
    new Error('llm-deepseek: no API key for provider route "deepseek-official"'),
    true,
    {},
  );
  const lastError = store.listEvents(adopted.id).at(-1)?.event;
  expect(lastError).toMatchObject({ type: "error", authRequired: true });

  // Even after DeepSeek has recorded a turn, canFork stays false so Fork isn't offered.
  store.appendEvent(adopted.id, { type: "user-message", text: "Hi" });
  store.appendEvent(adopted.id, { type: "turn-end", stopReason: "end_turn" });
  expect(conversations.canFork(adopted.id)).toBe(false);
  expect(() => conversations.fork(adopted.id)).toThrow();

  // Direct adopt(..., "fork") refuses immediately without leaving an unusable pending-adoption conversation behind.
  const countBeforeFork = store.listConversations().length;
  await expect(
    conversations.adopt(
      workspace.id,
      { harness: "deepseek", profileId: profile.id },
      { sessionId: "dsh-session-99", title: "Fork attempt", inWorktree: false },
      "fork",
    ),
  ).rejects.toMatchObject({
    problem: { code: "agent-cannot-fork-sessions", agent: "DeepSeek Harness" },
  });
  expect(store.listConversations()).toHaveLength(countBeforeFork);
});
