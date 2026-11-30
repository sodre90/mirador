import { useEffect, useRef, useState } from "react";
import { connection } from "./connection.ts";
import type { OpenConversation } from "./state.ts";

export interface EarlierHistory {
  /** The host holds events before those the page holds. */
  available: boolean;
  loading: boolean;
  /** Asks for the next earlier part, or for as much as reaches back to the event `reaching`; false when it cannot ask now. */
  load: (reaching?: number) => boolean;
}

/** A page gets the newest part of a conversation's history first, and asks the host for earlier parts, one at a time. */
export function useEarlierHistory({ conversationId, events, hasEarlier }: OpenConversation): EarlierHistory {
  const [asked, setAsked] = useState<{ requestId: string; conversationId: string; beforeSeq: number } | null>(null);
  const firstSeq = events[0]?.seq;
  const waitingFor = useRef(asked);
  const isWaitingHere = (current: typeof asked) => current !== null && current.conversationId === conversationId && current.beforeSeq === firstSeq;
  const loading = isWaitingHere(asked);
  if (waitingFor.current !== null && !isWaitingHere(waitingFor.current)) waitingFor.current = asked;
  // The listener reads the request it waits on from a ref updated synchronously in `load()`, so
  // concurrent triggers in the same tick don't send a duplicate request and a fast reply before
  // render still clears it.
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type === "conversation.earlier" && message.requestId === waitingFor.current?.requestId) {
          waitingFor.current = null;
          setAsked(null);
        }
      }),
    [],
  );
  // A request the socket dropped under is never answered, and the reconnect brings the same newest part again.
  useEffect(
    () =>
      connection.onStatus((status) => {
        if (status !== "open") {
          waitingFor.current = null;
          setAsked(null);
        }
      }),
    [],
  );

  const load = (reaching?: number) => {
    if (!hasEarlier || firstSeq === undefined || loading || isWaitingHere(waitingFor.current)) return false;
    const requestId = crypto.randomUUID();
    const request = { requestId, conversationId, beforeSeq: firstSeq };
    waitingFor.current = request;
    if (!connection.send({ type: "conversation.load-earlier", requestId, conversationId, beforeSeq: firstSeq, ...(reaching !== undefined && { reaching }) })) {
      waitingFor.current = null;
      return false;
    }
    setAsked(request);
    return true;
  };
  return { available: hasEarlier, loading, load };
}
