import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  changeScopes,
  type ChangedFile,
  type ChangeList,
  type ChangeScope,
  type ChangesBase,
  type CodeSymbolTarget,
  type FileChanges,
  type Landable,
  type ProjectFileContent,
  type ProjectFiles,
  type ResolveSymbolResult,
} from "../shared/changes.ts";
import { fileTree, type TreeFolder, type TreeNode } from "../shared/file-tree.ts";
import { isAbsolutePath } from "../shared/file-paths.ts";
import { EditInEditorButton, EditInEditorLink } from "./EditInEditor.tsx";
import { changesRequest } from "./changes-request.ts";
import { ChangesCodeView, FileCodeBlock, SymbolHoverTip, SymbolJumpPopover } from "./ChangesCodeView.tsx";
import { CanvasShown } from "./Canvas.tsx";
import { CommitChangesDialog } from "./CommitChanges.tsx";
import { changedFiles, drawnPastFirstRows, firstChangedLine, holdsSelection, isBigFolder, projectFilesWithChanges, ROWS_AT_ONCE, startsFolded, type ListedFile } from "./changes.ts";
import {
  activeCodeOf,
  canGoBack,
  canGoForward,
  EMPTY_HISTORY,
  isJumpModifier,
  jumpHistoryTo,
  originOf,
  pushCodeJump,
  stepHistory,
  summarizeHoverResult,
  type ChangesOrigin,
  type CodeNavigationHandlers,
  type CodePlace,
  type HoverTipSummary,
  type JumpPopoverState,
  type NavHistory,
  type SymbolHoverTarget,
  type SymbolJumpRequest,
} from "./code-navigation.ts";
import { DiffStyleChoice, diffStyle, EditedFile } from "./EditApproval.tsx";
import { hints } from "./hints.ts";
import { describedText } from "./host-error.ts";
import { formatNumber, t } from "./i18n/index.ts";
import { MergeIntoBranchDialog } from "./MergeIntoBranch.tsx";
import { MOUSE_STEP_EVENT } from "./mouse-steps.ts";
import { storedChoice } from "./stored-choice.ts";
import type { Step } from "./visit-trail.ts";
import { withHomeAsTilde } from "./workspace-folder.ts";
import { openInEditor } from "./open-file.ts";
import { openInLabel, useOpensIn } from "./opens-in.ts";

const words = t.canvas.changes;
const navWords = words.navigate;
const scopeLabels: Record<ChangeScope, string> = words.scope;
const changesScope = storedChoice<ChangeScope>("mirador-changes-scope", changeScopes, "turn");
const ignoredFiles = storedChoice<"shown" | "hidden">("mirador-changes-ignored", ["shown", "hidden"] as const, "shown");
const statusLetters: Record<ChangedFile["status"], string> = { added: "A", modified: "M", deleted: "D" };
const listViews = ["list", "tree", "all"] as const;
type ListView = (typeof listViews)[number];
const listViewLabels: Record<ListView, string> = words.view;
const listView = storedChoice<ListView>("mirador-changes-view", listViews, "all");

const listNotes: Partial<Record<ChangesBase, string>> = words.notes;
const nothingChanged = (list: ChangeList) => {
  if (list.base === "no-turn") return words.noTurnYet;
  if (list.base === "turn-not-kept") return words.agentEditedNothingThisTurn;
  return list.scope === "turn" ? words.nothingThisTurn : list.scope === "session" ? words.nothingThisSession : words.nothingUncommitted;
};

const listChanges = (conversationId: string, scope: ChangeScope) =>
  changesRequest(
    (requestId) => ({ type: "changes.list", requestId, conversationId, scope }),
    (message) => (message.type === "changes.listed" ? message.list : undefined),
  );

const fileChanges = (conversationId: string, scope: ChangeScope, path: string) =>
  changesRequest(
    (requestId) => ({ type: "changes.diff", requestId, conversationId, scope, path }),
    (message) => (message.type === "changes.diffed" ? message.changes : undefined),
  );

const landableOf = (conversationId: string) =>
  changesRequest(
    (requestId) => ({ type: "changes.landable", requestId, conversationId }),
    (message) => (message.type === "changes.landable-listed" ? message.landable : undefined),
  );

const listProjectFiles = (conversationId: string) =>
  changesRequest(
    (requestId) => ({ type: "changes.files", requestId, conversationId }),
    (message) => (message.type === "changes.files-listed" ? message.files : undefined),
  );

const readProjectFile = (conversationId: string, path: string) =>
  changesRequest(
    (requestId) => ({ type: "changes.read-file", requestId, conversationId, path }),
    (message) => (message.type === "changes.file-read" ? message.file : undefined),
  );

const resolveProjectSymbol = (conversationId: string, query: { path: string; line: number; column: number; lineText: string }) =>
  changesRequest(
    (requestId) => ({
      type: "changes.resolve-symbol",
      requestId,
      conversationId,
      path: query.path,
      line: query.line,
      column: query.column,
      lineText: query.lineText,
    }),
    (message) => (message.type === "changes.symbol-resolved" ? message.result : undefined),
  );

const SYMBOL_CACHE_LIMIT = 120;
const HOVER_PROBE_DELAY_MS = 65;
const resolvedSymbols = new Map<string, Promise<ResolveSymbolResult>>();

const symbolCacheKey = (conversationId: string, reloadWhen: string, query: { path: string; line: number; column: number; lineText: string }) =>
  `${conversationId}\0${reloadWhen}\0${query.path}\0${query.line}\0${query.column}\0${query.lineText}`;

function resolveSymbolCached(
  conversationId: string,
  reloadWhen: string,
  query: { path: string; line: number; column: number; lineText: string },
): Promise<ResolveSymbolResult> {
  const key = symbolCacheKey(conversationId, reloadWhen, query);
  const existing = resolvedSymbols.get(key);
  if (existing) {
    resolvedSymbols.delete(key);
    resolvedSymbols.set(key, existing);
    return existing;
  }
  const pending = resolveProjectSymbol(conversationId, query).catch((error) => {
    resolvedSymbols.delete(key);
    throw error;
  });
  resolvedSymbols.set(key, pending);
  if (resolvedSymbols.size > SYMBOL_CACHE_LIMIT) resolvedSymbols.delete(resolvedSymbols.keys().next().value!);
  return pending;
}

const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable);

type Loaded<T> = { value: T } | { error: string };

const LOADS_KEPT = 100;
const keptLoads = new Map<string, Loaded<unknown>>();
const keptLoadListeners = new Set<() => void>();
const selectedPaths = new Map<string, string | null>();
const foldOverrides = new Map<string, ReadonlyMap<string, boolean>>();
const navHistories = new Map<string, NavHistory>();

function keepLoad(key: string, loaded: Loaded<unknown>) {
  keptLoads.delete(key);
  keptLoads.set(key, loaded);
  if (keptLoads.size > LOADS_KEPT) keptLoads.delete(keptLoads.keys().next().value!);
  keptLoadListeners.forEach((listener) => listener());
}

function onKeptLoad(listener: () => void) {
  keptLoadListeners.add(listener);
  return () => keptLoadListeners.delete(listener);
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * What `load` answered last for `key`, kept while the app runs, so the view shows it at once when it opens again.
 * It loads again when it opens and each time `trigger` changes, one request at a time. A new answer shows in every open
 * view of `key`, whichever view asked for it, even one closed since; an answer like the kept one changes nothing.
 * A canvas kept behind another conversation's loads nothing: each load there runs git over the whole project, after
 * every tool call of an agent no one watches. Once it shows again, it loads if `key` or `trigger` changed meanwhile.
 */
function useKeptLoad<T>(key: string, load: () => Promise<T>, trigger: string): Loaded<T> | null {
  const shown = useContext(CanvasShown);
  const kept = useSyncExternalStore(onKeptLoad, () => keptLoads.get(key));
  const newest = useRef({ key, load });
  newest.current = { key, load };
  const running = useRef(false);
  const wantedAgain = useRef(false);
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    const wanted = `${key}\0${trigger}`;
    if (!shown || loadedFor.current === wanted) return;
    loadedFor.current = wanted;
    if (running.current) {
      wantedAgain.current = true;
      return;
    }
    running.current = true;
    (async () => {
      do {
        wantedAgain.current = false;
        const { key, load } = newest.current;
        const answer: Loaded<unknown> = await load().then(
          (value) => ({ value }),
          (error) => ({ error: errorText(error) }),
        );
        if (JSON.stringify(answer) === JSON.stringify(keptLoads.get(key))) continue;
        keepLoad(key, answer);
      } while (wantedAgain.current);
      running.current = false;
    })();
  }, [key, trigger, shown]);
  return (kept as Loaded<T> | undefined) ?? null;
}

/** What every row of the list needs: which file is open, the open file's line changes, and how to open another. */
interface RowContext {
  conversationId: string;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  selectedFile: ReactNode;
  homeDir: string;
}

interface Folding {
  everyFile: boolean;
  isFolded: (folder: TreeFolder<ListedFile>, insideBigFolder: boolean) => boolean;
  toggle: (folder: TreeFolder<ListedFile>, insideBigFolder: boolean) => void;
}

const indentedBy = (depth: number) => ({ "--depth": depth }) as CSSProperties;

/** The files' added and removed lines together, leaving out binary files and those only the agent's snippets describe. */
function LineCounts({ files }: { files: ChangedFile[] }) {
  const counted = files.filter(({ added }) => added !== null);
  if (counted.length === 0) return null;
  const added = counted.reduce((total, file) => total + file.added!, 0);
  const removed = counted.reduce((total, file) => total + file.removed!, 0);
  return (
    <span className="edit-counts">
      <span className="added-count">+{added}</span> <span className="removed-count">−{removed}</span>
    </span>
  );
}

function FileRow({ file, name, depth, rows }: { file: ListedFile; name: string; depth: number; rows: RowContext }) {
  const selected = file.path === rows.selectedPath;
  const { change } = file;
  return (
    <li style={indentedBy(depth)} className="changed-file-item">
      <button
        type="button"
        className={`changed-file status-${change?.status ?? "unchanged"} ${selected ? "selected" : ""}`}
        style={indentedBy(depth)}
        data-path={withHomeAsTilde(file.path, rows.homeDir)}
        aria-pressed={selected}
        onClick={() => rows.onSelect(file.path)}
      >
        <span className="change-status" title={change ? words.status[change.status] : undefined}>
          {change && statusLetters[change.status]}
        </span>
        <span className="changed-path">{name}</span>
        {change && <LineCounts files={[change]} />}
        {change?.byAgent && (
          <span className="by-agent" aria-label={words.changedByAgent} data-hint={hints.changesByAgent}>
            ●
          </span>
        )}
        {file.fromCommit && (
          <span className="from-commit" data-hint={hints.changesFromCommit}>
            {words.commit}
          </span>
        )}
      </button>
      {change?.status !== "deleted" && !isAbsolutePath(file.path) && (
        <EditInEditorButton conversationId={rows.conversationId} file={file.path} className="changed-file-edit" />
      )}
      {selected && rows.selectedFile}
    </li>
  );
}

function FolderRow({ folder, depth, rows, folding, insideBigFolder }: { folder: TreeFolder<ListedFile>; depth: number; rows: RowContext; folding: Folding; insideBigFolder: boolean }) {
  const folded = folding.isFolded(folder, insideBigFolder);
  const changes = folder.items.flatMap(({ change }) => (change ? [change] : []));
  const summary = folding.everyFile ? (changes.length > 0 ? words.changedInFolder(changes.length) : null) : words.filesInFolder(changes.length);
  return (
    <li>
      <button type="button" className={`changed-folder ${changes.length === 0 ? "unchanged" : ""}`} style={indentedBy(depth)} aria-expanded={!folded} onClick={() => folding.toggle(folder, insideBigFolder)}>
        <FolderIcon open={!folded} />
        <span className="folder-name">{folder.name}</span>
        {folded && summary && (
          <>
            <span className="folder-file-count">{summary}</span>
            <LineCounts files={changes} />
          </>
        )}
      </button>
      {!folded && (
        <ul className="folder-children" style={indentedBy(depth)}>
          <TreeRows nodes={folder.children} depth={depth + 1} rows={rows} folding={folding} insideBigFolder={insideBigFolder || isBigFolder(folder)} />
        </ul>
      )}
    </li>
  );
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg className="folder-icon" viewBox="0 0 16 16" aria-hidden="true">
      {open ? (
        <>
          <path d="M1.5 4a1 1 0 0 1 1-1h3.4l1.5 1.5h5.1a1 1 0 0 1 1 1V7H4.4a1 1 0 0 0-.93.63L1.5 12.5z" fill="currentColor" opacity="0.55" />
          <path d="M3.6 7.8h11.2l-2.1 5.2H1.5z" fill="currentColor" />
        </>
      ) : (
        <path d="M1.5 4a1 1 0 0 1 1-1h3.4l1.5 1.5h6.1a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="currentColor" />
      )}
    </svg>
  );
}

function TreeRows({ nodes, depth, rows, folding, insideBigFolder }: { nodes: TreeNode<ListedFile>[]; depth: number; rows: RowContext; folding: Folding; insideBigFolder: boolean }) {
  return (
    <FirstRows items={nodes} depth={depth} drawnPastFirst={drawnPastFirstRows(nodes, rows.selectedPath, folding.everyFile)}>
      {(node) =>
        node.kind === "folder" ? (
          <FolderRow key={node.path} folder={node} depth={depth} rows={rows} folding={folding} insideBigFolder={insideBigFolder} />
        ) : (
          <FileRow key={node.item.path} file={node.item} name={node.name} depth={depth} rows={rows} />
        )
      }
    </FirstRows>
  );
}

/** The first rows of a long list, and a button that draws more of them, so a list of thousands of files does not stall the page. */
function FirstRows<T>({ items, depth, drawnPastFirst, children }: { items: readonly T[]; depth: number; drawnPastFirst: (item: T) => boolean; children: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(ROWS_AT_ONCE);
  const drawn = items.filter((item, index) => index < shown || drawnPastFirst(item));
  const notShown = items.length - drawn.length;
  return (
    <>
      {drawn.map(children)}
      {notShown > 0 && (
        <li style={indentedBy(depth)}>
          <button type="button" className="link more-rows" style={indentedBy(depth)} onClick={() => setShown(shown + ROWS_AT_ONCE)}>
            {words.showMore(formatNumber(Math.min(notShown, ROWS_AT_ONCE)), formatNumber(notShown))}
          </button>
        </li>
      )}
    </>
  );
}

/** A section of the list, as whole paths or as a tree of folders; the selected file's line changes open under its row. */
function FileSection({ title, hint, files, asTree, rows, folding }: { title: string; hint?: string; files: ListedFile[]; asTree: boolean; rows: RowContext; folding: Folding }) {
  const tree = useMemo(() => (asTree ? fileTree(files, ({ path }) => withHomeAsTilde(path, rows.homeDir)) : []), [asTree, files, rows.homeDir]);
  if (files.length === 0) return null;
  return (
    <section className="changes-section" aria-label={title}>
      <h3 data-hint={hint}>{title}</h3>
      <ul>
        {asTree ? (
          <TreeRows nodes={tree} depth={0} rows={rows} folding={folding} insideBigFolder={false} />
        ) : (
          <FirstRows items={files} depth={0} drawnPastFirst={({ path }) => path === rows.selectedPath}>
            {(file) => <FileRow key={file.path} file={file} name={withHomeAsTilde(file.path, rows.homeDir)} depth={0} rows={rows} />}
          </FirstRows>
        )}
      </ul>
    </section>
  );
}

function UnchangedFile({
  conversationId,
  path,
  reloadWhen,
  onJumpSymbol,
  onHoverSymbol,
}: {
  conversationId: string;
  path: string;
  reloadWhen: string;
  onJumpSymbol: (request: SymbolJumpRequest) => void;
  onHoverSymbol: (target: SymbolHoverTarget | null, modifierHeld: boolean) => void;
}) {
  const opensIn = useOpensIn();
  const loaded = useKeptLoad<ProjectFileContent>(`file ${conversationId} ${path}`, () => readProjectFile(conversationId, path), reloadWhen);
  const file = loaded && "value" in loaded && loaded.value.path === path ? loaded.value : null;
  const rows = useMemo(
    () => (file && !file.hiddenBecause ? file.lines.map((text, index) => ({ kind: "context" as const, oldLine: index + 1, newLine: index + 1, text })) : null),
    [file],
  );
  return (
    <div className="changes-diff">
      <div className="edit-approval-bar">
        <span className="review-empty">{words.noChangesInFile}</span>
        <span className="spacer" />
        {!isAbsolutePath(path) && <EditInEditorLink conversationId={conversationId} file={path} />}
        <button type="button" className="link" data-hint={hints.changesOpenInEditor} onClick={() => openInEditor(conversationId, path, 1)}>
          {openInLabel(opensIn)}
        </button>
      </div>
      {loaded && "error" in loaded ? (
        <p className="review-empty">{loaded.error}</p>
      ) : file?.hiddenBecause ? (
        <p className="review-empty">{t.chat.edits.notShown(describedText(file.hiddenBecause, file.hiddenBecauseAbout))}</p>
      ) : rows ? (
        rows.length === 0 ? (
          <p className="review-empty">{navWords.emptyFile}</p>
        ) : (
          <FileCodeBlock path={path} rows={rows} className="unchanged-code-block" onJumpSymbol={onJumpSymbol} onHoverSymbol={onHoverSymbol} />
        )
      ) : (
        <p className="review-empty">{navWords.loadingFile(path)}</p>
      )}
    </div>
  );
}

function SelectedFile({
  conversationId,
  file,
  loaded,
  homeDir,
  onJumpSymbol,
  onHoverSymbol,
}: {
  conversationId: string;
  file: ChangedFile;
  loaded: Loaded<FileChanges | null> | null;
  homeDir: string;
  onJumpSymbol: (request: SymbolJumpRequest) => void;
  onHoverSymbol: (target: SymbolHoverTarget | null, modifierHeld: boolean) => void;
}) {
  const style = diffStyle.use();
  const opensIn = useOpensIn();
  const changes = loaded && "value" in loaded && loaded.value?.path === file.path ? loaded.value : null;
  const navigation: CodeNavigationHandlers | undefined = isAbsolutePath(file.path) ? undefined : { path: file.path, onJumpSymbol, onHoverSymbol };
  return (
    <div className="changes-diff">
      <div className="edit-approval-bar">
        <span className="spacer" />
        {changes && file.status !== "deleted" && (
          <>
            {!isAbsolutePath(file.path) && <EditInEditorLink conversationId={conversationId} file={file.path} />}
            <button
              type="button"
              className="link"
              data-hint={hints.changesOpenInEditor}
              onClick={() => openInEditor(conversationId, file.path, firstChangedLine(changes))}
            >
              {openInLabel(opensIn)}
            </button>
          </>
        )}
        <DiffStyleChoice style={style} />
      </div>
      {loaded && "error" in loaded && <p className="review-empty">{loaded.error}</p>}
      {changes?.source === "agent" && <p className="hint">{words.agentsOwnEdits}</p>}
      {changes && changes.diffs.length === 0 && <p className="review-empty">{words.noLineChanges}</p>}
      {changes?.diffs.map((diff, index) => (
        <EditedFile key={index} edit={{ ...diff, path: withHomeAsTilde(diff.path, homeDir) }} style={style} unlocatedHint={null} navigation={navigation} />
      ))}
    </div>
  );
}

type LandableOnBranch = Landable & { branch: string };

const hasCommitsToMerge = (landable: Landable | null): landable is LandableOnBranch => landable !== null && landable.branch !== null && landable.ahead > 0;

/** The files this turn, or the uncommitted work, changed; the agent's own edits are marked, and a file's line changes open under its row. */
export function ChangesView({ conversationId, refreshPoint, homeDir }: { conversationId: string; refreshPoint: number; homeDir: string }) {
  const scope = changesScope.use();
  const rootRef = useRef<HTMLDivElement>(null);
  const [refreshes, setRefreshes] = useState(0);
  const [committing, setCommitting] = useState(false);
  const [madeCommit, setMadeCommit] = useState<string | null>(null);
  const [merging, setMerging] = useState<LandableOnBranch | null>(null);
  const [mergeNote, setMergeNote] = useState<string | null>(null);
  const reloadWhen = `${refreshPoint} ${refreshes}`;
  const [selectedPath, setSelectedPath] = useState(selectedPaths.get(conversationId) ?? null);
  const [navHistory, setNavHistoryState] = useState<NavHistory>(() => navHistories.get(conversationId) ?? EMPTY_HISTORY);
  const setNavHistory = (next: NavHistory | ((current: NavHistory) => NavHistory)) => {
    setNavHistoryState((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      navHistories.set(conversationId, resolved);
      return resolved;
    });
  };
  const [jumpPopover, setJumpPopover] = useState<JumpPopoverState | null>(null);
  const [hoverTip, setHoverTip] = useState<{ summary: HoverTipSummary; x: number; y: number } | null>(null);
  const jumpRequestId = useRef(0);
  const hoveredSymRef = useRef<SymbolHoverTarget | null>(null);
  const activeHoverElRef = useRef<HTMLElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverProbeIdRef = useRef(0);
  const savedScrollTopRef = useRef<number | null>(null);
  const activeCode = activeCodeOf(navHistory);

  const loadedList = useKeptLoad(`list ${conversationId} ${scope}`, () => listChanges(conversationId, scope), reloadWhen);
  const list = loadedList && "value" in loadedList ? loadedList.value : null;
  const loadedLandable = useKeptLoad(`landable ${conversationId}`, () => landableOf(conversationId), reloadWhen);
  const landable = loadedLandable && "value" in loadedLandable ? loadedLandable.value : null;
  const showIgnored = ignoredFiles.use() === "shown";
  const hiddenIgnored = useMemo(() => (list && !showIgnored ? list.project.filter(({ ignored }) => ignored) : []), [list, showIgnored]);
  const visible = useMemo(() => (list && hiddenIgnored.length > 0 ? { ...list, project: list.project.filter(({ ignored }) => !ignored) } : list), [list, hiddenIgnored]);
  const files = visible ? [...visible.project, ...visible.committed, ...visible.outside] : [];
  const selected = files.find(({ path }) => path === selectedPath) ?? null;
  const loadedDiff = useKeptLoad<FileChanges | null>(
    `diff ${conversationId} ${scope} ${selected?.path}`,
    () => (selected ? fileChanges(conversationId, scope, selected.path) : Promise.resolve(null)),
    reloadWhen,
  );
  const activeCodeModified = activeCode ? (files.find(({ path }) => path === activeCode.path) ?? null) : null;
  const loadedActiveFile = useKeptLoad<ProjectFileContent | null>(
    `file ${conversationId} ${activeCode?.path ?? ""}`,
    () => (activeCode ? readProjectFile(conversationId, activeCode.path) : Promise.resolve(null)),
    reloadWhen,
  );
  const loadedActiveDiff = useKeptLoad<FileChanges | null>(
    `diff ${conversationId} ${scope} ${activeCodeModified?.path ?? ""}`,
    () => (activeCodeModified ? fileChanges(conversationId, scope, activeCodeModified.path) : Promise.resolve(null)),
    reloadWhen,
  );
  const activeCodeDiff =
    activeCodeModified && loadedActiveDiff && "value" in loadedActiveDiff && loadedActiveDiff.value?.path === activeCodeModified.path
      ? loadedActiveDiff.value.diffs[0]
      : undefined;

  const view = listView.use();
  const everyFile = view === "all";
  const loadedProjectFiles = useKeptLoad<ProjectFiles | null>(
    `files ${conversationId} ${everyFile}`,
    () => (everyFile ? listProjectFiles(conversationId) : Promise.resolve(null)),
    reloadWhen,
  );
  const projectFiles = everyFile && loadedProjectFiles && "value" in loadedProjectFiles ? loadedProjectFiles.value : null;
  const sections = useMemo(() => {
    if (!visible) return null;
    const splitByAgent = visible.scope === "turn" && !projectFiles;
    const othersMayHaveWritten = projectFiles ? [] : visible.project.filter((file) => file.othersMayHaveWritten);
    return {
      project: projectFiles ? projectFilesWithChanges(visible, projectFiles.paths) : splitByAgent ? [] : changedFiles(visible.project.filter((file) => !file.othersMayHaveWritten)),
      othersMayHaveWritten: changedFiles(othersMayHaveWritten),
      editedByAgent: splitByAgent ? changedFiles(visible.project.filter(({ byAgent }) => byAgent)) : [],
      changedOtherwise: splitByAgent ? changedFiles(visible.project.filter(({ byAgent }) => !byAgent)) : [],
      committed: projectFiles ? [] : changedFiles(visible.committed),
      outside: changedFiles(visible.outside),
    };
  }, [visible, projectFiles]);
  const unchangedSelected = !selected && selectedPath !== null && Boolean(sections?.project.some(({ path, change }) => path === selectedPath && !change));

  const isVisible = () => Boolean(rootRef.current && rootRef.current.isConnected && !rootRef.current.closest("[hidden]"));

  const clearHoverVisual = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoverProbeIdRef.current += 1;
    activeHoverElRef.current?.classList.remove("code-sym-pending", "code-sym-jumpable");
    activeHoverElRef.current = null;
    setHoverTip(null);
  };

  const boundsRect = () => {
    const body = rootRef.current?.closest(".canvas-body")?.getBoundingClientRect() ?? rootRef.current?.getBoundingClientRect();
    if (body && body.width > 0 && body.height > 0) return body;
    return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
  };

  const probeHoveredSymbol = (target: SymbolHoverTarget) => {
    if (jumpPopover) return;
    if (activeHoverElRef.current === target.element) return;
    clearHoverVisual();
    activeHoverElRef.current = target.element;
    const probeId = ++hoverProbeIdRef.current;
    const key = symbolCacheKey(conversationId, reloadWhen, target);
    const runProbe = () => {
      resolveSymbolCached(conversationId, reloadWhen, target).then(
        (result) => {
          if (hoverProbeIdRef.current !== probeId || !target.element.isConnected) return;
          target.element.classList.remove("code-sym-pending");
          const summary = summarizeHoverResult(result);
          if (summary?.jumpable) target.element.classList.add("code-sym-jumpable");
          if (!summary) return;
          const rect = target.element.getBoundingClientRect();
          const container = boundsRect();
          const tipWidth = Math.min(420, Math.max(220, container.width - 16));
          const x = Math.max(container.left + 8, Math.min(rect.left, container.right - tipWidth - 8));
          const tipHeight = summary.preview ? 54 : 30;
          const above = rect.top - tipHeight - 6;
          const below = rect.bottom + 6;
          const y = above >= container.top + 8 ? above : Math.max(container.top + 8, Math.min(below, container.bottom - tipHeight - 8));
          setHoverTip({ summary, x, y });
        },
        () => {
          if (hoverProbeIdRef.current !== probeId) return;
          target.element.classList.remove("code-sym-pending");
        },
      );
    };
    if (resolvedSymbols.has(key)) {
      runProbe();
    } else {
      target.element.classList.add("code-sym-pending");
      hoverTimerRef.current = setTimeout(runProbe, HOVER_PROBE_DELAY_MS);
    }
  };

  const hoverActionsRef = useRef({ probe: probeHoveredSymbol, clear: clearHoverVisual, visible: isVisible });
  hoverActionsRef.current = { probe: probeHoveredSymbol, clear: clearHoverVisual, visible: isVisible };

  const handleHoverSymbol = (target: SymbolHoverTarget | null, modifierHeld: boolean) => {
    hoveredSymRef.current = target;
    if (modifierHeld && target) hoverActionsRef.current.probe(target);
    else hoverActionsRef.current.clear();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!hoverActionsRef.current.visible()) return;
      if (isJumpModifier(event) && hoveredSymRef.current?.element.isConnected) {
        hoverActionsRef.current.probe(hoveredSymRef.current);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isJumpModifier(event)) hoverActionsRef.current.clear();
    };
    const onBlur = () => hoverActionsRef.current.clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      hoverActionsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const scroller = root?.closest(".canvas-body") ?? root;
    const clearOnScroll = () => hoverActionsRef.current.clear();
    scroller?.addEventListener("scroll", clearOnScroll, { capture: true, passive: true });
    return () => scroller?.removeEventListener("scroll", clearOnScroll, { capture: true });
  }, []);

  const currentOrigin = (): ChangesOrigin => ({
    kind: "changes",
    selectedPath,
    label: selectedPath ? (selectedPath.split("/").at(-1) ?? selectedPath) : t.canvas.bar.changes,
  });

  const applyHistory = (next: NavHistory) => {
    clearHoverVisual();
    setJumpPopover(null);
    const leavingList = !activeCode && activeCodeOf(next) !== null;
    if (leavingList) {
      const scroller = rootRef.current?.closest(".canvas-body");
      if (scroller) savedScrollTopRef.current = scroller.scrollTop;
    }
    setNavHistory(next);
    const entry = next.index >= 0 ? next.entries[next.index] : undefined;
    if (entry?.kind === "changes" && entry.selectedPath !== selectedPath) {
      selectedPaths.set(conversationId, entry.selectedPath);
      setSelectedPath(entry.selectedPath);
    }
  };

  useLayoutEffect(() => {
    if (activeCode || savedScrollTopRef.current === null) return;
    const scroller = rootRef.current?.closest(".canvas-body");
    if (scroller) scroller.scrollTop = savedScrollTopRef.current;
    savedScrollTopRef.current = null;
  }, [activeCode !== null]);

  const openCodePlace = (target: CodePlace) => {
    clearHoverVisual();
    setJumpPopover(null);
    if (!activeCode) {
      const scroller = rootRef.current?.closest(".canvas-body");
      if (scroller) savedScrollTopRef.current = scroller.scrollTop;
    }
    setNavHistory((current) => pushCodeJump(current, currentOrigin(), target));
  };

  const closeCodeView = () => {
    const origin = originOf(navHistory);
    clearHoverVisual();
    setJumpPopover(null);
    setNavHistory(EMPTY_HISTORY);
    if (origin && origin.selectedPath !== selectedPath) {
      selectedPaths.set(conversationId, origin.selectedPath);
      setSelectedPath(origin.selectedPath);
    }
  };

  const popoverPosition = (anchorRect: DOMRect, estimatedHeight: number) => {
    const container = boundsRect();
    const popoverWidth = Math.min(440, Math.max(240, container.width - 16));
    const x = Math.max(container.left + 8, Math.min(anchorRect.left, container.right - popoverWidth - 8));
    const below = anchorRect.bottom + 6;
    const fitsBelow = below + estimatedHeight <= container.bottom - 8;
    const above = anchorRect.top - estimatedHeight - 6;
    const y = fitsBelow || above < container.top + 8 ? Math.max(container.top + 8, Math.min(below, container.bottom - 80)) : above;
    return { x, y };
  };

  const jumpToSymbol = async (request: SymbolJumpRequest) => {
    const id = ++jumpRequestId.current;
    clearHoverVisual();
    setJumpPopover(null);
    try {
      const result = await resolveSymbolCached(conversationId, reloadWhen, request);
      if (jumpRequestId.current !== id || !result.symbol) return;
      if (result.targets.length === 1) {
        const only = result.targets[0]!;
        openCodePlace({ kind: "code", path: only.path, line: only.line, endLine: only.endLine, symbol: result.symbol });
        return;
      }
      if (result.targets.length > 1) {
        const estimatedHeight = Math.min(320, 44 + result.targets.length * 52);
        const { x, y } = popoverPosition(request.anchorRect, estimatedHeight);
        setJumpPopover({ kind: "choices", symbol: result.symbol, targets: result.targets, sourcePath: request.path, sourceLine: request.line, x, y });
        return;
      }
      const { x, y } = popoverPosition(request.anchorRect, 80);
      setJumpPopover({
        kind: "empty",
        symbol: result.symbol,
        external: result.external,
        alreadyAtDeclaration: result.alreadyAtDeclaration,
        sourcePath: request.path,
        sourceLine: request.line,
        x,
        y,
      });
    } catch (failure) {
      if (jumpRequestId.current !== id) return;
      const { x, y } = popoverPosition(request.anchorRect, 80);
      setJumpPopover({
        kind: "empty",
        symbol: errorText(failure),
        sourcePath: request.path,
        sourceLine: request.line,
        x,
        y,
      });
    }
  };

  const navHistoryRef = useRef(navHistory);
  navHistoryRef.current = navHistory;
  const navActionsRef = useRef({
    step: (delta: -1 | 1) => applyHistory(stepHistory(navHistoryRef.current, delta)),
    closePopover: () => setJumpPopover(null),
    closeCode: closeCodeView,
    hasPopover: Boolean(jumpPopover),
    hasCode: Boolean(activeCode),
    hasDialog: committing || merging !== null,
    visible: isVisible,
  });
  navActionsRef.current = {
    step: (delta: -1 | 1) => applyHistory(stepHistory(navHistoryRef.current, delta)),
    closePopover: () => setJumpPopover(null),
    closeCode: closeCodeView,
    hasPopover: Boolean(jumpPopover),
    hasCode: Boolean(activeCode),
    hasDialog: committing || merging !== null,
    visible: isVisible,
  };

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const onMouseStep = (event: Event) => {
      const step = (event as CustomEvent<Step>).detail;
      if (step === "back" && canGoBack(navHistoryRef.current)) {
        event.preventDefault();
        event.stopPropagation();
        navActionsRef.current.step(-1);
      } else if (step === "forward" && canGoForward(navHistoryRef.current)) {
        event.preventDefault();
        event.stopPropagation();
        navActionsRef.current.step(1);
      }
    };
    element.addEventListener(MOUSE_STEP_EVENT, onMouseStep);
    return () => element.removeEventListener(MOUSE_STEP_EVENT, onMouseStep);
  }, []);

  useEffect(() => {
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (!navActionsRef.current.visible() || event.defaultPrevented || isTextField(event.target)) return;
      if (event.key === "Escape") {
        if (navActionsRef.current.hasPopover) {
          event.preventDefault();
          navActionsRef.current.closePopover();
        } else if (navActionsRef.current.hasCode && !navActionsRef.current.hasDialog) {
          event.preventDefault();
          navActionsRef.current.closeCode();
        }
        return;
      }
      const isBackShortcut =
        event.key === "BrowserBack" ||
        (event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.key === "[") ||
        (event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey && event.key === "ArrowLeft") ||
        (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === "ArrowLeft");
      const isForwardShortcut =
        event.key === "BrowserForward" ||
        (event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.key === "]") ||
        (event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey && event.key === "ArrowRight") ||
        (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === "ArrowRight");
      if (isBackShortcut && canGoBack(navHistoryRef.current)) {
        event.preventDefault();
        navActionsRef.current.step(-1);
      } else if (isForwardShortcut && canGoForward(navHistoryRef.current)) {
        event.preventDefault();
        navActionsRef.current.step(1);
      }
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, []);

  const toggle = (path: string) => {
    const next = path === selectedPath ? null : path;
    selectedPaths.set(conversationId, next);
    setSelectedPath(next);
  };
  const selectedFile = selected ? (
    <SelectedFile
      conversationId={conversationId}
      file={selected}
      loaded={loadedDiff}
      homeDir={homeDir}
      onJumpSymbol={jumpToSymbol}
      onHoverSymbol={handleHoverSymbol}
    />
  ) : (
    unchangedSelected && (
      <UnchangedFile
        conversationId={conversationId}
        path={selectedPath!}
        reloadWhen={reloadWhen}
        onJumpSymbol={jumpToSymbol}
        onHoverSymbol={handleHoverSymbol}
      />
    )
  );
  const rows: RowContext = { conversationId, selectedPath, onSelect: toggle, selectedFile, homeDir };
  const [overrides, setOverrides] = useState(foldOverrides.get(conversationId) ?? new Map<string, boolean>());
  const keepOverrides = (next: Map<string, boolean>) => {
    foldOverrides.set(conversationId, next);
    setOverrides(next);
  };
  const everyFolderFoldedKey = `${view} every folder`;
  const foldEveryFolder = () => keepOverrides(new Map([...overrides].filter(([key]) => !key.startsWith(`${view} `))).set(everyFolderFoldedKey, true));
  const foldingOf = (section: string): Folding => {
    const keyOf = (folder: TreeFolder<ListedFile>) => `${view} ${section} ${folder.path}`;
    const isFolded = (folder: TreeFolder<ListedFile>, insideBigFolder: boolean) =>
      overrides.get(keyOf(folder)) ?? (overrides.get(everyFolderFoldedKey) || (!holdsSelection(folder, selectedPath) && startsFolded(folder, everyFile, insideBigFolder)));
    return {
      everyFile,
      isFolded,
      toggle: (folder, insideBigFolder) => keepOverrides(new Map(overrides).set(keyOf(folder), !isFolded(folder, insideBigFolder))),
    };
  };

  const viewDiffOf = (path: string) => {
    clearHoverVisual();
    setJumpPopover(null);
    savedScrollTopRef.current = null;
    setNavHistory(EMPTY_HISTORY);
    selectedPaths.set(conversationId, path);
    setSelectedPath(path);
    const cleaned = new Map([...overrides].filter(([key, folded]) => !folded || (key !== everyFolderFoldedKey && !path.startsWith(`${key.split(" ").slice(2).join(" ")}/`))));
    if (cleaned.size !== overrides.size) keepOverrides(cleaned);
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(".changed-file.selected")?.scrollIntoView({ block: "nearest" }));
  };

  const loadedActiveFileForView =
    loadedActiveFile && "error" in loadedActiveFile
      ? loadedActiveFile
      : loadedActiveFile && "value" in loadedActiveFile && loadedActiveFile.value
        ? { value: loadedActiveFile.value }
        : null;

  return (
    <div ref={rootRef} className={`changes${activeCode ? " code-open" : ""}`}>
      {activeCode ? (
        <ChangesCodeView
          conversationId={conversationId}
          place={activeCode}
          history={navHistory}
          loadedFile={loadedActiveFileForView}
          modifiedFile={activeCodeModified}
          modifiedDiff={activeCodeDiff}
          onJumpSymbol={jumpToSymbol}
          onHoverSymbol={handleHoverSymbol}
          onBack={() => applyHistory(stepHistory(navHistory, -1))}
          onForward={() => applyHistory(stepHistory(navHistory, 1))}
          onBreadcrumb={(index) => applyHistory(jumpHistoryTo(navHistory, index))}
          onViewDiff={viewDiffOf}
          onClose={closeCodeView}
        />
      ) : (
        <>
          <div className="changes-bar">
            <div className="diff-style" role="group" aria-label={words.since}>
              {changeScopes.map((each) => (
                <button key={each} type="button" className={scope === each ? "on" : ""} aria-pressed={scope === each} data-hint={hints.changesScope[each]} onClick={() => changesScope.set(each)}>
                  {scopeLabels[each]}
                </button>
              ))}
            </div>
            {scope === "session" && (
              <div className="diff-style" role="group" aria-label={words.ignoredFiles}>
                <button
                  type="button"
                  className={showIgnored ? "on" : ""}
                  aria-pressed={showIgnored}
                  data-hint={hints.changesIgnored}
                  onClick={() => ignoredFiles.set(showIgnored ? "hidden" : "shown")}
                >
                  {words.ignoredFiles}
                </button>
              </div>
            )}
            <span className="spacer" />
            {view !== "list" && (
              <button type="button" className="link" data-hint={hints.changesFoldAll} onClick={foldEveryFolder}>
                {words.foldAll}
              </button>
            )}
            <div className="diff-style" role="group" aria-label={words.showAs}>
              {listViews.map((each) => (
                <button key={each} type="button" className={view === each ? "on" : ""} aria-pressed={view === each} data-hint={hints.changesView[each]} onClick={() => listView.set(each)}>
                  {listViewLabels[each]}
                </button>
              ))}
            </div>
            <button type="button" className="link" data-hint={hints.changesRefresh} onClick={() => setRefreshes((count) => count + 1)}>
              {words.refresh}
            </button>
            {list?.inRepository && (
              <button type="button" className="link" data-hint={hints.changesCommit} onClick={() => setCommitting(true)}>
                {words.commitDialog.open}
              </button>
            )}
            {hasCommitsToMerge(landable) && (
              <button type="button" className="link" data-hint={hints.changesMerge} onClick={() => setMerging(landable)}>
                {words.merge.open(landable.ahead, landable.branch)}
              </button>
            )}
          </div>
          {landable?.hooksOff && hasCommitsToMerge(landable) && <p className="hint merge-hooks-off">{words.hooksOffWhileSandboxed}</p>}
          {merging && (
            <MergeIntoBranchDialog
              landable={merging}
              conversationId={conversationId}
              onClose={() => setMerging(null)}
              onChanged={() => setRefreshes((count) => count + 1)}
              onDone={(note) => {
                setMerging(null);
                setMergeNote(note);
                setRefreshes((count) => count + 1);
              }}
            />
          )}
          {committing && (
            <CommitChangesDialog
              conversationId={conversationId}
              onClose={() => setCommitting(false)}
              onCommitted={({ revision, subject }, fileCount) => {
                setCommitting(false);
                setMadeCommit(words.commitDialog.committed(fileCount, revision, subject));
                setRefreshes((count) => count + 1);
              }}
            />
          )}
          {madeCommit && (
            <p className="hint commit-made" role="status">
              {madeCommit}
            </p>
          )}
          {mergeNote && (
            <p className="hint commit-made" role="status">
              {mergeNote}
            </p>
          )}
          {loadedList && "error" in loadedList ? <p className="review-empty">{loadedList.error}</p> : !visible && <p className="changes-none">{words.loading}</p>}
          {visible && listNotes[visible.base] && <p className="hint">{listNotes[visible.base]}</p>}
          {visible?.filesCheckedAtMost !== undefined && (
            <p className="review-empty">{words.checkedAtMost(formatNumber(visible.filesCheckedAtMost))}</p>
          )}
          {hiddenIgnored.length > 0 && <p className="hint">{words.ignoredHidden(hiddenIgnored.length)}</p>}
          {visible && files.length === 0 && hiddenIgnored.length === 0 && (
            <p className="changes-none">
              {nothingChanged(visible)}{" "}
              {visible.base === "turn-not-kept" && (
                <button type="button" className="link" data-hint={hints.changesScope.uncommitted} onClick={() => changesScope.set("uncommitted")}>
                  {words.showUncommitted}
                </button>
              )}
            </p>
          )}
          {everyFile && loadedProjectFiles && "error" in loadedProjectFiles && <p className="review-empty">{loadedProjectFiles.error}</p>}
          {projectFiles?.filesListedAtMost !== undefined && (
            <p className="review-empty">{words.listedAtMost(formatNumber(projectFiles.filesListedAtMost))}</p>
          )}
          {sections && (
            <>
              <FileSection title={words.sections.project} files={sections.project} asTree={view !== "list"} rows={rows} folding={foldingOf("project")} />
              <FileSection title={words.sections.editedByAgent} hint={hints.changesEditedByAgent} files={sections.editedByAgent} asTree={view !== "list"} rows={rows} folding={foldingOf("edited-by-agent")} />
              <FileSection title={words.sections.changedOtherwise} hint={hints.changesChangedOtherwise} files={sections.changedOtherwise} asTree={view !== "list"} rows={rows} folding={foldingOf("changed-otherwise")} />
              <FileSection
                title={words.sections.othersMayHaveWritten}
                hint={hints.changesOthersMayHaveWritten}
                files={sections.othersMayHaveWritten}
                asTree={view !== "list"}
                rows={rows}
                folding={foldingOf("others-may-have-written")}
              />
              <FileSection title={words.sections.committed} files={sections.committed} asTree={view !== "list"} rows={rows} folding={foldingOf("committed")} />
              <FileSection title={words.sections.outside} files={sections.outside} asTree={view !== "list"} rows={rows} folding={foldingOf("outside")} />
            </>
          )}
        </>
      )}
      {jumpPopover && (
        <SymbolJumpPopover
          conversationId={conversationId}
          state={jumpPopover}
          onPick={(target: CodeSymbolTarget) => openCodePlace({ kind: "code", path: target.path, line: target.line, endLine: target.endLine, symbol: jumpPopover.symbol })}
          onClose={() => setJumpPopover(null)}
        />
      )}
      {hoverTip && !jumpPopover && <SymbolHoverTip tip={hoverTip} />}
    </div>
  );
}
