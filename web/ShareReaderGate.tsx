import { useEffect, useState, useSyncExternalStore, type Dispatch, type FormEvent } from "react";
import { spacedNumber } from "../shared/join-requests.ts";
import { t } from "./i18n/index.ts";
import { readsAShare, shareReader, type ReaderPhase } from "./share-reader.ts";
import type { AppAction } from "./state.ts";

const words = t.shares.reader;

export const useReaderPhase = () => useSyncExternalStore(shareReader.subscribe, shareReader.current);

/** A browser reads one share, the one room its reader is in, so its page opens that room rather than ask which. */
export function useOpensTheShareRead(rooms: { id: string }[], selectedRoomId: string | null, dispatch: Dispatch<AppAction>) {
  const shareRead = readsAShare ? rooms[0]?.id : undefined;
  useEffect(() => {
    if (shareRead && shareRead !== selectedRoomId) dispatch({ type: "select-room", roomId: shareRead });
  }, [shareRead, selectedRoomId]);
}

/** What a browser reading a share shows until it reads: asking its reader's name, the number to tell the owner, or why it can't read. */
export function ShareReaderGate({ phase }: { phase: ReaderPhase }) {
  const [name, setName] = useState("");
  const ask = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) shareReader.askToRead(name.trim());
  };
  return (
    <div className="gate share-reader-gate">
      <h1>{words.title}</h1>
      {phase.at === "connecting" && <p className="hint">{words.connecting}</p>}
      {(phase.at === "naming" || phase.at === "asking") && (
        <>
          <p>{words.intro}</p>
          <form onSubmit={ask}>
            <label>
              {words.name}
              <input value={name} onChange={(event) => setName(event.target.value)} autoFocus maxLength={60} />
            </label>
            <button type="submit" className="primary" disabled={phase.at === "asking" || !name.trim()}>
              {phase.at === "asking" ? words.asking : words.askToRead}
            </button>
          </form>
        </>
      )}
      {phase.at === "waiting" && (
        <div className="join-asked" role="status" aria-label={words.waiting}>
          <p>{words.tellNumber}</p>
          <p className="join-number">{spacedNumber(phase.number)}</p>
          <p className="hint">{words.keepsKey}</p>
        </div>
      )}
      {phase.at === "ended" && <p role="alert">{words.ended}</p>}
      {phase.at === "unreachable" && <p role="status">{words.unreachable}</p>}
      {phase.at === "no-path" && <p role="status">{words.noPath}</p>}
      {phase.at === "no-link" && <p role="alert">{words.noLink}</p>}
      {phase.at === "refused" && (
        <>
          <p role="alert">{words.refusals[phase.why]}</p>
          <button type="button" onClick={() => location.reload()}>
            {words.tryAgain}
          </button>
        </>
      )}
    </div>
  );
}
