import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../host/config.ts";
import { ConversationService } from "../host/conversations.ts";
import { Hub } from "../host/hub.ts";
import { SystemNotifications } from "../host/system-notifications.ts";
import { Store } from "../host/store.ts";
import type { Conversation } from "../shared/model.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), "working-copy-ready-")));
});
afterEach(() => rm(scratch, { recursive: true, force: true }));

async function git(directory: string, args: string[]) {
  const child = Bun.spawn(["git", "-C", directory, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { stdout: stdout.trim(), exitCode };
}

async function until(condition: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(20);
  }
}

/**
 * A workspace that starts conversations in worktrees, whose setup command notes each run and then waits until `openGate`
 * is called; its agent never answers, so only the worktree's making is watched.
 */
async function worktreeWorkspace() {
  const project = join(scratch, "project");
  await mkdir(project);
  await git(project, ["-c", "init.defaultBranch=main", "init", "-q"]);
  writeFileSync(join(project, "kept.txt"), "one\n");
  await git(project, ["add", "-A"]);
  await git(project, ["commit", "-qm", "base"]);

  const runs = join(scratch, "setup-runs");
  const gate = join(scratch, "gate");
  const setup = join(scratch, "setup.ts");
  writeFileSync(
    setup,
    `import { appendFileSync, existsSync } from "node:fs";
appendFileSync(${JSON.stringify(runs)}, "run\\n");
while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(20);
`,
  );
  const command = `${process.platform === "win32" ? "& " : ""}"${process.execPath}" "${setup}"`;

  const store = new Store(":memory:");
  store.saveProfile({ id: "helper", name: "Helper", harness: "opencode", environment: "", prelaunch: "", model: null, mode: null, effort: null, bypassPermissions: false, askMode: "wait", color: null, pluginsOff: [], createdAt: 1 });
  store.insertWorkspace({ id: "w1", name: "p", path: project, defaultLaunch: { harness: "opencode", profileId: "helper" }, createdAt: 1 });
  const conversations = new ConversationService(store, new Hub(), loadConfig({ MIRADOR_DATA_DIR: join(scratch, "data") }), { unmute: () => {} } as never, { deleteConversation: () => {} } as never, { deleteConversation: () => {} } as never, new SystemNotifications(store, new Hub()));
  const agent = {
    spec: { id: "opencode", label: "opencode" },
    start: async () => ({}),
    newSession: () => new Promise(() => {}),
    prompt: () => new Promise(() => {}),
    cancel: async () => {},
    closeSession: async () => {},
  };
  (conversations as unknown as { agentProcesses: Map<string, unknown> }).agentProcesses.set("helper", agent);
  await conversations.setWorktreeSettings("w1", "worktree", command);

  const setupRuns = () => (existsSync(runs) ? readFileSync(runs, "utf8").split("\n").filter(Boolean).length : 0);
  const openGate = () => writeFileSync(gate, "");
  /** A conversation sharing `conversation`'s worktree, as one started beside it does. */
  const beside = (conversation: Conversation) => conversations.create("w1", undefined, undefined, undefined, {}, conversation.worktree);
  return { conversations, store, project, setupRuns, openGate, beside };
}

const settled = (promise: Promise<unknown>) => promise.then(() => "resolved", (error: unknown) => error);

test("callers waiting on a worktree while it is made and set up share one making, the conversations beside it too", async () => {
  const { conversations, setupRuns, openGate, beside } = await worktreeWorkspace();
  const conversation = await conversations.start("w1");
  const sibling = beside(conversation);
  const waits = [conversations.workingCopyReady(conversation.id), conversations.workingCopyReady(conversation.id), conversations.workingCopyReady(sibling.id)];
  await until(() => setupRuns() === 1);
  let ready = 0;
  waits.forEach((wait) => void wait.then(() => ready++));
  await Bun.sleep(200);
  expect(ready, "nobody is told it is ready while the setup command runs").toBe(0);

  openGate();
  await Promise.all(waits);
  expect(existsSync(conversation.worktree!.folder)).toBe(true);
  expect(setupRuns(), "the setup command ran once").toBe(1);

  await conversations.workingCopyReady(sibling.id);
  expect(setupRuns(), "a made worktree is not set up again").toBe(1);
});

test("a making that failed is forgotten, so the next caller makes the worktree again", async () => {
  const { conversations, store, project, setupRuns, openGate } = await worktreeWorkspace();
  openGate();
  const planned = await (conversations as unknown as { worktrees: { plan(workspace: unknown): Promise<NonNullable<Conversation["worktree"]>> } }).worktrees.plan(store.findWorkspace("w1"));
  // git refuses a worktree on a branch the project folder has checked out.
  await git(project, ["checkout", "-q", "-b", planned.branch]);
  const conversation = conversations.create("w1", undefined, undefined, undefined, {}, planned);

  expect(await settled(conversations.workingCopyReady(conversation.id))).toBeInstanceOf(Error);
  expect(existsSync(planned.folder)).toBe(false);

  await git(project, ["checkout", "-q", "main"]);
  await conversations.workingCopyReady(conversation.id);
  expect(existsSync(planned.folder)).toBe(true);
  expect(setupRuns()).toBe(1);
});

test("a worktree whose conversations are all deleted while it is made goes, and its waiters hear so; one a conversation still uses stays", async () => {
  const { conversations, setupRuns, openGate, beside } = await worktreeWorkspace();

  const kept = await conversations.start("w1");
  const sibling = beside(kept);
  const keptReady = conversations.workingCopyReady(kept.id);
  await until(() => setupRuns() === 1);
  conversations.delete(sibling.id);
  const lone = await conversations.start("w1");
  const loneReady = conversations.workingCopyReady(lone.id);
  await until(() => setupRuns() === 2);
  conversations.delete(lone.id);
  openGate();

  await keptReady;
  expect(existsSync(kept.worktree!.folder)).toBe(true);
  expect(await settled(loneReady)).toMatchObject({ problem: { code: "conversation-deleted-while-opening" } });
  await until(() => !existsSync(lone.worktree!.root));
});
