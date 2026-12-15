import { realpathSync } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, posix, resolve, sep } from "node:path";
import type { ToolCallContent, ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk/unstable";
import type { ChangedFile, ChangeList, ChangeScope, ChangesBase, Committable, FileChanges, MadeCommit, ProjectFileContent, ProjectFiles, ResolveSymbolResult } from "../shared/changes.ts";
import { readWorkspaceFile, resolveWorkspaceSymbol, type SymbolQuery } from "./code-navigation.ts";
import type { StoredEvent, Workspace } from "../shared/model.ts";
import type { ShownFile } from "../shared/shown-file.ts";
import type { Checkpoints } from "./checkpoints.ts";
import { commitFiles } from "./commit-files.ts";
import { currentGitBranch } from "./statusline.ts";
import { fileChangeDiff, shownPath, snippetDiff, textFileAt } from "./edit-diff.ts";
import type { FileBefore } from "./edit-diff.ts";
import { openRegularFile, viewOf } from "./shown-files.ts";
import type { Store } from "./store.ts";
import { looksLikeText, openingOf } from "./system-open.ts";
import {
  changesSinceCommitsWithin,
  changesWritten,
  createdSince,
  fileAtRevision,
  filesWritten,
  filesWrittenSince,
  headOrEmptyTree,
  ignoredFilesWritten,
  isIgnored,
  isRepository,
  MAX_SCANNED_FILES,
  projectFiles,
  uncommittedChanges,
  writtenDuring,
  writtenWithin,
  type TimeWindow,
  type TreeChange,
} from "./working-tree.ts";
import { hiddenBecause, HostProblemError } from "../shared/host-problems.ts";
import { repositoryHooksOff } from "./sandbox/hooks-off.ts";
import { CoalescedRuns } from "./coalesced-runs.ts";

const FILE_CHANGING_KINDS: ToolKind[] = ["edit", "delete", "move"];

interface Snippet {
  oldText: string | null;
  newText: string;
}

/** A file the agent changed with its edit tools: its absolute path, and each edit's snippet in order. */
export interface AgentFileEdits {
  path: string;
  deleted: boolean;
  snippets: Snippet[];
}

interface ToolCallSoFar {
  kind: ToolKind | null;
  status: string | null;
  paths: Set<string>;
  snippets: Map<string, Snippet>;
}

/**
 * The files the agent's finished edit tool calls changed. Claude Code names the kind only in a tool call's first
 * update, and the paths and the diff in later ones, an Edit's diff twice with more lines around it the second time;
 * so every update of a tool call is gathered, and each file keeps the call's last diff of it.
 */
export function agentEditsIn(events: StoredEvent[]): AgentFileEdits[] {
  const calls = new Map<string, ToolCallSoFar>();
  events.forEach(({ event }) => {
    if (event.type !== "acp" || (event.update.sessionUpdate !== "tool_call" && event.update.sessionUpdate !== "tool_call_update")) return;
    const update = event.update;
    const call = calls.get(update.toolCallId) ?? { kind: null, status: null, paths: new Set(), snippets: new Map() };
    calls.set(update.toolCallId, call);
    call.kind ??= update.kind ?? null;
    call.status = update.status ?? call.status;
    (update.locations ?? []).forEach(({ path }) => call.paths.add(path));
    (update.content ?? [])
      .filter((content): content is Extract<ToolCallContent, { type: "diff" }> => content.type === "diff")
      .forEach(({ path, oldText, newText }) => {
        call.paths.add(path);
        call.snippets.set(path, { oldText: oldText ?? null, newText });
      });
  });
  const files = new Map<string, AgentFileEdits>();
  [...calls.values()]
    .filter(({ kind, status }) => kind !== null && FILE_CHANGING_KINDS.includes(kind) && status === "completed")
    .forEach((call) =>
      call.paths.forEach((path) => {
        const file = files.get(path) ?? { path, deleted: false, snippets: [] };
        files.set(path, file);
        file.deleted = call.kind === "delete";
        const snippet = call.snippets.get(path);
        if (snippet) file.snippets.push(snippet);
      }),
    );
  return [...files.values()];
}

/** The host stores a report when it reads it, which can be a little after the command it reports on wrote a file, or before. */
export const COMMAND_WINDOW_SLACK_MS = 1000;

interface WindowSoFar {
  kind: ToolKind | null;
  reportedAt: number;
  runningAt: number | null;
  endedAt: number | null;
  mentions: Set<string>;
}

const FILE_WRITING_KINDS: ToolKind[] = ["execute", ...FILE_CHANGING_KINDS];

/** When a tool call that can write files ran, and the text it was given: its titles, its input and the paths it named. */
export interface ToolCallWindow extends TimeWindow {
  kind: ToolKind;
  mentions: string;
}

const mentionsOf = (update: ToolCallUpdate) => [
  update.title,
  update.rawInput === undefined ? undefined : JSON.stringify(update.rawInput),
  ...(update.locations ?? []).map(({ path }) => path),
  ...(update.content ?? []).flatMap((content) => (content.type === "diff" ? [content.path] : [])),
];

/** Claude Code also reports a long command as in progress while it runs, with the whole seconds it has run so far. */
const runningForMs = (update: ToolCallUpdate) => {
  const elapsedSeconds = (update._meta?.claudeCode as { toolResponse?: { elapsedTimeSeconds?: unknown } } | undefined)?.toolResponse?.elapsedTimeSeconds;
  return typeof elapsedSeconds === "number" ? elapsedSeconds * 1000 : 0;
};

/**
 * When each of the agent's tool calls that can write files ran, from the conversation's first message on: from when it
 * started running, which Claude Code reports after a permission was answered, else its first report, to when it
 * completed or failed; a call with neither ended with its turn, or runs until `now`.
 */
export function toolCallWindows(events: StoredEvent[], turnEnds: number[], firstMessageAt: number, now: number): ToolCallWindow[] {
  const calls = new Map<string, WindowSoFar>();
  events.forEach(({ at, event }) => {
    if (event.type !== "acp" || (event.update.sessionUpdate !== "tool_call" && event.update.sessionUpdate !== "tool_call_update")) return;
    const { toolCallId, kind, status } = event.update;
    const call = calls.get(toolCallId) ?? { kind: null, reportedAt: at, runningAt: null, endedAt: null, mentions: new Set<string>() };
    calls.set(toolCallId, call);
    call.kind ??= kind ?? null;
    if (status === "in_progress") call.runningAt ??= at - runningForMs(event.update);
    if (status === "completed" || status === "failed") call.endedAt ??= at;
    mentionsOf(event.update).forEach((mention) => mention && call.mentions.add(mention));
  });
  return [...calls.values()]
    .filter((call): call is WindowSoFar & { kind: ToolKind } => call.kind !== null && FILE_WRITING_KINDS.includes(call.kind))
    .map(({ kind, reportedAt, runningAt, endedAt, mentions }) => {
      const from = runningAt ?? reportedAt;
      const to = endedAt ?? turnEnds.find((at) => at >= from) ?? now;
      return { kind, from, to: to + COMMAND_WINDOW_SLACK_MS, mentions: [...mentions].join("\n") };
    })
    .filter(({ from }) => from >= firstMessageAt)
    .map((window) => ({ ...window, from: Math.max(window.from - COMMAND_WINDOW_SLACK_MS, firstMessageAt) }));
}

/** When each of the agent's commands ran, as toolCallWindows tells it. */
export const commandWindows = (events: StoredEvent[], turnEnds: number[], firstMessageAt: number, now: number): TimeWindow[] =>
  toolCallWindows(events, turnEnds, firstMessageAt, now).filter(({ kind }) => kind === "execute");

/** The windows with the project's folders taken off the paths they name, so a path names the project's file as git lists it. */
const withProjectPaths = (windows: ToolCallWindow[], directories: string[]) =>
  windows.map((window) => ({ ...window, mentions: directories.reduce((mentions, directory) => mentions.replaceAll(`${directory}${sep}`, ""), window.mentions) }));

/** A command on Windows names a path with backslashes, doubled where its input is JSON, where git uses slashes. */
const ANY_SEPARATOR = String.raw`(?:/|\\{1,2})`;

/**
 * Which conversation wrote a file its time alone ties to this one's commands, from the tool calls of this one and of
 * the workspace's others running then: the side whose calls name its path when the other's do not, or else, with
 * another's call running then, either.
 */
export function writerOf(path: string, writtenAtMs: number, own: ToolCallWindow[], others: ToolCallWindow[]): "this" | "another" | "either" {
  const othersThen = others.filter((window) => writtenDuring(window, writtenAtMs));
  if (othersThen.length === 0) return "this";
  const named = new RegExp(`(?<![\\w./\\\\-])${path.split("/").map(RegExp.escape).join(ANY_SEPARATOR)}(?![\\w.-])`);
  const namesIt = (windows: ToolCallWindow[]) => windows.some(({ mentions }) => named.test(mentions));
  const ownNamesIt = namesIt(own.filter((window) => writtenDuring(window, writtenAtMs)));
  if (ownNamesIt === namesIt(othersThen)) return "either";
  return ownNamesIt ? "this" : "another";
}

/** The folders that count as the workspace's, as edit approvals count them: its path, and that path with links resolved. */
async function projectDirectories(workspace: Workspace) {
  return [await realpath(workspace.path).catch(() => workspace.path), workspace.path];
}

/** A file of the project by its path in the project, with / as git writes it, so the agent's edits match git's files on Windows too. */
const projectPathOf = (path: string, directories: string[]) => {
  const shown = shownPath(path, directories);
  return shown === path ? null : shown.split(sep).join(posix.sep);
};

/**
 * The file a path leads to, every link followed, or null when it leads nowhere. Windows also gives the file's own
 * name for a short 8.3 name, another letter case, trailing dots or spaces, or a ::$DATA stream.
 */
function realPathOf(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Real paths on both sides, so a workspace added through a link to its folder still holds its files. */
const isWorkspaceOrAgentFile = (realFile: string, workspace: Workspace, edits: AgentFileEdits[]) =>
  shownPath(realFile, [realPathOf(workspace.path) ?? workspace.path]) !== realFile || edits.some((edit) => realPathOf(edit.path) === realFile);

/** A path a page names as the project's: relative, and inside the workspace once resolved. */
function withinWorkspace(workspace: Workspace, path: string) {
  if (isAbsolute(path)) return false;
  const root = resolve(workspace.path);
  return resolve(root, path).startsWith(root + sep);
}

/**
 * The workspace's own side of a diff. A link shows as a link, the way git stores it: its target path is the text, so a
 * committed link shows that path and not what it leads to. A file reached through a link that leads out of the workspace
 * is refused, as its contents are not the project's to show. The file's real place is its parent folder with links
 * resolved plus its own name, so a link at the end is not followed; real paths on both sides, so a workspace whose own
 * path goes through a link still holds its files.
 */
async function workspaceFileAt(workspace: Workspace, path: string): Promise<FileBefore> {
  const file = join(workspace.path, path);
  let stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? { kind: "missing" } : { kind: "unreadable" };
  }
  const realPlace = join(realPathOf(dirname(file)) ?? dirname(file), basename(file));
  if (shownPath(realPlace, [realPathOf(workspace.path) ?? workspace.path]) === realPlace)
    throw new HostProblemError({ code: "file-leads-outside-workspace", path });
  if (stats.isSymbolicLink()) return { kind: "text", text: await readlink(file) };
  return textFileAt(file);
}

const byPath = (a: ChangedFile, b: ChangedFile) => a.path.localeCompare(b.path);

const agentOnly = (path: string, edits: AgentFileEdits): ChangedFile => ({ path, status: edits.deleted ? "deleted" : "modified", added: null, removed: null, byAgent: true });

/**
 * A file outside the project as the agent's edits and the disk tell it: added when the agent's first edit made it,
 * deleted once it is gone however that happened, as a script or shell command deleting it leaves no edit. Only whether
 * the file is there is looked at, never what it holds.
 */
async function outsideFile(edits: AgentFileEdits): Promise<ChangedFile> {
  const stillThere = await lstat(edits.path).then(
    () => true,
    () => false,
  );
  const status = edits.deleted || !stillThere ? "deleted" : edits.snippets[0]?.oldText === null ? "added" : "modified";
  return { ...agentOnly(edits.path, edits), status };
}

interface ScopeStart {
  fromSeq: number;
  /** What the project's files are compared with, when there is something to compare them with. */
  revision: string | null;
  /** When the turn began, for a folder that is no repository: its files are told apart by when they were written. */
  since?: number;
  /** In a session, when the agent's commands ran: a file written then is the agent's too. */
  commandWindows?: TimeWindow[];
  /** In a session, when the agent's tool calls that can write files ran, to tell its writes from other conversations'. */
  toolCalls?: ToolCallWindow[];
  base: ChangesBase;
}

/** A file link leads to a file outside the workspace that the agent did not change, which opens only once the owner agrees. */
export class OutsideWorkspace extends Error {
  constructor(readonly file: string) {
    super(`${file} is neither a file of this workspace nor one the agent changed in this conversation.`);
  }
}

/**
 * The files a conversation's turn, or the workspace's uncommitted work, changed: the project's files as git sees
 * them, marked where the agent's edit tools changed them, and apart from them the files outside the project the agent
 * changed. A file's line changes come from git and the disk for the project's files, and only from the agent's own
 * snippets for the others, so a page can never read a file the agent did not write.
 */
export class Changes {
  constructor(
    private readonly store: Store,
    private readonly checkpoints: Checkpoints,
    private readonly workspaceOf: (conversationId: string) => Workspace,
    private readonly launchEditor: (file: string, line: number) => void,
    private readonly openWithDefault: (file: string) => Promise<boolean>,
    private readonly openAsText: (file: string) => Promise<boolean>,
    private readonly turnSnapshotReady: (conversationId: string) => Promise<void> = async () => {},
  ) {}

  private readonly listRuns = new CoalescedRuns<ChangeList>();

  list(conversationId: string, scope: ChangeScope): Promise<ChangeList> {
    return this.listRuns.run(`${conversationId} ${scope}`, () => this.listNow(conversationId, scope));
  }

  private async listNow(conversationId: string, scope: ChangeScope): Promise<ChangeList> {
    const workspace = this.workspaceOf(conversationId);
    const [start, inRepository] = await Promise.all([this.startOf(conversationId, workspace, scope), isRepository(workspace.path)]);
    if (start.base === "no-turn") return { scope, base: start.base, inRepository, project: [], committed: [], outside: [] };
    const directories = await projectDirectories(workspace);
    const edits = this.agentEdits(conversationId, workspace, start.fromSeq);
    const agentProjectFiles = new Map(edits.flatMap((edit) => (projectPathOf(edit.path, directories) === null ? [] : [[projectPathOf(edit.path, directories)!, edit] as const])));
    const outside = await Promise.all(edits.filter((edit) => projectPathOf(edit.path, directories) === null).map(outsideFile));
    const { changes: treeChanges, committedPaths, truncated } = await this.treeChanges(workspace, scope, start);
    const changes = treeChanges && start.toolCalls ? this.withoutOtherConversations(conversationId, workspace, directories, start.toolCalls, treeChanges, agentProjectFiles) : treeChanges;
    const project = changes
      ? [
          ...changes.map(({ writtenAtMs, ...change }) => ({ ...change, byAgent: agentProjectFiles.has(change.path) })),
          ...(scope !== "uncommitted" ? [...agentProjectFiles].filter(([path]) => !changes.some((change) => change.path === path)).map(([path, edit]) => agentOnly(path, edit)) : []),
        ]
      : [...agentProjectFiles].map(([path, edit]) => agentOnly(path, edit));
    const fromCommits = ({ path }: ChangedFile) => committedPaths.has(path);
    return {
      scope,
      base: start.base,
      inRepository,
      project: project.filter((file) => !fromCommits(file)).sort(byPath),
      committed: project.filter(fromCommits).sort(byPath),
      outside: outside.sort(byPath),
      ...(truncated && { filesCheckedAtMost: MAX_SCANNED_FILES }),
    };
  }

  /**
   * What a commit from the conversation can take: every uncommitted change of the folder, those its session lists apart
   * from the rest, without the files git ignores. One another conversation may have written instead stays marked.
   */
  async committable(conversationId: string): Promise<Committable> {
    const workspace = this.workspaceOf(conversationId);
    const [session, uncommitted, branch] = await Promise.all([this.list(conversationId, "session"), uncommittedChanges(workspace.path), currentGitBranch(workspace.path)]);
    if (uncommitted === null) throw new HostProblemError({ code: "not-in-git-repository", directory: workspace.path });
    const ofSession = new Map(session.project.map((file) => [file.path, file]));
    const files = uncommitted
      .map(({ path, status, added, removed }): ChangedFile => {
        const listed = ofSession.get(path);
        return { path, status, added, removed, byAgent: listed?.byAgent ?? false, ...(listed?.othersMayHaveWritten && { othersMayHaveWritten: true }) };
      })
      .sort(byPath);
    return { ofConversation: files.filter(({ path }) => ofSession.has(path)), others: files.filter(({ path }) => !ofSession.has(path)), branch, hooksOff: this.hooksOff(conversationId) };
  }

  /** Commits the chosen uncommitted files, as they are now, with the user's message and as the user. */
  async commit(conversationId: string, paths: string[], message: string): Promise<MadeCommit> {
    if (message.trim() === "") throw new HostProblemError({ code: "commit-needs-message" });
    if (paths.length === 0) throw new HostProblemError({ code: "commit-needs-files" });
    const { ofConversation, others } = await this.committable(conversationId);
    const uncommittedPaths = new Set([...ofConversation, ...others].map(({ path }) => path));
    const unchanged = paths.find((path) => !uncommittedPaths.has(path));
    if (unchanged !== undefined) throw new HostProblemError({ code: "not-an-uncommitted-change", path: unchanged });
    return commitFiles(this.workspaceOf(conversationId).path, paths, message, { ownersHooks: !this.hooksOff(conversationId) });
  }

  /** Off where the conversation's workspace, or the worktree it commits in, lies where a sandbox works or worked lately. */
  private hooksOff(conversationId: string) {
    const conversation = this.store.findConversation(conversationId);
    const workspace = conversation && this.store.findWorkspace(conversation.workspaceId);
    return workspace === undefined || repositoryHooksOff(this.store, [workspace.path, this.workspaceOf(conversationId).path]);
  }

  private readonly fileRuns = new CoalescedRuns<ProjectFiles>();

  files(conversationId: string): Promise<ProjectFiles> {
    return this.fileRuns.run(conversationId, () => this.filesNow(conversationId));
  }

  private async filesNow(conversationId: string): Promise<ProjectFiles> {
    const { files, truncated } = await projectFiles(this.workspaceOf(conversationId).path);
    return { paths: files, ...(truncated && { filesListedAtMost: MAX_SCANNED_FILES }) };
  }

  async readFile(conversationId: string, path: string): Promise<ProjectFileContent> {
    return readWorkspaceFile(this.workspaceOf(conversationId).path, path);
  }

  async resolveSymbol(conversationId: string, query: SymbolQuery): Promise<ResolveSymbolResult> {
    return resolveWorkspaceSymbol(this.workspaceOf(conversationId).path, query);
  }

  async diff(conversationId: string, scope: ChangeScope, path: string): Promise<FileChanges> {
    const workspace = this.workspaceOf(conversationId);
    const start = await this.startOf(conversationId, workspace, scope);
    const directories = await projectDirectories(workspace);
    const edits = this.agentEdits(conversationId, workspace, start.fromSeq);
    const agentEdits = edits.find((edit) => (isAbsolute(path) ? edit.path === path : projectPathOf(edit.path, directories) === path));
    const agentDiffs = (): FileChanges => ({ path, source: "agent", diffs: (agentEdits?.snippets ?? []).map(({ oldText, newText }) => snippetDiff(path, oldText, newText)) });
    if (isAbsolute(path)) {
      if (!agentEdits) throw new HostProblemError({ code: "agent-did-not-change-file", path });
      return agentDiffs();
    }
    if (!withinWorkspace(workspace, path)) throw new HostProblemError({ code: "not-a-workspace-file", path });
    if (start.commandWindows && !agentEdits && (await this.isTrackedOrUntracked(workspace, path))) {
      const { baseOf } = await changesSinceCommitsWithin(workspace.path, start.since!, start.commandWindows);
      return this.filesDiff(workspace, path, baseOf.get(path) ?? (await headOrEmptyTree(workspace.path)), null);
    }
    if (!start.revision) return start.since === undefined ? agentDiffs() : this.writtenSinceDiff(workspace, path, start.since, agentEdits ? agentDiffs() : null);
    return this.filesDiff(workspace, path, start.revision, agentEdits ? agentDiffs : null, start.base === "turn-start");
  }

  private async isTrackedOrUntracked(workspace: Workspace, path: string) {
    return (await isRepository(workspace.path)) && !(await isIgnored(workspace.path, path));
  }

  /** The file compared with `revision`, or the agent's own edits to it where it is as it was then. */
  private async filesDiff(workspace: Workspace, path: string, revision: string, agentDiffs: (() => FileChanges) | null, fromCheckpoint = false): Promise<FileChanges> {
    const after = await workspaceFileAt(workspace, path);
    const before = fromCheckpoint ? await this.checkpoints.fileAt(workspace, revision, path) : await fileAtRevision(workspace.path, revision, path);
    const unchanged = before.kind === after.kind && (before.kind !== "text" || (after.kind === "text" && before.text === after.text));
    if (unchanged && agentDiffs) return agentDiffs();
    return { path, source: "files", diffs: unchanged ? [] : [fileChangeDiff(path, before, after)] };
  }

  /** A file with no earlier version to compare with: the agent's own edits to it, or all of it if it is new, or else nothing to show. */
  private async writtenSinceDiff(workspace: Workspace, path: string, since: number, agentDiffs: FileChanges | null): Promise<FileChanges> {
    if (agentDiffs) return agentDiffs;
    if (await createdSince(workspace.path, path, since)) {
      return { path, source: "files", diffs: [fileChangeDiff(path, { kind: "missing" }, await workspaceFileAt(workspace, path))] };
    }
    const noEarlierVersion = hiddenBecause({ code: (await isRepository(workspace.path)) ? "diff-git-ignored" : "diff-not-a-repository" });
    return { path, source: "files", diffs: [{ ...fileChangeDiff(path, { kind: "missing" }, { kind: "missing" }), change: "modified", ...noEarlierVersion }] };
  }

  /** Resolves a file of the project, or one the agent changed anywhere in this conversation, to its workspace folder and absolute path. */
  resolveEditorTarget(conversationId: string, path: string, line: number): { project: string; file: string; line: number } {
    const workspace = this.workspaceOf(conversationId);
    if (!Number.isInteger(line) || line < 1) throw new HostProblemError({ code: "not-a-line-number", line: String(line) });
    const project = resolve(workspace.path);
    if (isAbsolute(path)) {
      const changedByAgent = this.agentEdits(conversationId, workspace, 0).some((edit) => edit.path === normalize(path));
      if (!changedByAgent) throw new HostProblemError({ code: "agent-did-not-change-file", path });
      return { project, file: normalize(path), line };
    }
    if (!withinWorkspace(workspace, path)) throw new HostProblemError({ code: "not-a-workspace-file", path });
    return { project, file: join(project, path), line };
  }

  /** Opens a file of the project, or one the agent changed anywhere in this conversation, in the editor Settings name. */
  async openInEditor(conversationId: string, path: string, line: number) {
    const target = this.resolveEditorTarget(conversationId, path, line);
    this.launchEditor(target.file, target.line);
  }

  /**
   * Opens a file of the project, or one the agent changed in this conversation, with the system's default program, or
   * as text if it is a script or no program is set for it; any other file only once the owner agreed. A link is checked
   * and opened as the file it leads to, as the system would open that file whatever the link's name.
   */
  async openFile(conversationId: string, path: string, ownerAgreed = false) {
    const realFile = this.linkedFile(conversationId, path, ownerAgreed);
    const opening = openingOf(realFile);
    if (opening === "refused") throw new HostProblemError({ code: "file-would-run", path });
    if (opening === "default") {
      if (await this.openWithDefault(realFile)) return;
      if (!(await looksLikeText(realFile))) throw new HostProblemError({ code: "no-program-for-file", path });
    }
    if (!(await this.openAsText(realFile))) throw new HostProblemError({ code: "file-cannot-open-as-text", path });
  }

  /** The same files, for a page on another computer to show: nothing is opened on the host, and a program is only offered as a download. */
  async fileToShow(conversationId: string, path: string, ownerAgreed = false): Promise<Omit<ShownFile, "grant">> {
    const realFile = this.linkedFile(conversationId, path, ownerAgreed);
    const opened = await openRegularFile(realFile).catch(() => {
      throw new HostProblemError({ code: "file-cannot-be-read", path });
    });
    if (!opened) throw new HostProblemError({ code: "not-a-regular-file", path });
    try {
      return { conversationId, name: basename(realFile), path: realFile, size: opened.size, view: await viewOf(realFile, opened) };
    } finally {
      await opened.handle.close();
    }
  }

  /** The real file a link leads to, once it is one the conversation's links may open. */
  private linkedFile(conversationId: string, path: string, ownerAgreed: boolean) {
    const workspace = this.workspaceOf(conversationId);
    const realFile = realPathOf(isAbsolute(path) ? normalize(path) : resolve(workspace.path, path));
    if (realFile === null) throw new HostProblemError(isAbsolute(path) ? { code: "file-does-not-exist", path } : { code: "file-does-not-exist-in", path, workspace: workspace.path });
    if (!ownerAgreed && !isWorkspaceOrAgentFile(realFile, workspace, this.agentEdits(conversationId, workspace, 0))) throw new OutsideWorkspace(realFile);
    return realFile;
  }

  /**
   * The changes, but for the files another conversation in the workspace wrote: of those only their write times tie to
   * this conversation's commands, those another's tool calls then name are left out, and those written while another
   * worked, with nothing to tell which wrote them, are marked.
   */
  private withoutOtherConversations(
    conversationId: string,
    workspace: Workspace,
    directories: string[],
    toolCalls: ToolCallWindow[],
    changes: TreeChange[],
    agentFiles: Map<string, unknown>,
  ): TreeChange[] {
    const timedByWrite = (change: TreeChange): change is TreeChange & { writtenAtMs: number } => change.writtenAtMs !== undefined && !agentFiles.has(change.path);
    const timed = changes.filter(timedByWrite);
    if (timed.length === 0) return changes;
    const own = withProjectPaths(toolCalls, directories);
    const others = this.store
      .othersToolCallsSince(conversationId, timed.reduce((earliest, { writtenAtMs }) => Math.min(earliest, writtenAtMs), Infinity) - COMMAND_WINDOW_SLACK_MS)
      .flatMap(({ events, turnEnds, firstMessageAt, lastEventAt, running }) => withProjectPaths(toolCallWindows(events, turnEnds, firstMessageAt, running ? Date.now() : lastEventAt), directories));
    if (others.length === 0) return changes;
    return changes.flatMap((change) => {
      if (!timedByWrite(change)) return [change];
      const writer = writerOf(change.path, change.writtenAtMs, own, others);
      return writer === "another" ? [] : writer === "either" ? [{ ...change, othersMayHaveWritten: true }] : [change];
    });
  }

  /** The agent's edits from `fromSeq` on, each at its absolute path, a path the agent gave relative to the workspace resolved against it. */
  private agentEdits(conversationId: string, workspace: Workspace, fromSeq: number) {
    return agentEditsIn(this.store.toolCallEventsFrom(conversationId, fromSeq)).map((edit) => ({ ...edit, path: resolve(workspace.path, edit.path) }));
  }

  private async startOf(conversationId: string, workspace: Workspace, scope: ChangeScope): Promise<ScopeStart> {
    if (scope === "session") return this.sessionStart(conversationId);
    if (scope === "uncommitted") {
      return (await isRepository(workspace.path)) ? { fromSeq: 0, revision: await headOrEmptyTree(workspace.path), base: "head" } : { fromSeq: 0, revision: null, base: "not-a-repository" };
    }
    await this.turnSnapshotReady(conversationId);
    const turn = this.store.latestTurnStart(conversationId);
    if (!turn) return { fromSeq: 0, revision: null, base: "no-turn" };
    if (!(await isRepository(workspace.path))) return { fromSeq: turn.seq, revision: null, since: turn.at, base: "turn-file-times" };
    const kept = turn.checkpoint !== null && (await this.checkpoints.keeps(workspace, turn.checkpoint));
    return kept ? { fromSeq: turn.seq, revision: turn.checkpoint, base: "turn-start" } : { fromSeq: turn.seq, revision: null, base: "turn-not-kept" };
  }

  /**
   * From the conversation's first message: a session holds everything the agent and its scripts wrote after it. Before
   * one, only the agent's edits count, such as those of a continued session's replayed history.
   */
  private sessionStart(conversationId: string): ScopeStart {
    const firstMessageAt = this.store.firstMessageAt(conversationId);
    if (firstMessageAt === null) return { fromSeq: 0, revision: null, base: "session" };
    const toolCalls = toolCallWindows(this.store.toolCallEventsFrom(conversationId, 0), this.store.turnEndTimes(conversationId), firstMessageAt, Date.now());
    const windows = toolCalls.filter(({ kind }) => kind === "execute");
    return { fromSeq: 0, revision: null, since: firstMessageAt, commandWindows: windows, toolCalls, base: "session" };
  }

  /**
   * The files written while the agent's commands ran: in a repository, those git lists as uncommitted, those its
   * excludes hide, and those of the commits made then, each compared with what it was before; a file in a commit counts
   * from before its earliest one.
   */
  private async writtenByCommands(workspace: Workspace, since: number, windows: TimeWindow[]): Promise<{ changes: TreeChange[]; truncated: boolean }> {
    if (windows.length === 0) return { changes: [], truncated: false };
    const counts = writtenWithin(windows);
    if (!(await isRepository(workspace.path))) return filesWritten(workspace.path, counts, MAX_SCANNED_FILES);
    const [uncommitted, ignored, committed] = await Promise.all([
      uncommittedChanges(workspace.path).then((changes) => changesWritten(workspace.path, changes ?? [], counts)),
      ignoredFilesWritten(workspace.path, counts, MAX_SCANNED_FILES),
      changesSinceCommitsWithin(workspace.path, since, windows),
    ]);
    const byPath = new Map([...ignored.changes, ...uncommitted, ...committed.changes].map((change) => [change.path, change]));
    return { changes: [...byPath.values()], truncated: ignored.truncated };
  }

  private async treeChanges(workspace: Workspace, scope: ChangeScope, start: ScopeStart): Promise<{ changes: TreeChange[] | null; committedPaths: Set<string>; truncated: boolean }> {
    const noCommits = new Set<string>();
    if (start.commandWindows) return { ...(await this.writtenByCommands(workspace, start.since!, start.commandWindows)), committedPaths: noCommits };
    if (start.since !== undefined) return { ...(await filesWrittenSince(workspace.path, start.since, MAX_SCANNED_FILES)), committedPaths: noCommits };
    if (!start.revision) return { changes: null, committedPaths: noCommits, truncated: false };
    if (scope !== "turn") return { changes: await uncommittedChanges(workspace.path), committedPaths: noCommits, truncated: false };
    const sinceTurnStart = await this.checkpoints.changesSince(workspace, start.revision);
    return { changes: sinceTurnStart?.changes ?? null, committedPaths: sinceTurnStart?.committedPaths ?? noCommits, truncated: false };
  }
}
