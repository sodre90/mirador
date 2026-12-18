import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, TerminalTab } from "../shared/model.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { workspaceSandbox, type SandboxSetting } from "../shared/sandbox.ts";
import { Hub, type BrowserSocket } from "../host/hub.ts";
import type { SandboxShell, ShellInSandbox } from "../host/sandbox/sandboxes.ts";
import { SandboxNotReady } from "../host/sandbox/vm-launcher.ts";
import { Store } from "../host/store.ts";
import { NO_SHELL_IN_SANDBOX_NOTE, RESTARTED_NOTE, STARTING_SANDBOX_NOTE, TerminalService } from "../host/terminals.ts";
import { removeOnceFree } from "./remove-once-free.ts";

const onWindows = process.platform === "win32";
const SANDBOX_ON: SandboxSetting = { on: true, workFreely: true, allowsSharedKernel: false, network: "closed", alsoReaches: [], baseImage: null, setup: [], env: {}, keepsCaches: true };
const originalShell = process.env.SHELL;
const originalHome = process.env.HOME;

let workspaceDir: string;
let store: Store;
let hub: Hub;
let terminals: TerminalService;
let sandbox: FakeSandbox;

/** Stands in for a sandbox's VM: each shell it is asked for is `sh` on this computer, told apart by a value only it gives. */
class FakeSandbox {
  readonly asked: ShellInSandbox[] = [];
  readonly endedInside: string[] = [];
  readonly gone: string[] = [];
  cannotStart: SandboxNotReady | null = null;
  starting: Promise<void> = Promise.resolve();
  foreground: string | null = null;

  shell = async (asked: ShellInSandbox): Promise<SandboxShell> => {
    this.asked.push(asked);
    await this.starting;
    if (this.cannotStart) throw this.cannotStart;
    return {
      command: ["/bin/sh"],
      environment: { PATH: process.env.PATH ?? "", WHERE: "in-the-fake-vm", PS1: "vm$ " },
      foregroundCommand: async () => this.foreground,
      endInside: async () => void this.endedInside.push(asked.conversationId),
      gone: () => void this.gone.push(asked.conversationId),
    };
  };
}

const conversation = (id: string, more: Partial<Conversation> = {}): Omit<Conversation, "position"> => ({
  id,
  workspaceId: "w1",
  harness: "claude",
  profileId: null,
  title: id,
  titleSetByUser: false,
  acpSessionId: null,
  askMode: "wait",
  bypassPermissions: false,
  status: "idle",
  statusDetail: null,
  openInTerminal: null,
  contextUsage: null,
  queuedMessages: [],
  usageLimit: null,
  jobWaits: [],
  planUsageAlerts: [],
  asyncTasks: [],
  waitingFor: null,
  pendingRequest: null,
  lastWords: null,
  activity: null,
  configOptions: [],
  createdAt: 1,
  updatedAt: 1,
  ...more,
});

function fakeBrowser(conversationId: string) {
  const received: ServerMessage[] = [];
  const socket = {
    data: { isOwner: true, subscriptions: new Set<string>(), terminalConversationId: null },
    send: (payload: string) => received.push(JSON.parse(payload)),
  } as unknown as BrowserSocket;
  hub.add(socket);
  terminals.attach(socket, conversationId);
  return { socket, received };
}

const outputOf = (received: ServerMessage[]) => received.flatMap((message) => (message.type === "terminal.output" ? [message.data] : [])).join("");

const lastTabs = (received: ServerMessage[]): TerminalTab[] => received.findLast((message) => message.type === "terminals.listed")?.tabs ?? [];

async function eventually<T>(read: () => T, isDone: (value: T) => boolean, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (!isDone(read()) && Date.now() < deadline) await Bun.sleep(20);
  return read();
}

const outputContaining = (received: ServerMessage[], text: string) => eventually(() => outputOf(received), (output) => output.includes(text));

const typing = (terminalId: string, line: string) => terminals.input(terminalId, `${line}\r`);

/** What a shell says of where it runs: the fake VM's value there, and nothing of it on this computer. */
const sayWhere = "echo runs-${WHERE:-on-this-computer}-$((1+1))";

function newTerminals() {
  terminals = new TerminalService(hub, store, 50);
  terminals.startsSandboxShellsWith(sandbox.shell);
}

async function restartHost() {
  await terminals.shutdown();
  newTerminals();
}

beforeEach(() => {
  workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), "mirador-sandbox-terminals-")));
  process.env.SHELL = "/bin/sh";
  process.env.HOME = workspaceDir;
  store = new Store(":memory:");
  store.insertWorkspace({ id: "w1", name: "project", path: workspaceDir, defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1 });
  store.setWorkspaceSandbox("w1", SANDBOX_ON);
  store.insertConversation(conversation("inside", { inSandbox: true }));
  store.insertConversation(conversation("outside"));
  hub = new Hub();
  sandbox = new FakeSandbox();
  newTerminals();
});

afterEach(async () => {
  await terminals.shutdown();
  process.env.SHELL = originalShell;
  process.env.HOME = originalHome;
  await removeOnceFree(workspaceDir);
});

test.skipIf(onWindows)("a sandboxed conversation's terminal runs the shell its sandbox gives, in the conversation's folder, in a tab named after that shell, while another's of the workspace runs here", async () => {
  const browser = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);
  expect(lastTabs(browser.received).map(({ name }) => name)).toEqual(["bash"]);
  expect(outputOf(browser.received)).toContain(STARTING_SANDBOX_NOTE);
  typing(opened.terminalId, sayWhere);
  expect(await outputContaining(browser.received, "runs-in-the-fake-vm-2")).toContain("runs-in-the-fake-vm-2");
  expect(sandbox.asked).toEqual([{ owner: workspaceSandbox("w1"), allowsSharedKernel: false, conversationId: "inside", workingDirectory: workspaceDir }]);

  const other = fakeBrowser("outside");
  const here = terminals.open("outside", 80, 24);
  typing(here.terminalId, sayWhere);
  expect(await outputContaining(other.received, "runs-on-this-computer-2")).toContain("runs-on-this-computer-2");
  expect(lastTabs(other.received).map(({ name }) => name)).toEqual(["sh"]);
  expect(sandbox.asked).toHaveLength(1);
});

test.skipIf(onWindows)("where its sandbox can't start, a sandboxed conversation's terminal says why and stays without a shell, never one of this computer, until it is closed", async () => {
  sandbox.cannotStart = new SandboxNotReady({ kind: "could-not-start", cause: "the VM ran out of memory" });
  const browser = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);

  const said = await outputContaining(browser.received, NO_SHELL_IN_SANDBOX_NOTE);
  expect(said).toContain("the VM ran out of memory");
  typing(opened.terminalId, sayWhere);
  await Bun.sleep(300);
  expect(outputOf(browser.received)).not.toContain("runs-");
  expect(lastTabs(browser.received).map(({ id }) => id)).toEqual([opened.tabId]);

  await terminals.closeUnlessBusy(browser.socket, opened.terminalId);
  expect(lastTabs(browser.received)).toEqual([]);
  expect(store.listTerminalTabs("inside")).toEqual([]);
});

test.skipIf(onWindows)("with no sandboxes given to the terminals, a sandboxed conversation's terminal says so and starts no shell", async () => {
  terminals = new TerminalService(hub, store, 50);
  const browser = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);

  await outputContaining(browser.received, NO_SHELL_IN_SANDBOX_NOTE);
  typing(opened.terminalId, sayWhere);
  await Bun.sleep(300);
  expect(outputOf(browser.received)).not.toContain("runs-");
});

test.skipIf(onWindows)("after a restart, a sandboxed conversation's tabs come back with shells in its sandbox, and say why where it can't start then", async () => {
  const before = fakeBrowser("inside");
  const first = terminals.open("inside", 80, 24);
  typing(first.terminalId, "echo before-$((1+1))");
  await outputContaining(before.received, "before-2");

  await restartHost();
  const after = fakeBrowser("inside");
  expect(lastTabs(after.received).map(({ id }) => id)).toEqual([first.tabId]);
  typing(first.terminalId, sayWhere);
  await outputContaining(after.received, "runs-in-the-fake-vm-2");
  terminals.replay(after.socket, first.terminalId);
  const history = after.received.flatMap((message) => (message.type === "terminal.replayed" ? [message.data] : [])).at(-1)!;
  expect(history.indexOf(RESTARTED_NOTE)).toBeGreaterThan(history.indexOf("before-2"));
  expect(sandbox.asked).toHaveLength(2);

  sandbox.cannotStart = new SandboxNotReady({ kind: "unavailable", why: "turned-off" });
  await restartHost();
  const later = fakeBrowser("inside");
  expect(lastTabs(later.received).map(({ id }) => id)).toEqual([first.tabId]);
  await outputContaining(later.received, NO_SHELL_IN_SANDBOX_NOTE);
  typing(first.terminalId, sayWhere);
  await Bun.sleep(300);
  expect(outputOf(later.received)).not.toContain("runs-");
}, 15_000);

test.skipIf(onWindows)("a conversation that leaves its sandbox has its shells there ended and closed, and keeps the one it had on this computer", async () => {
  const browser = fakeBrowser("outside");
  const here = terminals.open("outside", 80, 24);
  store.setInSandbox(["outside"], true);
  const there = terminals.open("outside", 80, 24);
  typing(there.terminalId, sayWhere);
  await outputContaining(browser.received, "runs-in-the-fake-vm-2");

  store.setInSandbox(["outside"], false);
  terminals.conversationsLeftSandbox(["outside"]);

  const left = await eventually(() => lastTabs(browser.received), (tabs) => tabs.length === 1);
  expect(left.map(({ id }) => id)).toEqual([here.tabId]);
  expect(sandbox.endedInside).toEqual(["outside"]);
  expect(await eventually(() => sandbox.gone, (gone) => gone.length === 1)).toEqual(["outside"]);
  expect(store.listTerminalTabs("outside").map(({ id }) => id)).toEqual([here.tabId]);
});

test.skipIf(onWindows)("the tabs the last run left a conversation that left its sandbox since are forgotten, so none comes back on this computer", async () => {
  const before = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);
  typing(opened.terminalId, sayWhere);
  await outputContaining(before.received, "runs-in-the-fake-vm-2");
  await restartHost();

  store.setInSandbox(["inside"], false);
  terminals.conversationsLeftSandbox(["inside"]);

  const after = fakeBrowser("inside");
  expect(lastTabs(after.received)).toEqual([]);
  expect(store.listTerminalTabs("inside")).toEqual([]);
  expect(sandbox.asked).toHaveLength(1);
});

test.skipIf(onWindows)("a terminal closed while its sandbox starts never gets a shell, and the sandbox is told the one it started is gone", async () => {
  let started!: () => void;
  sandbox.starting = new Promise((resolve) => (started = resolve));
  const browser = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);

  await terminals.close(opened.terminalId);
  expect(lastTabs(browser.received)).toEqual([]);
  started();

  expect(await eventually(() => sandbox.gone, (gone) => gone.length === 1)).toEqual(["inside"]);
  expect(outputOf(browser.received)).not.toContain("vm$");
});

test.skipIf(onWindows)("closing a sandboxed terminal unless busy asks its sandbox what runs there: a command named keeps it, and none closes it", async () => {
  const browser = fakeBrowser("inside");
  const opened = terminals.open("inside", 80, 24);
  typing(opened.terminalId, sayWhere);
  await outputContaining(browser.received, "runs-in-the-fake-vm-2");

  sandbox.foreground = "gradle";
  await terminals.closeTabUnlessBusy(browser.socket, opened.tabId);
  expect(browser.received.findLast((message) => message.type === "terminal.busy")).toEqual({ type: "terminal.busy", terminalId: opened.terminalId, command: "gradle", tabId: opened.tabId });
  expect(lastTabs(browser.received)).toHaveLength(1);

  sandbox.foreground = null;
  await terminals.closeUnlessBusy(browser.socket, opened.terminalId);
  expect(await eventually(() => lastTabs(browser.received), (tabs) => tabs.length === 0)).toEqual([]);
  expect(await eventually(() => sandbox.gone, (gone) => gone.length === 1)).toEqual(["inside"]);
});

test.skipIf(onWindows)("a sandboxed workspace's conversation in a worktree, which its sandbox doesn't see, keeps a shell of this computer", async () => {
  const worktree = join(workspaceDir, "worktree");
  mkdirSync(worktree);
  store.insertConversation(conversation("in-worktree", { inSandbox: true, worktree: { id: "wt1", root: workspaceDir, folder: worktree, branch: "side" } }));
  const browser = fakeBrowser("in-worktree");
  const opened = terminals.open("in-worktree", 80, 24);

  typing(opened.terminalId, sayWhere);
  expect(await outputContaining(browser.received, "runs-on-this-computer-2")).toContain("runs-on-this-computer-2");
  expect(sandbox.asked).toEqual([]);
});
