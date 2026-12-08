import { symbolRuns } from "./code-navigation.ts";
import type { CodeSpan } from "./highlight.ts";
import { markChanged, type TextRange } from "./word-diff.ts";

const tokenClass = (type: string | null, changed: boolean, navigable: boolean) =>
  [type && `token ${type}`, changed && "word-changed", navigable && "code-sym"].filter(Boolean).join(" ");

export function CodeText({
  text,
  spans,
  changes,
  navigable = false,
}: {
  text: string;
  spans: CodeSpan[] | undefined;
  changes?: TextRange[] | null;
  navigable?: boolean;
}) {
  if (!navigable) {
    if (!spans && !changes?.length) return <code className="code-text">{text || " "}</code>;
    const pieces = spans ?? [{ text, type: null }];
    if (pieces.length === 0) return <code className="code-text"> </code>;
    return (
      <code className="code-text">
        {markChanged(pieces, changes ?? []).map(({ text: piece, type, changed }, index) =>
          type || changed ? (
            <span key={index} className={tokenClass(type, changed, false)}>
              {piece}
            </span>
          ) : (
            piece
          ),
        )}
      </code>
    );
  }

  const runs = symbolRuns(text, spans);
  if (runs.length === 0) return <code className="code-text"> </code>;
  const marked = changes?.length ? markChanged(runs, changes) : runs.map((run) => ({ ...run, changed: false }));
  return (
    <code className="code-text">
      {marked.map(({ text: piece, type, column, navigable: isSymbol, changed }, index) =>
        isSymbol ? (
          <span key={index} className={tokenClass(type, changed, true)} data-col={column}>
            {piece}
          </span>
        ) : type || changed ? (
          <span key={index} className={tokenClass(type, changed, false)}>
            {piece}
          </span>
        ) : (
          piece
        ),
      )}
    </code>
  );
}
