import { useEffect, useState, type Dispatch } from "react";
import { connection } from "./connection.ts";
import { describedText } from "./host-error.ts";
import { askTheRailToOpenInEditor, currentRailEditorOpensIn, shownInAnotherMirador, whenRailEditorChanges } from "./machine-place.ts";
import { namesThisComputer } from "../shared/this-computer.ts";
import type { AppAction } from "./state.ts";

/** What "Open in …" buttons show: the outer rail's configured editor when inside another Mirador, this host's editor when local, or null when elsewhere. */
export function useEffectiveOpensIn(hostOpensIn: string | null) {
  const [railOpensIn, setRailOpensIn] = useState(currentRailEditorOpensIn);
  useEffect(() => whenRailEditorChanges(() => setRailOpensIn(currentRailEditorOpensIn())), []);
  if (shownInAnotherMirador()) return railOpensIn;
  return namesThisComputer(location.hostname) ? hostOpensIn : null;
}

/**
 * Handles `files.open-in-editor` from a host on another computer: asks the viewing computer's rail to open the file in
 * a configured local/SSH editor, otherwise falls back to showing the file at its target line on the canvas.
 */
export function useRemoteOpenInEditor(dispatch: Dispatch<AppAction>) {
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = connection.onMessage((message) => {
      if (message.type !== "files.open-in-editor") return;
      void (async () => {
        if (shownInAnotherMirador()) {
          const answer = await askTheRailToOpenInEditor({ project: message.project, file: message.file, line: message.line });
          if (cancelled) return;
          if (answer.opened) return;
          if (answer.problem) {
            dispatch({ type: "notice", text: describedText(answer.problem, answer.problemAbout) });
            return;
          }
        }
        if (cancelled) return;
        if (message.shownFile) {
          dispatch({ type: "show-remote-file", file: message.shownFile });
        } else if (message.problem) {
          dispatch({ type: "notice", text: describedText(message.problem, message.problemAbout) });
        }
      })();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [dispatch]);
}
