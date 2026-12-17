import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ChangedFile, CodeSymbolTarget, ProjectFileContent } from "../shared/changes.ts";
import { isAbsolutePath } from "../shared/file-paths.ts";
import type { DiffRow, EditDiff } from "../shared/review.ts";
import { CodeText } from "./CodeText.tsx";
import {
  canGoBack,
  canGoForward,
  fileRowsWithDiff,
  isJumpModifier,
  localizeSymbolKind,
  shortCodeLabel,
  type CodePlace,
  type HoverTipSummary,
  type JumpPopoverState,
  type NavHistory,
  type SymbolHoverTarget,
  type SymbolJumpRequest,
} from "./code-navigation.ts";
import { highlightRows } from "./highlight.ts";
import { EditInEditorLink } from "./EditInEditor.tsx";
import { hints } from "./hints.ts";
import { describedText } from "./host-error.ts";
import { t } from "./i18n/index.ts";
import { openInEditor } from "./open-file.ts";
import { openInLabel, useOpensIn } from "./opens-in.ts";
import { rowWordChanges } from "./word-diff.ts";

const words = t.canvas.changes;
const navWords = words.navigate;
const statusLetters: Record<ChangedFile["status"], string> = { added: "A", modified: "M", deleted: "D" };
const marker = (row: DiffRow) => (row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " ");

export type LoadedResult<T> = { value: T } | { error: string };

function symbolAtEvent(event: MouseEvent<HTMLElement>, path: string, rows: DiffRow[]) {
  const target = event.target instanceof Element ? event.target : null;
  const sym = target?.closest<HTMLElement>(".code-sym[data-col]");
  if (!sym) return null;
  const rowEl = sym.closest<HTMLElement>("[data-row]");
  if (!rowEl) return null;
  const row = rows[Number(rowEl.dataset.row)];
  if (!row) return null;
  const line = row.newLine ?? row.oldLine ?? 1;
  return { sym, path, line, column: Number(sym.dataset.col), lineText: row.text };
}

/** Syntax-highlighted lines with line numbers, optional diff marks, target highlight, and Cmd/Ctrl symbol navigation. */
export function FileCodeBlock({
  path,
  rows,
  anchored,
  className,
  onJumpSymbol,
  onHoverSymbol,
}: {
  path: string;
  rows: DiffRow[];
  anchored?: { line: number; endLine: number };
  className?: string;
  onJumpSymbol: (request: SymbolJumpRequest) => void;
  onHoverSymbol: (target: SymbolHoverTarget | null, modifierHeld: boolean) => void;
}) {
  const highlighted = useMemo(() => highlightRows(path, rows), [path, rows]);
  const wordChanges = useMemo(() => rowWordChanges(rows), [rows]);

  return (
    <div
      className={className ? `edit-code-block ${className}` : "edit-code-block"}
      onMouseDown={(event) => {
        if (isJumpModifier(event) && symbolAtEvent(event, path, rows)) event.preventDefault();
      }}
      onClick={(event) => {
        if (!isJumpModifier(event)) return;
        const hit = symbolAtEvent(event, path, rows);
        if (!hit) return;
        event.preventDefault();
        event.stopPropagation();
        onJumpSymbol({
          path: hit.path,
          line: hit.line,
          column: hit.column,
          lineText: hit.lineText,
          anchorRect: hit.sym.getBoundingClientRect(),
        });
      }}
      onMouseMove={(event) => {
        const hit = symbolAtEvent(event, path, rows);
        if (!hit) {
          onHoverSymbol(null, false);
          return;
        }
        onHoverSymbol({ element: hit.sym, path: hit.path, line: hit.line, column: hit.column, lineText: hit.lineText }, isJumpModifier(event));
      }}
      onMouseLeave={() => onHoverSymbol(null, false)}
    >
      {rows.map((row, index) => {
        const isAnchored = anchored !== undefined && row.newLine !== null && row.newLine >= anchored.line && row.newLine <= anchored.endLine;
        return (
          <div key={index} className={`code-row ${row.kind}${isAnchored ? " anchored" : ""}`} data-row={index} data-line={row.newLine ?? undefined}>
            <span className="line-number">{row.newLine ?? row.oldLine}</span>
            <span className="diff-marker">{marker(row)}</span>
            <CodeText text={row.text} spans={highlighted?.[index]} changes={wordChanges[index]} navigable />
          </div>
        );
      })}
    </div>
  );
}

/** Full-file view opened by jumping to a symbol from Changes, with breadcrumb trail, Back/Forward, and diff marks when changed. */
export function ChangesCodeView({
  conversationId,
  place,
  history,
  loadedFile,
  modifiedFile,
  modifiedDiff,
  onJumpSymbol,
  onHoverSymbol,
  onBack,
  onForward,
  onBreadcrumb,
  onViewDiff,
  onClose,
}: {
  conversationId: string;
  place: CodePlace;
  history: NavHistory;
  loadedFile: LoadedResult<ProjectFileContent> | null;
  modifiedFile: ChangedFile | null;
  modifiedDiff: EditDiff | undefined;
  onJumpSymbol: (request: SymbolJumpRequest) => void;
  onHoverSymbol: (target: SymbolHoverTarget | null, modifierHeld: boolean) => void;
  onBack: () => void;
  onForward: () => void;
  onBreadcrumb: (index: number) => void;
  onViewDiff: (path: string) => void;
  onClose: () => void;
}) {
  const opensIn = useOpensIn();
  const bodyRef = useRef<HTMLDivElement>(null);
  const file = loadedFile && "value" in loadedFile && loadedFile.value.path === place.path ? loadedFile.value : null;
  const loadError = loadedFile && "error" in loadedFile ? loadedFile.error : null;

  const rows = useMemo(() => (file && !file.hiddenBecause ? fileRowsWithDiff(file.lines, modifiedDiff) : null), [file, modifiedDiff]);
  const anchored = useMemo(() => ({ line: place.line, endLine: place.endLine ?? place.line }), [place.line, place.endLine]);

  useLayoutEffect(() => {
    if (!rows) return;
    const scroller = bodyRef.current;
    const targetRow = scroller?.querySelector<HTMLElement>(`[data-line="${place.line}"]`);
    if (!scroller || !targetRow) return;
    const rowBox = targetRow.getBoundingClientRect();
    const scrollerBox = scroller.getBoundingClientRect();
    scroller.scrollTop += rowBox.top - scrollerBox.top - (scroller.clientHeight - rowBox.height) / 2;
  }, [rows, place.path, place.line]);

  const trail = history.entries.slice(0, history.index + 1);
  const collapsed = trail.length > 5;
  const visibleCrumbs: ({ index: number; ellipsis?: false } | { ellipsis: true })[] = collapsed
    ? [{ index: 0 }, { ellipsis: true }, { index: trail.length - 3 }, { index: trail.length - 2 }, { index: trail.length - 1 }]
    : trail.map((_, index) => ({ index }));
  const slash = place.path.lastIndexOf("/");

  return (
    <section className="code-view" aria-label={navWords.codeLabel(place.path)}>
      <div className="code-nav-bar">
        <div className="code-nav-buttons">
          <button type="button" className="icon code-nav-step" aria-label={navWords.back} data-hint={hints.changesCodeBack} disabled={!canGoBack(history)} onClick={onBack}>
            ←
          </button>
          <button type="button" className="icon code-nav-step" aria-label={navWords.forward} data-hint={hints.changesCodeForward} disabled={!canGoForward(history)} onClick={onForward}>
            →
          </button>
        </div>
        <nav className="code-breadcrumbs" aria-label={navWords.navigationLabel}>
          {visibleCrumbs.map((crumb, crumbPos) => {
            if (crumb.ellipsis) {
              return (
                <Fragment key="ellipsis">
                  <span className="code-crumb-sep" aria-hidden="true">
                    ›
                  </span>
                  <span className="code-crumb-ellipsis">…</span>
                </Fragment>
              );
            }
            const entry = trail[crumb.index]!;
            const isCurrent = crumb.index === history.index;
            const label = entry.kind === "changes" ? entry.label : shortCodeLabel(entry);
            const title = entry.kind === "changes" ? entry.label : `${entry.path}:${entry.line}`;
            return (
              <Fragment key={crumb.index}>
                {crumbPos > 0 && (
                  <span className="code-crumb-sep" aria-hidden="true">
                    ›
                  </span>
                )}
                <button
                  type="button"
                  className={`code-crumb${isCurrent ? " current" : ""}`}
                  aria-current={isCurrent ? "location" : undefined}
                  title={title}
                  onClick={() => !isCurrent && onBreadcrumb(crumb.index)}
                >
                  {label}
                </button>
              </Fragment>
            );
          })}
        </nav>
        <span className="spacer" />
        <div className="code-nav-actions">
          {modifiedFile ? (
            <>
              <span className={`change-status status-${modifiedFile.status}`} title={words.status[modifiedFile.status]}>
                {statusLetters[modifiedFile.status]}
              </span>
              {modifiedFile.added !== null && (
                <span className="edit-counts">
                  <span className="added-count">+{modifiedFile.added}</span> <span className="removed-count">−{modifiedFile.removed}</span>
                </span>
              )}
              <button type="button" className="link" data-hint={hints.changesCodeViewDiff} onClick={() => onViewDiff(place.path)}>
                {navWords.viewDiff}
              </button>
            </>
          ) : (
            <span className="unmodified-badge">{navWords.unmodified}</span>
          )}
          {modifiedFile?.status !== "deleted" && !isAbsolutePath(place.path) && <EditInEditorLink conversationId={conversationId} file={place.path} />}
          <button type="button" className="link" data-hint={hints.changesOpenInEditor} onClick={() => openInEditor(conversationId, place.path, place.line)}>
            {openInLabel(opensIn)}
          </button>
          <button type="button" className="icon code-nav-close" aria-label={navWords.close} data-hint={hints.changesCodeClose} onClick={onClose}>
            ×
          </button>
        </div>
      </div>
      <div className="code-view-path" title={`${place.path}:${place.line}`}>
        {slash >= 0 && <span className="file-directory">{place.path.slice(0, slash + 1)}</span>}
        <span className="code-view-filename">{place.path.slice(slash + 1)}</span>
        <span className="code-view-line">:{place.endLine && place.endLine > place.line ? `${place.line}-${place.endLine}` : place.line}</span>
      </div>
      <div ref={bodyRef} className="code-view-body">
        {loadError ? (
          <p className="review-empty">{loadError}</p>
        ) : file?.hiddenBecause ? (
          <p className="review-empty">{t.chat.edits.notShown(describedText(file.hiddenBecause, file.hiddenBecauseAbout))}</p>
        ) : rows ? (
          rows.length === 0 ? (
            <p className="review-empty">{navWords.emptyFile}</p>
          ) : (
            <FileCodeBlock path={place.path} rows={rows} anchored={anchored} onJumpSymbol={onJumpSymbol} onHoverSymbol={onHoverSymbol} />
          )
        ) : (
          <p className="review-empty">{navWords.loadingFile(place.path)}</p>
        )}
      </div>
    </section>
  );
}

/** Disambiguation picker for multiple symbol definitions/implementations, or an external/not-found notice beside the clicked token. */
export function SymbolJumpPopover({
  conversationId,
  state,
  onPick,
  onClose,
}: {
  conversationId: string;
  state: JumpPopoverState;
  onPick: (target: CodeSymbolTarget) => void;
  onClose: () => void;
}) {
  const opensIn = useOpensIn();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
    if (state.kind === "choices") popoverRef.current?.focus({ preventScroll: true });
  }, [state]);

  useEffect(() => {
    if (state.kind !== "choices") return;
    popoverRef.current?.querySelector<HTMLElement>(".symbol-popover-list button.active")?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, state]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (state.kind !== "choices") return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((index) => (index + 1) % state.targets.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((index) => (index - 1 + state.targets.length) % state.targets.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const target = state.targets[activeIndex];
      if (target) onPick(target);
    }
  };

  return (
    <div
      ref={popoverRef}
      className={`symbol-popover${state.kind === "empty" ? " empty" : ""}`}
      role="dialog"
      aria-label={state.kind === "choices" ? navWords.definitionsLabel(state.symbol) : navWords.symbolLabel(state.symbol)}
      tabIndex={-1}
      style={{ left: `${state.x}px`, top: `${state.y}px` }}
      onKeyDown={onKeyDown}
    >
      {state.kind === "choices" ? (
        <>
          <div className="symbol-popover-header">
            <span>
              {navWords.definitionsOf} <code>{state.symbol}</code>
            </span>
            <span className="symbol-popover-count">{state.targets.length}</span>
          </div>
          <ol className="symbol-popover-list" role="listbox">
            {state.targets.map((target, index) => {
              const slash = target.path.lastIndexOf("/");
              return (
                <li key={`${target.path}:${target.line}`} role="option" aria-selected={index === activeIndex}>
                  <button
                    type="button"
                    className={index === activeIndex ? "active" : ""}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => onPick(target)}
                  >
                    <span className="symbol-target-head">
                      <span className="symbol-target-path">
                        {slash >= 0 && <span className="file-directory">{target.path.slice(0, slash + 1)}</span>}
                        <span className="symbol-target-file">{target.path.slice(slash + 1)}</span>
                        <span className="symbol-target-line">:{target.line}</span>
                      </span>
                      <span className="symbol-target-kind">{localizeSymbolKind(target.kind)}</span>
                    </span>
                    <code className="symbol-target-preview">{target.preview}</code>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <div className="symbol-popover-empty">
          <div className="symbol-popover-message">
            {state.external ? (
              <>
                <strong>{navWords.externalSymbol}</strong> (<code>{state.external}</code>) — {navWords.notInWorkspace}.
              </>
            ) : state.alreadyAtDeclaration ? (
              <>
                {navWords.alreadyAtDeclaration} <code>{state.symbol}</code>.
              </>
            ) : (
              <>
                {navWords.noDefinitionFound} <code>{state.symbol}</code>.
              </>
            )}
          </div>
          <div className="symbol-popover-empty-actions">
            {!state.alreadyAtDeclaration && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  openInEditor(conversationId, state.sourcePath, state.sourceLine);
                  onClose();
                }}
              >
                {openInLabel(opensIn)}
              </button>
            )}
            <button type="button" className="icon" aria-label={navWords.dismiss} onClick={onClose}>
              ×
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Floating Cmd/Ctrl-hover preview showing whether a symbol can jump to a definition or its implementations. */
export function SymbolHoverTip({ tip }: { tip: { summary: HoverTipSummary; x: number; y: number } }) {
  return (
    <div
      className={`symbol-hover-tip${tip.summary.jumpable ? " jumpable" : " muted"}`}
      role="tooltip"
      style={{ left: `${tip.x}px`, top: `${tip.y}px` }}
    >
      <div className="symbol-hover-head">
        <span className="symbol-hover-badge">{tip.summary.badge}</span>
        <span className="symbol-hover-location">{tip.summary.location}</span>
      </div>
      {tip.summary.preview && <code className="symbol-hover-preview">{tip.summary.preview}</code>}
    </div>
  );
}
