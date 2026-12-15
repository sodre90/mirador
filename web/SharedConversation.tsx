import { useContext, useEffect, useMemo, useRef, type Dispatch } from "react";
import { harnessLabels, type Conversation, type Person, type ShowItem } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import { nameSaysSomething } from "../shared/shares.ts";
import { CanvasFrame } from "./Canvas.tsx";
import { JumpToLatest, MessageWriters, TimelineOfEvents, useScrollAnchor } from "./Chat.tsx";
import { connection, type ConnectionStatus } from "./connection.ts";
import { useEarlierHistory, type EarlierAsked } from "./earlier-history.ts";
import { FindBar, MatchesFind, useRenderedFind } from "./FindBar.tsx";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { LayoutToggles, LayoutToggleState, SidebarToggle } from "./LayoutToggles.tsx";
import { LineIcon } from "./LineIcon.tsx";
import { useFindOnPageRequests, usePageFind } from "./PageFind.tsx";
import { shortcutKeys } from "./shortcuts.ts";
import type { AppAction, OpenConversation, StartedFromOpen } from "./state.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.shares;

interface Readers {
  /** Who wrote its prompts, by the names the reader knows them by. */
  people: Person[];
  ownerId: string | null;
  you: string | null;
}

/** A conversation someone shared with you, read from its start and as it goes on, with nothing to write in it with. */
export function SharedConversationView({
  room,
  conversationId,
  conversation,
  opened,
  dispatch,
  ...readers
}: Readers & {
  room: Room;
  /** The shared conversation, by what this page knows it as. */
  conversationId: string;
  conversation: Conversation | undefined;
  opened: OpenConversation | undefined;
  dispatch: Dispatch<AppAction>;
}) {
  useEffect(() => {
    dispatch({ type: "keep-thread-conversations", conversationIds: [conversationId] });
    return () => dispatch({ type: "keep-thread-conversations", conversationIds: [] });
  }, [conversationId]);
  return (
    <ReadOnlyConversation
      title={conversation && nameSaysSomething(conversation.title) ? conversation.title : room.name}
      conversation={conversation}
      opened={opened}
      readOnlyHint={words.readOnlyHint}
      data={{ "data-shared-conversation": room.id }}
      {...readers}
    />
  );
}

/**
 * The conversation the room began as, opened from the room by a person who read the share it was: as they read it when
 * it became the room, with earlier parts as they ask, and nothing after.
 */
export function StartedFromView({
  room,
  startedFrom,
  status,
  onBack,
  ...readers
}: Readers & { room: Room; startedFrom: StartedFromOpen | null; status: ConnectionStatus; onBack: () => void }) {
  useEffect(() => {
    if (status === "open") connection.send({ type: "room.started-from.load", requestId: randomId(), roomId: room.id });
  }, [room.id, status]);
  const shown = startedFrom?.roomId === room.id ? startedFrom : null;
  const askEarlier = ({ requestId, beforeSeq }: EarlierAsked) => connection.send({ type: "room.started-from.load", requestId, roomId: room.id, beforeSeq });
  return (
    <ReadOnlyConversation
      title={room.startedFrom?.title || words.untitled}
      conversation={shown?.conversation}
      opened={shown?.opened}
      readOnlyHint={words.asTheRoomBegan}
      askEarlier={askEarlier}
      onBack={onBack}
      data={{ "data-started-from": room.id }}
      {...readers}
    />
  );
}

/**
 * The conversation the room began as, above the room's own messages, for everyone in a room the owner chose to show it
 * in: read only, as its readers read it when the share became the room, with earlier parts as they ask. From another
 * machine, its title opens it whole, with its pages.
 */
export function StartedFromInRoom({
  room,
  startedFrom,
  status,
  onOpen,
}: {
  room: Room;
  startedFrom: StartedFromOpen | null;
  status: ConnectionStatus;
  onOpen?: () => void;
}) {
  useEffect(() => {
    if (status === "open") connection.send({ type: "room.started-from.load", requestId: randomId(), roomId: room.id });
  }, [room.id, status]);
  const shown = startedFrom?.roomId === room.id ? startedFrom : null;
  const askEarlier = ({ requestId, beforeSeq }: EarlierAsked) => connection.send({ type: "room.started-from.load", requestId, roomId: room.id, beforeSeq });
  const title = room.startedFrom?.title || words.untitled;
  return (
    <section className="room-started-from-in-room" aria-label={words.startedFromNamed(title)} data-started-from-in-room={room.id}>
      <p className="room-started-from-title" data-hint={words.startedFromInRoomHint}>
        {words.startedFrom}{" "}
        {onOpen ? (
          <button type="button" className="link" onClick={onOpen}>
            {title}
          </button>
        ) : (
          <strong>{title}</strong>
        )}
      </p>
      {shown?.opened.loaded ? <SharedSoFar conversation={shown.conversation} opened={shown.opened} askEarlier={askEarlier} /> : <div className="notice-line">{words.loading}</div>}
      <div className="notice-line room-begins-here" role="separator">
        {words.roomBeginsHere}
      </div>
    </section>
  );
}

/** A page someone shared with you, alone, as it is: asked for again each time the page connects, and gone once it is. */
export function SharedPageView({
  room,
  sharedPage,
  status,
  assetsOrigin,
}: {
  room: Room;
  sharedPage: { roomId: string; item: ShowItem | null } | null;
  status: ConnectionStatus;
  assetsOrigin: string;
}) {
  const sidebar = useContext(LayoutToggleState)?.sidebar ?? null;
  const panel = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (status === "open") connection.send({ type: "room.shared-page.load", requestId: randomId(), roomId: room.id });
  }, [room.id, status]);
  const shown = sharedPage?.roomId === room.id ? sharedPage : null;
  const pageFind = usePageFind(shown?.item ? { kind: "page", id: shown.item.id, frame } : undefined);
  useFindOnPageRequests(panel, pageFind.openFind);
  return (
    <section ref={panel} className="shared-conversation shared-page" aria-label={room.name} data-shared-page={room.id} data-findable={shown?.item ? "" : undefined}>
      <header className="chat-header" data-pane-bar>
        <div className="title-row">
          <div className="title-line">
            {sidebar && <SidebarToggle sidebar={sidebar} />}
            <h2 className="conversation-name">{room.name}</h2>
            <span className="badge shared-read-only" data-hint={words.pageSharedWithYou}>
              {words.untitledPage}
            </span>
            <span className="badge shared-read-only" data-hint={words.pageSharedWithYou}>
              {words.readOnly}
            </span>
            {shown?.item && (
              <span className="header-actions">
                <button
                  type="button"
                  className="icon header-icon find-trigger"
                  aria-label={t.canvas.bar.findOnPage}
                  data-hint={t.canvas.bar.findOnPage}
                  data-shortcut={shortcutKeys().find}
                  onClick={pageFind.openFind}
                >
                  <LineIcon shape="find" />
                </button>
              </span>
            )}
          </div>
        </div>
      </header>
      {pageFind.opened}
      {shown?.item ? (
        <CanvasFrame
          key={shown.item.id}
          frameId={shown.item.id}
          html={shown.item.html ?? ""}
          assetsOrigin={assetsOrigin}
          className="show"
          panelFinds
          followsTextSize
          listsErrors={false}
          frameRef={frame}
          onMessage={pageFind.received}
        />
      ) : (
        <div className="notice-line">{shown ? words.pageGone : words.loading}</div>
      )}
    </section>
  );
}

function ReadOnlyConversation({
  title,
  conversation,
  opened,
  readOnlyHint,
  askEarlier,
  onBack,
  data,
  people,
  ownerId,
  you,
}: Readers & {
  title: string;
  conversation: Conversation | undefined;
  opened: OpenConversation | undefined;
  readOnlyHint: string;
  askEarlier?: (asked: EarlierAsked) => boolean;
  onBack?: () => void;
  data: Record<`data-${string}`, string>;
}) {
  const { ref, onScroll, rememberPlace, awayFromLatest, jumpToLatest } = useScrollAnchor();
  const find = useRenderedFind({ timelineRef: ref, revision: opened?.events, rememberPlace });
  const messageWriters = useMemo(() => ({ people, ownerId, ownerPicture: null, you }), [people, ownerId, you]);
  return (
    <section className="shared-conversation" aria-label={title} {...data}>
      <header className="chat-header" data-pane-bar>
        <div className="title-row">
          <div className="title-line">
            <LayoutToggles />
            {onBack && (
              <button type="button" className="link started-from-back" onClick={onBack}>
                {words.backToRoom}
              </button>
            )}
            <h2 className="conversation-name">{title}</h2>
            <span className="badge shared-read-only" data-hint={readOnlyHint}>
              {words.readOnly}
            </span>
            <span className="header-actions">
              <button
                type="button"
                className="icon header-icon find-trigger"
                aria-label={t.chat.header.find}
                data-hint={hints.find}
                data-shortcut={shortcutKeys().find}
                onClick={find.open}
              >
                <LineIcon shape="find" />
              </button>
            </span>
          </div>
        </div>
      </header>
      {find.query !== null && <FindBar find={find} />}
      <MatchesFind.Provider value={find.matches}>
        <div className="timeline" ref={ref} onScroll={onScroll}>
          <MessageWriters.Provider value={messageWriters}>
            {conversation && opened?.loaded ? <SharedSoFar conversation={conversation} opened={opened} askEarlier={askEarlier} /> : <div className="notice-line">{words.loading}</div>}
          </MessageWriters.Provider>
        </div>
      </MatchesFind.Provider>
      {awayFromLatest && <JumpToLatest onJump={jumpToLatest} />}
    </section>
  );
}

function SharedSoFar({ conversation, opened, askEarlier }: { conversation: Conversation; opened: OpenConversation; askEarlier?: (asked: EarlierAsked) => boolean }) {
  const earlier = useEarlierHistory(opened, askEarlier);
  if (opened.events.length === 0 && !earlier.available) return <div className="notice-line">{words.nothingYet}</div>;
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
