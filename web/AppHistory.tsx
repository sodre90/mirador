import { appHistoryEntries, redoableEntry, undoableEntry, type AppAuthor, type AppChange, type AppHistoryEntry } from "../shared/apps.ts";
import { t } from "./i18n/index.ts";

const authorWords = (author: AppAuthor) => t.shell.appView.history[author.kind];

function EntryChanges({ entry }: { entry: AppHistoryEntry }) {
  const words = t.shell.appView.history;
  const [first] = entry.changes;
  if (first!.author.kind === "outside") return null;
  if (entry.changes.length === 1) return <span className="app-history-summary">{first!.summary}</span>;
  return (
    <details className="app-history-turn">
      <summary>{words.changes(entry.changes.length)}</summary>
      <ol>
        {entry.changes.map((change: AppChange) => (
          <li key={change.seq}>{change.summary}</li>
        ))}
      </ol>
    </details>
  );
}

/**
 * Who changed an app's document, the latest first, an agent's turn as one line that opens into its changes. Undo takes
 * back the latest line still in the document, and redo brings back the one taken back last.
 */
export function AppHistory({ changes, canAct, onUndo, onRedo }: { changes: AppChange[]; canAct: boolean; onUndo: () => void; onRedo: () => void }) {
  const words = t.shell.appView.history;
  const entries = appHistoryEntries(changes);
  if (entries.length === 0) return null;
  const undoable = undoableEntry(entries);
  const redoable = redoableEntry(entries);
  return (
    <details className="app-history">
      <summary>{words.title}</summary>
      <ol aria-label={words.title}>
        {[...entries].reverse().map((entry) => (
          <li key={entry.changes[0]!.seq} className={entry.undone ? "undone" : undefined}>
            <span className="app-history-author">{authorWords(entry.changes[0]!.author)}</span>
            <EntryChanges entry={entry} />
            {entry.undone && <span className="app-history-undone">{words.undone}</span>}
            {canAct && entry === undoable && (
              <button type="button" className="link" onClick={onUndo}>
                {words.undo}
              </button>
            )}
            {canAct && entry === redoable && (
              <button type="button" className="link" onClick={onRedo}>
                {words.redo}
              </button>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
