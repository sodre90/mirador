import { useEffect, useRef, useState } from "react";
import { connection } from "./connection.ts";
import { hostErrorText } from "./host-error.ts";
import { t } from "./i18n/index.ts";
import { TerminalView, type TerminalEvents } from "./Terminals.tsx";

const INITIAL_COLUMNS = 80;
const INITIAL_ROWS = 14;

/**
 * Runs `claude setup-token` for `profileId` inside a dialog without starting a conversation: catches the token on the
 * host, keeps it masked in the terminal, and calls `onComplete` when sign-in succeeds (either as the terminal exits or
 * when the user clicks the done button) or `onUnfinished` when the terminal exits without signing in.
 */
export function SandboxSignInPanel({
  profileId,
  workspaceId,
  primaryDoneLabel,
  onComplete,
  onUnfinished,
  onCancel,
}: {
  profileId: string;
  workspaceId: string;
  primaryDoneLabel: string;
  onComplete: () => void;
  onUnfinished: () => void;
  onCancel: () => void;
}) {
  const words = t.shell.workspaceSandbox;
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ terminalId: string } | undefined>(undefined);
  const signedInRef = useRef(false);
  const exitedRef = useRef(false);
  const finishedRef = useRef(false);
  const terminalIdRef = useRef<string | null>(null);
  const callbacks = useRef({ onComplete, onUnfinished, onCancel });
  callbacks.current = { onComplete, onUnfinished, onCancel };

  const closeTerminal = () => {
    const id = terminalIdRef.current;
    if (id && !exitedRef.current) {
      exitedRef.current = true;
      connection.send({ type: "terminal.close", terminalId: id });
    }
  };

  const finishAs = (outcome: "complete" | "unfinished" | "cancel") => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    closeTerminal();
    if (outcome === "complete") callbacks.current.onComplete();
    else if (outcome === "unfinished") callbacks.current.onUnfinished();
    else callbacks.current.onCancel();
  };

  const events = useRef<TerminalEvents>({
    command: (command) => {
      if (command.type === "close") finishAs(signedInRef.current ? "complete" : "cancel");
    },
    focused: () => {},
  });

  useEffect(() => {
    let cancelled = false;
    connection
      .sendAndAwait(
        (requestId) => ({
          type: "terminal.open-profile-sandbox-sign-in",
          requestId,
          profileId,
          workspaceId,
          columns: INITIAL_COLUMNS,
          rows: INITIAL_ROWS,
        }),
        (message, requestId) => {
          if (message.type === "sandbox-sign-in.started" && message.requestId === requestId) return { ok: true as const, terminalId: message.terminalId };
          if (message.type === "sandbox-sign-in.failed" && message.requestId === requestId) return { ok: false as const, error: hostErrorText(message) };
          return undefined;
        },
      )
      .then(
        (result) => {
          if (cancelled) {
            if (result.ok) connection.send({ type: "terminal.close", terminalId: result.terminalId });
            return;
          }
          if (!result.ok) return setError(result.error);
          terminalIdRef.current = result.terminalId;
          setTerminalId(result.terminalId);
          setFocus({ terminalId: result.terminalId });
        },
        (caught) => {
          if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
        },
      );
    return () => {
      cancelled = true;
      closeTerminal();
    };
  }, [profileId, workspaceId]);

  useEffect(() => {
    if (!terminalId) return;
    return connection.onMessage((message) => {
      if (message.type === "sandbox-sign-in.ended" && message.terminalId === terminalId) {
        if (message.signedIn) {
          signedInRef.current = true;
          setSignedIn(true);
        }
        return;
      }
      if (message.type === "terminal.exited" && message.terminalId === terminalId) {
        exitedRef.current = true;
        finishAs(signedInRef.current ? "complete" : "unfinished");
      }
    });
  }, [terminalId]);

  if (error) {
    return (
      <div className="sandbox-sign-in-panel">
        <p className="error" role="alert">
          {error}
        </p>
        <div className="sandbox-sign-in-actions">
          <button type="button" onClick={() => finishAs("cancel")}>
            {t.settings.close}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sandbox-sign-in-panel">
      {terminalId ? (
        <div className="sandbox-sign-in-terminal" role="region" aria-label={words.signInTerminalLabel}>
          <TerminalView terminalId={terminalId} focus={focus} events={events} />
        </div>
      ) : (
        <p className="hint">{words.startingSignIn}</p>
      )}
      <div className="sandbox-sign-in-actions">
        {signedIn && (
          <span className="sandbox-sign-in-status" role="status">
            {t.chat.notice.sandboxSignedIn}
          </span>
        )}
        <div className="sandbox-sign-in-buttons">
          {signedIn ? (
            <button type="button" className="primary" onClick={() => finishAs("complete")}>
              {primaryDoneLabel}
            </button>
          ) : (
            <button type="button" onClick={() => finishAs("cancel")}>
              {t.shell.worktrees.cancel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
