import type { Subprocess } from "bun";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { MAX_TERMINALS_PER_TAB, type TerminalTab } from "../shared/model.ts";
import type { ServerMessage, TerminalSplit } from "../shared/protocol.ts";
import { splitTerminal, terminalsIn, withoutTerminal, type TerminalLayout } from "../shared/terminal-layout.ts";
import type { TerminalShellSetting } from "../shared/terminal-shells.ts";
import { agentEnvironment, loginShell } from "./acp/environment.ts";
import { isConsoleTitleOf, programName, terminalShell } from "./command-shell.ts";
import { hostEnvironment } from "./current-path.ts";
import type { BrowserSocket, Hub } from "./hub.ts";
import { SHELL_IN_VM } from "./sandbox/agent-environment.ts";
import { sandboxOfConversation, type ConversationSandbox, type SandboxShell, type ShellInSandbox } from "./sandbox/sandboxes.ts";
import { SandboxNotReady } from "./sandbox/vm-launcher.ts";
import type { Store } from "./store.ts";
import { TrimmedOutput } from "./trimmed-output.ts";
import { childProgramNames, createProcessJob, killProcessTree, type WindowsProcessJob } from "./windows-processes.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { workingCopyOf } from "./worktrees.ts";

const SCROLLBACK_CHARACTERS = 256 * 1024;
const SCROLLBACK_SAVE_DELAY_MS = 15_000;
/** A restarted shell's size until a window fits it to its pane. */
const RESTARTED_SIZE = { columns: 80, rows: 24 };
/** Every listing of a conversation's terminals carries the titles, so a runaway one is cut short. */
const TITLE_CHARACTERS = 200;
const HANGUP_GRACE_MS = 3000;
const HANGUP_CHECK_MS = 50;
const MAX_DIMENSION = 1_000;

const titleSequence = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

const alternateScreenSwitch = /\x1b\[\?(1049|1047|47)([hl])/g;

/**
 * Leaves the alternate screen a full-screen program left the old output in, the way the program went in, so the cursor
 * comes back to where it was before. Leaving when not in it would move the cursor, onto the old output.
 */
function alternateScreenLeft(text: string) {
  const [, mode, setOrReset] = [...text.matchAll(alternateScreenSwitch)].at(-1) ?? [];
  return setOrReset === "h" ? `\x1b[?${mode}l` : "";
}

/**
 * Ends what else the old output left switched on, without wiping it as a full reset would: mouse reporting, bracketed
 * paste, application cursor keys, colours and a hidden cursor.
 */
const LEFTOVER_MODES_RESET = "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1l\x1b[0m\x1b[?25h";
export const RESTARTED_NOTE = "A new shell: the one above ended when Mirador stopped.";
/** CAN cancels an escape sequence the old output was cut off in. */
const restartedScrollback = (saved: string) =>
  `${saved}\x18${alternateScreenLeft(saved)}${LEFTOVER_MODES_RESET}\r\n\x1b[2m${RESTARTED_NOTE}\x1b[0m\r\n`;

export const STARTING_SANDBOX_NOTE = "Starting the sandbox…";
export const NO_SHELL_IN_SANDBOX_NOTE = "No shell could start in the sandbox";
const startingSandbox = `\x1b[2m${STARTING_SANDBOX_NOTE}\x1b[0m`;
const NOTE_LINE_ERASED = "\r\x1b[2K";
const noShellInSandbox = (error: unknown) =>
  `${NOTE_LINE_ERASED}\x1b[31m${NO_SHELL_IN_SANDBOX_NOTE}: ${error instanceof Error ? error.message : String(error)}\x1b[0m\r\n\x1b[2mThis conversation's terminals run in its sandbox, never on this computer.\x1b[0m\r\n`;

/** Starts a shell in a sandbox's VM, the VM first where it isn't running: what carries it on this computer. */
export type SandboxShells = (shell: ShellInSandbox) => Promise<SandboxShell>;

/** Until the host gives its terminals the sandboxes, a sandboxed conversation's shell never starts. */
const NO_SANDBOX_SHELLS: SandboxShells = () => Promise.reject(new SandboxNotReady({ kind: "unavailable", why: "turned-off" }));

/**
 * A shell in its conversation's sandbox: what carries it, once the sandbox started, the size its terminal is to have, and
 * what was typed while the sandbox started, which the shell gets as it starts; nothing is kept once it couldn't.
 */
interface ShellInItsSandbox {
  carriedBy: SandboxShell | null;
  columns: number;
  rows: number;
  typedAhead: string;
  couldNotStart: boolean;
}

/** Kept apart, so the oldest lines go first once new output fills the scrollback, as live output's chunks do. */
const linesOf = (text: string) => text.split(/(?<=\n)/);

interface Shell {
  id: string;
  conversationId: string | null;
  tabId: string | null;
  /** Set when running standalone outside any conversation's tabs and bound to one socket alone; its output goes only to this socket. */
  ownerSocket: BrowserSocket | null;
  outlivesItsSocket: boolean;
  /** Sockets following a standalone shell that outlives its socket: the opener first, plus any socket that replays it. */
  followers: Set<BrowserSocket> | null;
  /** None for a shell in its conversation's sandbox while that starts, and for good where it couldn't: its terminal then says why. */
  child: Subprocess | null;
  job: WindowsProcessJob | null;
  inSandbox: ShellInItsSandbox | null;
  scrollback: string[];
  scrollbackLength: number;
  trimmed: TrimmedOutput;
  title: string | null;
  titleCarry: string;
  program: string;
  programKey: string | undefined;
  runsTheAgent: boolean;
  saved: boolean;
  printsSecret: PrintedSecret | undefined;
  heldOutput: string;
  leastColumns: number;
}

/** What reattaching windows are sent, and the store keeps: the scrollback, led by what its trimmed output left it needing. */
const replayedOutput = (shell: Shell) => shell.trimmed.lead + shell.scrollback.join("");

/** A program to run in a terminal tab of its own instead of the login shell; without an environment, it gets the shell's. */
export interface TerminalProgram {
  tabName: string;
  command: string[];
  environment?: Record<string, string>;
  /** While a program with the same key runs in the conversation's terminals, opening this one shows that one instead. */
  key?: string;
  /** The conversation's agent itself, as its sign-in and Claude Code's own panels run it, on this computer. */
  runsTheAgent?: boolean;
  /** What it prints that no page may see, as a sign-in's token: each one is caught, and shown masked. */
  printsSecret?: PrintedSecret;
  /** The least width of its terminal, whatever the page's, so a long line it prints, as a token, stays whole. */
  leastColumns?: number;
}

export interface PrintedSecret {
  /**
   * The output to show, each secret in it caught and masked, and the end of it that waits for the output after it, where
   * a secret it starts may go on; nothing waits once there is no `more`.
   */
  masked(output: string, more: boolean): { shown: string; held: string };
}

/** What a secret shows as in the terminal instead. */
export const MASKED_SECRET = "••••••••";

interface Tab {
  id: string;
  conversationId: string;
  name: string;
  /** Null only until its first terminal starts. */
  layout: TerminalLayout | null;
  /** A program's tab is not: it ends for good when the host stops. */
  saved: boolean;
}

interface ShellStart {
  program?: TerminalProgram;
  shell?: TerminalShellSetting;
  ownerSocket?: BrowserSocket;
  outlivesItsSocket?: boolean;
  /** A shell started again after the host stopped keeps the id its terminal has in the saved layout. */
  restarting?: { terminalId: string; scrollback: string };
}

/** A shell in a sandbox is always one of a conversation's tabs. */
const tabConversationOf = ({ conversationId }: Shell) => conversationId!;

const terminalIdsOf = (tab: Tab) => (tab.layout ? terminalsIn(tab.layout) : []);

const dimension = (value: number) => Math.min(Math.max(1, Math.floor(value) || 1), MAX_DIMENSION);

/** The start of a title sequence a chunk cut in two, at the text's end; the chunk after it brings the rest.
 * An escape that cannot grow into a title — a colour, a cursor move — is no title's start, so nothing of it is carried. */
const unfinishedTitle = /\x1b(?:\])?(?:[02](?:;[^\x07\x1b]*)?)?(?:\x1b)?$/;
const MAX_UNFINISHED_TITLE = 4096;

/** The title the PTY output sets, with the start of a sequence it cut short kept as the carry for the next chunk. */
export function readTitle(carry: string, chunk: string): { title: string | undefined; carry: string } {
  const reading = carry + chunk;
  const titles = [...reading.matchAll(titleSequence)];
  const latest = titles.at(-1);
  const open = unfinishedTitle.exec(reading.slice(latest ? latest.index + latest[0].length : 0))?.[0] ?? "";
  return { title: latest?.[1], carry: open.length <= MAX_UNFINISHED_TITLE ? open : "" };
}

const isRunning = (child: Subprocess) => child.exitCode === null && child.signalCode === null;

/** The group may have ended just now. */
function killGroup(group: number) {
  try {
    process.kill(-group, "SIGKILL");
  } catch {}
}

function groupIsRunning(group: number) {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The process group in the foreground of the shell's terminal, or null while the shell itself waits at its prompt: the
 * terminal's foreground group is then the shell's own.
 */
async function foregroundGroupOf(shellPid: number): Promise<number | null> {
  const groups = Bun.spawn(["ps", "-o", "tpgid=,pgid=", "-p", String(shellPid)], { stdout: "pipe", stderr: "ignore" });
  const [foregroundGroup, shellGroup] = (await new Response(groups.stdout).text()).trim().split(/\s+/);
  if (!foregroundGroup || foregroundGroup === shellGroup || !(Number(foregroundGroup) > 0)) return null;
  return Number(foregroundGroup);
}

/**
 * What runs in the foreground of the shell's terminal, or null while the shell itself waits at its prompt. Windows has
 * no foreground group, so there it is the first program the shell started that still runs.
 */
async function foregroundCommand(shellPid: number, job: WindowsProcessJob | null): Promise<string | null> {
  if (process.platform === "win32") return childProgramNames(shellPid, job)[0] ?? null;
  const foregroundGroup = await foregroundGroupOf(shellPid);
  if (foregroundGroup === null) return null;
  const command = Bun.spawn(["ps", "-o", "comm=", "-p", String(foregroundGroup)], { stdout: "pipe", stderr: "ignore" });
  return basename((await new Response(command.stdout).text()).trim()) || "a command";
}

/**
 * Login shells on pseudo-terminals, each conversation's own, started in its workspace's folder and grouped into tabs of
 * splits, side by side and one above the other. They keep running while another conversation is shown.
 * They live in the host, so every window shows the same tabs and reloading the page reattaches to them (the recent
 * output is replayed). Their output is never logged, but the store keeps it with the tabs and splits: shells end when
 * the host stops, and the next run starts new ones in their place, under what the old ones showed.
 *
 * The shells of a conversation whose agent works in a sandbox run in that sandbox's VM, as its agents' user, and never on
 * this computer: not after a restart, and where the VM can't start the terminal says why instead. They close once the
 * conversation works there no longer. A conversation in a worktree, which no sandbox sees, keeps its shells here.
 */
export interface OpenedTerminal {
  tabId: string;
  terminalId: string;
}

/** Recent exited outliving standalone shells kept in memory so a socket replaying right after exit still gets the output and exit code. */
const EXITED_STANDALONE_LIMIT = 10;

export class TerminalService {
  private readonly shells = new Map<string, Shell>();
  private readonly exitedStandalone = new Map<string, { output: string; exitCode: number }>();
  private readonly tabs = new Map<string, Tab>();
  private readonly restartedConversations = new Set<string>();
  private readonly newTabsWaitingForFolder = new WeakMap<BrowserSocket, Map<string, Promise<OpenedTerminal | null>>>();
  private readonly unsavedScrollback = new Set<Shell>();
  private scrollbackSave: ReturnType<typeof setTimeout> | undefined;
  private stopping = false;
  private sandboxShell: SandboxShells = NO_SANDBOX_SHELLS;

  constructor(
    private readonly hub: Hub,
    private readonly store: Store,
    private readonly scrollbackSaveDelayMs = SCROLLBACK_SAVE_DELAY_MS,
  ) {}

  startsSandboxShellsWith(sandboxShell: SandboxShells) {
    this.sandboxShell = sandboxShell;
  }

  attach(socket: BrowserSocket, conversationId: string | null) {
    socket.data.terminalConversationId = conversationId;
    if (!conversationId) return;
    this.restartSavedTabs(conversationId);
    this.hub.send(socket, this.listing(conversationId));
  }

  replay(socket: BrowserSocket, terminalId: string) {
    const shell = this.shells.get(terminalId);
    if (shell) {
      if (shell.ownerSocket && shell.ownerSocket !== socket) return;
      shell.followers?.add(socket);
      this.hub.send(socket, { type: "terminal.replayed", terminalId, data: replayedOutput(shell) });
      return;
    }
    const exited = this.exitedStandalone.get(terminalId);
    if (exited) {
      this.hub.send(socket, { type: "terminal.replayed", terminalId, data: exited.output });
      this.hub.send(socket, { type: "terminal.exited", terminalId, exitCode: exited.exitCode });
    }
  }

  /**
   * Like `open`, once `folderReady` settles, which may take the whole of a new worktree's setup command. A window's
   * requests for a new tab meanwhile share one shell, and a window that closed or left the conversation gets none.
   */
  openOnceFolderReady(
    socket: BrowserSocket,
    conversationId: string,
    folderReady: Promise<void>,
    columns: number,
    rows: number,
    split: TerminalSplit | null = null,
    shell: TerminalShellSetting = null,
  ) {
    const stillWanted = () => this.hub.isConnected(socket) && socket.data.terminalConversationId === conversationId;
    if (split || shell) return folderReady.then(() => (stillWanted() ? this.open(conversationId, columns, rows, split, shell) : null));
    const waiting = this.newTabsWaitingForFolder.get(socket) ?? new Map<string, Promise<OpenedTerminal | null>>();
    this.newTabsWaitingForFolder.set(socket, waiting);
    const pending = waiting.get(conversationId);
    if (pending) return pending;
    const opening = folderReady.then(() => (stillWanted() ? this.open(conversationId, columns, rows) : null)).finally(() => waiting.delete(conversationId));
    waiting.set(conversationId, opening);
    return opening;
  }

  /** Starts a shell in a new tab, or beside or below the terminal `split` names. */
  open(conversationId: string, columns: number, rows: number, split: TerminalSplit | null = null, chosenShell: TerminalShellSetting = null): OpenedTerminal {
    const cwd = this.existingFolderOf(conversationId);
    this.restartSavedTabs(conversationId);
    const sandbox = this.sandboxOf(conversationId);
    const shellChoice = chosenShell ?? this.store.terminalShellSetting();
    const shellCommand = sandbox ? null : terminalShell(loginShell, agentEnvironment(hostEnvironment()), { choice: shellChoice });
    const tab = split ? this.splittableTabOf(split.terminalId) : this.newTab(conversationId, programName(sandbox ? SHELL_IN_VM : shellCommand![0]!), true);
    const shell = sandbox ? this.startInSandbox(tab, sandbox, cwd, columns, rows) : this.spawn(tab, cwd, columns, rows, { shell: shellChoice });
    tab.layout = split && tab.layout ? splitTerminal(tab.layout, split.terminalId, shell.id, split.axis) : { terminalId: shell.id };
    this.tabs.set(tab.id, tab);
    if (tab.saved) this.saveOpened(tab, shell.id, split === null);
    this.publishListing(conversationId);
    return { tabId: tab.id, terminalId: shell.id };
  }

  /** Runs `program` in a new tab, which closes when it exits, unless the program's key says it already runs: only a program it starts gives its exit. */
  openProgram(conversationId: string, columns: number, rows: number, program: TerminalProgram): { tabId: string; terminalId: string; exited?: Promise<number> } {
    const running = program.key === undefined ? undefined : this.shellsIn(conversationId).find(({ programKey }) => programKey === program.key);
    if (running && running.tabId !== null) return { tabId: running.tabId, terminalId: running.id };
    const cwd = this.existingFolderOf(conversationId);
    this.restartSavedTabs(conversationId);
    const tab = this.newTab(conversationId, program.tabName, false);
    const shell = this.spawn(tab, cwd, columns, rows, { program });
    tab.layout = { terminalId: shell.id };
    this.tabs.set(tab.id, tab);
    this.publishListing(conversationId);
    return { tabId: tab.id, terminalId: shell.id, exited: shell.child.exited };
  }

  /**
   * Runs `program` in a standalone terminal outside any conversation's tabs (such as sandbox sign-in or an agent's
   * updater). By default it belongs to `socket` alone and closes when `socket` disconnects; with `outlivesItsSocket` it
   * keeps running after `socket` closes and any owner socket that replays it follows its output and exit.
   */
  openStandaloneProgram(
    socket: BrowserSocket,
    cwd: string | undefined,
    columns: number,
    rows: number,
    program: TerminalProgram,
    { outlivesItsSocket = false }: { outlivesItsSocket?: boolean } = {},
  ): { terminalId: string; exited: Promise<number> } {
    const folder = cwd && existsSync(cwd) ? cwd : homedir();
    const shell = this.spawn(null, folder, columns, rows, { program, ownerSocket: socket, outlivesItsSocket });
    return { terminalId: shell.id, exited: shell.child.exited };
  }

  /** Closes the standalone terminals opened by a browser socket that just disconnected, and unsubscribes it from those that outlive it. */
  socketClosed(socket: BrowserSocket) {
    for (const shell of [...this.shells.values()]) {
      if (shell.followers) shell.followers.delete(socket);
      else if (shell.ownerSocket === socket) void this.close(shell.id);
    }
  }

  input(terminalId: string, data: string) {
    const shell = this.shells.get(terminalId);
    if (shell?.child) shell.child.terminal?.write(data);
    else if (shell?.inSandbox && !shell.inSandbox.couldNotStart) shell.inSandbox.typedAhead += data;
  }

  resize(terminalId: string, columns: number, rows: number) {
    const shell = this.shells.get(terminalId);
    if (!shell) return;
    if (shell.inSandbox) Object.assign(shell.inSandbox, { columns, rows });
    shell.child?.terminal?.resize(dimension(Math.max(columns, shell.leastColumns)), dimension(rows));
  }

  /** Forgets the output above the cursor's line, in every window and in what a reload replays, like ⌘K in a macOS terminal. */
  clear(terminalId: string) {
    const shell = this.shells.get(terminalId);
    if (!shell) return;
    const output = shell.scrollback.join("");
    const cursorLine = output.split("\n").at(-1) ?? "";
    shell.trimmed.read(output.slice(0, output.length - cursorLine.length));
    shell.scrollback = [cursorLine];
    shell.scrollbackLength = cursorLine.length;
    if (shell.saved) this.saveScrollbackNow(shell);
    this.publishToShell(shell, { type: "terminal.cleared", terminalId });
  }

  /**
   * Resolves once nothing of the terminal's is left in its foreground. A shell that ignores the hangup is killed after
   * a grace period, with its process group, which it leads as its terminal's session leader. So is the command in the
   * terminal's foreground, in a group of its own under a shell with job control, when it ignores the hangup the kernel
   * sends it once the shell is gone; what the shell runs in the background is meant to stay. The foreground group is
   * read before the hangup, since a shell that has exited no longer tells it. Windows has neither, so there the shell
   * is killed at once with everything it started. A shell in a sandbox is ended there too, with all it started, as no signal to
   * what carries it reaches it; one whose sandbox has not started, or couldn't, has nothing to end.
   */
  async close(terminalId: string) {
    const shell = this.shells.get(terminalId);
    if (!shell) return;
    const { child, inSandbox } = shell;
    if (!child) return this.ended(shell, 0);
    void inSandbox?.carriedBy?.endInside().catch(() => {});
    if (process.platform === "win32") {
      shell.job?.terminate();
      await killProcessTree(child.pid);
      shell.job?.close();
      shell.job = null;
      return;
    }
    const foregroundGroup = await foregroundGroupOf(child.pid).catch(() => null);
    child.kill("SIGHUP");
    const ignoresTheHangup = () => isRunning(child) || (foregroundGroup !== null && groupIsRunning(foregroundGroup));
    const graceEnds = Date.now() + HANGUP_GRACE_MS;
    while (ignoresTheHangup() && Date.now() < graceEnds) await Bun.sleep(HANGUP_CHECK_MS);
    if (isRunning(child)) killGroup(child.pid);
    if (foregroundGroup !== null) killGroup(foregroundGroup);
  }

  /** Like iTerm2's ⌘W: a terminal at its shell's prompt closes, one running a command stays and the command is named. */
  async closeUnlessBusy(socket: BrowserSocket, terminalId: string) {
    const shell = this.shells.get(terminalId);
    if (!shell) return;
    const command = await this.foregroundCommandOf(shell);
    if (command === null) this.close(terminalId);
    else this.hub.send(socket, { type: "terminal.busy", terminalId, command });
  }

  closeTab(tabId: string) {
    const tab = this.tabs.get(tabId);
    if (tab) terminalIdsOf(tab).forEach((terminalId) => this.close(terminalId));
  }

  /** The tab closes when every shell in it sits at its prompt; otherwise it stays, and the first command running is named. */
  async closeTabUnlessBusy(socket: BrowserSocket, tabId: string) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const shells = terminalIdsOf(tab).flatMap((terminalId) => this.shells.get(terminalId) ?? []);
    const commands = await Promise.all(shells.map(async (shell) => ({ shell, command: await this.foregroundCommandOf(shell) })));
    const [running] = commands.flatMap(({ shell, command }) => (command === null ? [] : [{ terminalId: shell.id, command }]));
    if (running) this.hub.send(socket, { type: "terminal.busy", ...running, tabId });
    else this.closeTab(tabId);
  }

  closeConversation(conversationId: string) {
    this.shellsIn(conversationId).forEach(({ id }) => this.close(id));
  }

  /**
   * The conversations' agents work in a sandbox no longer: their shells there close, and the tabs the last run left
   * them, which showed that sandbox's shells and got no new ones since, are forgotten.
   */
  conversationsLeftSandbox(conversationIds: string[]) {
    conversationIds.forEach((conversationId) => {
      if (!this.restartedConversations.has(conversationId)) this.store.listTerminalTabs(conversationId).forEach(({ id }) => this.store.deleteTerminalTab(id));
      this.shellsIn(conversationId)
        .filter(({ inSandbox }) => inSandbox !== null)
        .forEach(({ id }) => this.close(id));
    });
  }

  /** The tabs that run the conversation's agent on this computer close; its own shells stay. */
  closeAgentPrograms(conversationId: string) {
    this.shellsIn(conversationId)
      .filter(({ runsTheAgent }) => runsTheAgent)
      .forEach(({ id }) => this.close(id));
  }

  /**
   * Saves what every terminal shows, then waits for the shells to exit: one still running when the host re-executes
   * itself would be left a zombie. Each close is waited for as well, so a foreground command that ignores the hangup
   * does not outlive the host. Their tabs stay saved for the next run.
   */
  async shutdown() {
    this.stopping = true;
    this.saveScrollback();
    const exits = [...this.shells.values()].flatMap(({ child }) => (child ? [child.exited] : []));
    const closes = [...this.shells.values()].map(({ id }) => this.close(id));
    await Promise.all([...exits, ...closes]);
    this.exitedStandalone.clear();
  }

  private folderOf(conversationId: string) {
    const conversation = this.store.findConversation(conversationId);
    const workspace = conversation && this.store.findWorkspace(conversation.workspaceId);
    return workspace && workingCopyOf(workspace, conversation).path;
  }

  /** The sandbox the conversation's shells run in, its agent's; none for a conversation in a worktree, which no sandbox sees. */
  private sandboxOf(conversationId: string) {
    const conversation = this.store.findConversation(conversationId);
    return conversation && !conversation.worktree ? sandboxOfConversation(this.store, conversation) : null;
  }

  /** What runs in the foreground of the shell's terminal, asked in its sandbox for a shell there; null at its prompt. */
  private foregroundCommandOf({ child, job, inSandbox }: Shell) {
    if (!child) return Promise.resolve(null);
    return inSandbox?.carriedBy ? inSandbox.carriedBy.foregroundCommand() : foregroundCommand(child.pid, job);
  }

  private existingFolderOf(conversationId: string) {
    const folder = this.folderOf(conversationId);
    if (!folder) throw new HostProblemError({ code: "conversation-gone" });
    if (!existsSync(folder)) throw new HostProblemError({ code: "terminal-folder-gone", path: folder });
    return folder;
  }

  /**
   * Once a host run, before the conversation's terminals are first listed or added to: the tabs the last run left, each
   * terminal with a new shell under what the old one showed. A folder that is not there yet, or is gone, leaves them saved
   * for the first time it is.
   */
  private restartSavedTabs(conversationId: string) {
    if (this.restartedConversations.has(conversationId)) return;
    const cwd = this.folderOf(conversationId);
    if (!cwd || !existsSync(cwd)) return;
    this.restartedConversations.add(conversationId);
    const sandbox = this.sandboxOf(conversationId);
    this.store.listTerminalTabs(conversationId).forEach(({ id, name, layout, scrollback }) => {
      const tab: Tab = { id, conversationId, name, layout, saved: true };
      this.tabs.set(id, tab);
      terminalsIn(layout).forEach((terminalId) => {
        const start: ShellStart = { restarting: { terminalId, scrollback: restartedScrollback(scrollback.get(terminalId) ?? "") } };
        if (sandbox) this.startInSandbox(tab, sandbox, cwd, RESTARTED_SIZE.columns, RESTARTED_SIZE.rows, start);
        else this.spawn(tab, cwd, RESTARTED_SIZE.columns, RESTARTED_SIZE.rows, start);
      });
    });
  }

  private saveOpened(tab: Tab, terminalId: string, inNewTab: boolean) {
    if (inNewTab) this.store.addTerminalTab(tab.conversationId, { id: tab.id, name: tab.name, layout: tab.layout! });
    else this.store.setTerminalTabLayout(tab.id, tab.layout!);
    this.store.addTerminalScrollback(tab.id, terminalId);
  }

  private saveClosed(tab: Tab, terminalId: string) {
    if (tab.layout === null) return this.store.deleteTerminalTab(tab.id);
    this.store.setTerminalTabLayout(tab.id, tab.layout);
    this.store.deleteTerminalScrollback(terminalId);
  }

  private scrollbackChanged(shell: Shell) {
    this.unsavedScrollback.add(shell);
    this.scrollbackSave ??= setTimeout(() => this.saveScrollback(), this.scrollbackSaveDelayMs);
  }

  private saveScrollback() {
    clearTimeout(this.scrollbackSave);
    this.scrollbackSave = undefined;
    this.unsavedScrollback.forEach((shell) => this.store.setTerminalScrollback(shell.id, replayedOutput(shell)));
    this.unsavedScrollback.clear();
  }

  private saveScrollbackNow(shell: Shell) {
    this.unsavedScrollback.delete(shell);
    this.store.setTerminalScrollback(shell.id, replayedOutput(shell));
  }

  private splittableTabOf(terminalId: string) {
    const tab = this.tabs.get(this.shells.get(terminalId)?.tabId ?? "");
    if (!tab) throw new HostProblemError({ code: "terminal-closed" });
    if (terminalIdsOf(tab).length >= MAX_TERMINALS_PER_TAB) throw new HostProblemError({ code: "tab-terminal-limit", count: MAX_TERMINALS_PER_TAB });
    return tab;
  }

  /** Named after the shell (or the program), numbered from 2 with the lowest number no open tab uses: zsh, zsh 2, zsh 3… */
  private newTab(conversationId: string, baseName: string, saved: boolean): Tab {
    const taken = new Set(this.tabsIn(conversationId).map(({ name }) => name));
    const numbered = (number: number) => (number === 1 ? baseName : `${baseName} ${number}`);
    let number = 1;
    while (taken.has(numbered(number))) number++;
    return { id: crypto.randomUUID(), conversationId, name: numbered(number), layout: null, saved };
  }

  private spawn(tab: Tab | null, cwd: string, columns: number, rows: number, start: ShellStart = {}) {
    const environment = start.program?.environment ?? agentEnvironment(hostEnvironment());
    const command = start.program?.command ?? terminalShell(loginShell, environment, { choice: start.shell ?? this.store.terminalShellSetting() });
    const shell = this.added(tab, command[0]!, start);
    const child = this.runOnTerminal(shell, command, { ...environment, TERM: "xterm-256color", COLORTERM: "truecolor" }, columns, rows, cwd);
    return { id: shell.id, child };
  }

  /**
   * A shell in the sandbox's VM, in a terminal that is there at once: the VM starts first where it isn't running, which
   * the terminal says meanwhile, and where no shell can start there it says why and stays without one.
   */
  private startInSandbox(tab: Tab, sandbox: ConversationSandbox, cwd: string, columns: number, rows: number, start: ShellStart = {}) {
    const shell = this.added(tab, SHELL_IN_VM, start);
    const inSandbox: ShellInItsSandbox = { carriedBy: null, columns, rows, typedAhead: "", couldNotStart: false };
    shell.inSandbox = inSandbox;
    this.show(shell, startingSandbox);
    void this.carriedFromSandbox(shell, inSandbox, sandbox, cwd).catch((error) => {
      inSandbox.couldNotStart = true;
      if (this.shells.get(shell.id) === shell) this.show(shell, noShellInSandbox(error));
    });
    return shell;
  }

  private async carriedFromSandbox(shell: Shell, inSandbox: ShellInItsSandbox, { owner, setting }: ConversationSandbox, cwd: string) {
    const carriedBy = await this.sandboxShell({ owner, allowsSharedKernel: setting.allowsSharedKernel, conversationId: tabConversationOf(shell), workingDirectory: realpathSync(cwd) });
    if (this.stopping || this.shells.get(shell.id) !== shell) return carriedBy.gone();
    try {
      const child = this.runOnTerminal(shell, carriedBy.command, carriedBy.environment, inSandbox.columns, inSandbox.rows);
      void child.exited.then(() => carriedBy.gone());
      child.terminal?.write(inSandbox.typedAhead);
    } catch (error) {
      carriedBy.gone();
      throw error;
    }
    inSandbox.carriedBy = carriedBy;
    this.show(shell, NOTE_LINE_ERASED);
  }

  private added(tab: Tab | null, programRun: string, { program, ownerSocket, outlivesItsSocket = false, restarting }: ShellStart): Shell {
    const shell: Shell = {
      id: restarting?.terminalId ?? crypto.randomUUID(),
      conversationId: tab?.conversationId ?? null,
      tabId: tab?.id ?? null,
      ownerSocket: outlivesItsSocket ? null : (ownerSocket ?? null),
      outlivesItsSocket,
      followers: outlivesItsSocket ? new Set(ownerSocket ? [ownerSocket] : []) : null,
      child: null,
      job: null,
      inSandbox: null,
      scrollback: restarting ? linesOf(restarting.scrollback) : [],
      scrollbackLength: restarting?.scrollback.length ?? 0,
      trimmed: new TrimmedOutput(),
      title: null,
      titleCarry: "",
      program: programRun,
      programKey: program?.key,
      runsTheAgent: program?.runsTheAgent === true,
      saved: tab?.saved === true,
      printsSecret: program?.printsSecret,
      heldOutput: "",
      leastColumns: program?.leastColumns ?? 0,
    };
    this.shells.set(shell.id, shell);
    return shell;
  }

  private runOnTerminal(shell: Shell, command: string[], env: Record<string, string>, columns: number, rows: number, cwd?: string) {
    const decoder = new TextDecoder();
    const child = Bun.spawn(command, {
      cwd,
      env,
      terminal: {
        cols: dimension(Math.max(columns, shell.leastColumns)),
        rows: dimension(rows),
        data: (_terminal, bytes) => this.received(shell, decoder.decode(bytes, { stream: true })),
      },
    });
    shell.child = child;
    shell.job = process.platform === "win32" ? createProcessJob(child.pid) : null;
    child.exited.then((exitCode) => this.ended(shell, exitCode));
    return child;
  }

  private received(shell: Shell, printed: string) {
    if (!shell.printsSecret) return this.show(shell, printed);
    const { shown, held } = shell.printsSecret.masked(shell.heldOutput + printed, true);
    shell.heldOutput = held;
    this.show(shell, shown);
  }

  private show(shell: Shell, text: string) {
    if (!text) return;
    shell.scrollback.push(text);
    shell.scrollbackLength += text.length;
    while (shell.scrollbackLength > SCROLLBACK_CHARACTERS && shell.scrollback.length > 1) {
      const oldest = shell.scrollback.shift()!;
      shell.scrollbackLength -= oldest.length;
      shell.trimmed.read(oldest);
    }
    if (shell.saved && !this.stopping) this.scrollbackChanged(shell);
    this.publishToShell(shell, { type: "terminal.output", terminalId: shell.id, data: text });
    const read = readTitle(shell.titleCarry, text);
    shell.titleCarry = read.carry;
    this.retitle(shell, read.title);
  }

  private retitle(shell: Shell, title: string | undefined) {
    if (title === undefined || shell.conversationId === null) return;
    const kept = isConsoleTitleOf(shell.program, title) ? null : title.slice(0, TITLE_CHARACTERS) || null;
    if (kept === shell.title) return;
    shell.title = kept;
    this.publishListing(shell.conversationId);
  }

  private rememberExitedStandalone(terminalId: string, output: string, exitCode: number) {
    this.exitedStandalone.set(terminalId, { output, exitCode });
    while (this.exitedStandalone.size > EXITED_STANDALONE_LIMIT) {
      const oldest = this.exitedStandalone.keys().next().value;
      if (oldest !== undefined) this.exitedStandalone.delete(oldest);
    }
  }

  private ended(shell: Shell, exitCode: number) {
    if (shell.printsSecret) this.show(shell, shell.printsSecret.masked(shell.heldOutput, false).shown);
    const finalOutput = shell.outlivesItsSocket ? replayedOutput(shell) : null;
    shell.child?.terminal?.close();
    shell.job?.close();
    shell.job = null;
    this.shells.delete(shell.id);
    this.unsavedScrollback.delete(shell);
    this.removeFromTab(shell);
    if (finalOutput !== null && !this.stopping) this.rememberExitedStandalone(shell.id, finalOutput, exitCode);
    this.publishToShell(shell, { type: "terminal.exited", terminalId: shell.id, exitCode });
    if (shell.conversationId !== null) this.publishListing(shell.conversationId);
  }

  private removeFromTab(shell: Shell) {
    if (shell.tabId === null) return;
    const tab = this.tabs.get(shell.tabId);
    if (!tab?.layout) return;
    tab.layout = withoutTerminal(tab.layout, shell.id);
    if (tab.layout === null) this.tabs.delete(tab.id);
    if (tab.saved && !this.stopping) this.saveClosed(tab, shell.id);
  }

  private shellsIn(conversationId: string) {
    return [...this.shells.values()].filter((shell) => shell.conversationId === conversationId);
  }

  private tabsIn(conversationId: string) {
    return [...this.tabs.values()].filter((tab) => tab.conversationId === conversationId);
  }

  private listing(conversationId: string): ServerMessage {
    const tabs: TerminalTab[] = this.tabsIn(conversationId).flatMap((tab) =>
      tab.layout
        ? [
            {
              id: tab.id,
              name: tab.name,
              layout: tab.layout,
              terminals: terminalIdsOf(tab).map((terminalId) => {
                const shell = this.shells.get(terminalId);
                return { id: terminalId, title: shell?.title ?? null, ...(shell && { program: programName(shell.program) }) };
              }),
            },
          ]
        : [],
    );
    return { type: "terminals.listed", conversationId, tabs };
  }

  private publishListing(conversationId: string) {
    this.publish(conversationId, this.listing(conversationId));
  }

  private publishToShell(shell: Shell, message: ServerMessage) {
    if (shell.followers) {
      for (const socket of [...shell.followers]) {
        if (this.hub.isConnected(socket)) this.hub.send(socket, message);
        else shell.followers.delete(socket);
      }
      return;
    }
    if (shell.ownerSocket) {
      if (this.hub.isConnected(shell.ownerSocket)) this.hub.send(shell.ownerSocket, message);
      return;
    }
    if (shell.conversationId !== null) this.publish(shell.conversationId, message);
  }

  private publish(conversationId: string, message: ServerMessage) {
    this.hub.publishWhere((socket) => socket.data.terminalConversationId === conversationId, message);
  }
}
