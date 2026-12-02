import { useEffect, useMemo, type Dispatch } from "react";
import { harnessLabels, type Conversation, type Person } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import { JumpToLatest, MessageWriters, TimelineOfEvents, useScrollAnchor } from "./Chat.tsx";
import { useEarlierHistory } from "./earlier-history.ts";
import { t } from "./i18n/index.ts";
import { LayoutToggles } from "./LayoutToggles.tsx";
import type { AppAction, OpenConversation } from "./state.ts";

const words = t.shares;

/** A conversation someone shared with you, read from its start and as it goes on, with nothing to write in it with. */
export function SharedConversationView({
  room,
  conversationId,
  conversation,
  opened,
  people,
  ownerId,
  you,
  dispatch,
}: {
  room: Room;
  /** The shared conversation, by what this page knows it as. */
  conversationId: string;
  conversation: Conversation | undefined;
  opened: OpenConversation | undefined;
  /** Who wrote its prompts, by the names the reader knows them by. */
  people: Person[];
  ownerId: string | null;
  you: string | null;
  dispatch: Dispatch<AppAction>;
}) {
  const { ref, onScroll, awayFromLatest, jumpToLatest } = useScrollAnchor();
  const messageWriters = useMemo(() => ({ people, ownerId, ownerPicture: null, you }), [people, ownerId, you]);
  useEffect(() => {
    dispatch({ type: "keep-thread-conversations", conversationIds: [conversationId] });
    return () => dispatch({ type: "keep-thread-conversations", conversationIds: [] });
  }, [conversationId]);
  return (
    <section className="shared-conversation" aria-label={conversation?.title || room.name} data-shared-conversation={room.id}>
      <header className="chat-header" data-pane-bar>
        <div className="title-row">
          <div className="title-line">
            <LayoutToggles />
            <h2 className="conversation-name">{conversation?.title || room.name}</h2>
            <span className="badge shared-read-only" data-hint={words.readOnlyHint}>
              {words.readOnly}
            </span>
          </div>
        </div>
      </header>
      <div className="timeline" ref={ref} onScroll={onScroll}>
        <MessageWriters.Provider value={messageWriters}>
          {conversation && opened?.loaded ? <SharedSoFar conversation={conversation} opened={opened} /> : <div className="notice-line">{words.loading}</div>}
        </MessageWriters.Provider>
      </div>
      {awayFromLatest && <JumpToLatest onJump={jumpToLatest} />}
    </section>
  );
}

function SharedSoFar({ conversation, opened }: { conversation: Conversation; opened: OpenConversation }) {
  const earlier = useEarlierHistory(opened);
  if (opened.events.length === 0) return <div className="notice-line">{words.nothingYet}</div>;
  return (
    <>
      {earlier.available && (
        <button type="button" className="link shared-earlier" disabled={earlier.loading} onClick={() => earlier.load()}>
          {t.chat.timeline.showEarlier}
        </button>
      )}
      <TimelineOfEvents conversation={conversation} events={opened.events} agentName={harnessLabels[conversation.harness]} onlyReads />
    </>
  );
}
