import { useEffect, useState, type Dispatch, type FormEvent } from "react";
import type { Conversation, Person, ShowItem } from "../shared/model.ts";
import { personGoesBy } from "../shared/people.ts";
import { relativeTimeOf } from "../shared/relative-time.ts";
import type { RoomInviteConnect } from "../shared/machines.ts";
import type { Room, RoomInvite } from "../shared/rooms.ts";
import { AS_IT_LASTS, DEFAULT_SHARE_VISIBILITY, SHARE_VISIBILITIES, shareLastingPicks, type ShareLasting, type ShareLastingPick, type ShareVisibility } from "../shared/shares.ts";
import { connection } from "./connection.ts";
import { CopyButton } from "./CopyButton.tsx";
import { locale, t } from "./i18n/index.ts";
import { useUnexpired } from "./invite-expiry.ts";
import { Modal } from "./Palette.tsx";
import { shownTitle } from "./shown-title.ts";
import type { AppAction } from "./state.ts";

const words = t.shares;
const roomWords = t.rooms;

const readableUntil = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

const lastsNow = (expiresAt: number | null) => (expiresAt === null ? words.lastings["until-stopped"] : words.lastsUntil(readableUntil.format(expiresAt)));

/** An invite into a share as the owner sees it waiting: its seats (and how many came, for several) and when it expires. */
function waitingShareInviteText({ seats, taken, expiresAt }: RoomInvite) {
  return [seats === 1 ? roomWords.seatChoices(1) : roomWords.seatsTaken(taken, seats), roomWords.expiresIn(relativeTimeOf(expiresAt, locale))].join(" · ");
}

/** Where people without Mirador read the share, in a browser: at this Mirador's public address, or nowhere until it has one. */
function BrowserLink({ roomId, onChooseAddress }: { roomId: string; onChooseAddress: () => void }) {
  const [answer, setAnswer] = useState<{ link: string | null; connect: RoomInviteConnect | null } | undefined>(undefined);
  useEffect(() => {
    connection
      .sendAndAwait(
        (requestId) => ({ type: "share.browser-link", requestId, roomId }),
        (message, requestId) => (message.type === "share.browser-link" && message.requestId === requestId ? message : undefined),
      )
      .then(({ link, connect }) => setAnswer({ link, connect }), () => setAnswer(undefined));
  }, [roomId]);
  if (answer === undefined) return null;
  const { link, connect } = answer;
  return (
    <section className="share-browser-link" aria-label={words.browserLink}>
      <h3>{words.browserLink}</h3>
      {link ? (
        <>
          <p className="hint">{words.browserLinkHint}</p>
          {connect === "peer-to-peer" && <p className="hint">{words.browserLinkPeerToPeer}</p>}
          <code className="invite-link">{link}</code>
          <div className="form-actions">
            <CopyButton text={link} label={words.copyBrowserLink} />
          </div>
        </>
      ) : (
        <div className="warning" role="alert">
          <strong>{t.devices.invite.unreachableTitle}</strong>
          <p>{words.browsersNeedAddress}</p>
          <button type="button" className="link" onClick={onChooseAddress}>
            {t.devices.invite.anotherWay}
          </button>
        </div>
      )}
    </section>
  );
}

/** What the owner shares: a whole conversation, or one page an agent showed in it. */
export type Shared = { conversation: Conversation; page?: undefined } | { page: ShowItem; conversation?: undefined };

/** Asks the host to share it, or to change how, and hears which room shares it; none when it refused. */
function shareIt(shared: Shared, visibility: ShareVisibility, lasting: ShareLasting | null) {
  return connection.sendAndAwait(
    (requestId) =>
      shared.page
        ? { type: "canvas.share-page", requestId, itemId: shared.page.id, lasting }
        : { type: "conversation.share", requestId, conversationId: shared.conversation.id, name: shownTitle(shared.conversation), visibility, lasting },
    (message, requestId) => (message.type === "conversation.shared" && message.requestId === requestId ? message : message.type === "error" ? null : undefined),
  );
}

/**
 * Shares the conversation, or one of its pages, with the people the owner invites, who only read it, or changes how
 * much they see and for how long; once it is shared, who reads it, and stopping it.
 */
export function ShareDialog({
  shared: what,
  share,
  people,
  invites,
  shareLasting,
  dispatch,
  onClose,
}: {
  shared: Shared;
  /** The room that shares it, while it is shared. */
  share: Room | undefined;
  people: Person[];
  invites: RoomInvite[];
  shareLasting: ShareLasting;
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const sharesNow = share?.shares ?? share?.sharesPage;
  const [visibility, setVisibility] = useState<ShareVisibility>(share?.shares?.visibility ?? DEFAULT_SHARE_VISIBILITY);
  const [lasting, setLasting] = useState<ShareLastingPick>(sharesNow ? AS_IT_LASTS : shareLasting);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const waitingInvites = useUnexpired(invites);
  const lastingPicks = shareLastingPicks(sharesNow);
  const picked = lastingPicks.includes(lasting) ? lasting : shareLasting;
  const visibilityChanged = what.conversation !== undefined && visibility !== share?.shares?.visibility;
  const changed = share === undefined || visibilityChanged || picked !== AS_IT_LASTS;
  const title = what.page ? words.pageTitle : words.title;
  const invite = (roomId: string) => dispatch({ type: "open-overlay", overlay: { kind: "room-invite", roomId } });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending || !changed) return;
    setSending(true);
    try {
      const shared = await shareIt(what, visibility, picked === AS_IT_LASTS ? null : picked);
      if (shared) setLasting(AS_IT_LASTS);
      if (shared && !share) invite(shared.roomId);
    } catch {
      // Disconnected; the page says so, and the host shared nothing
    } finally {
      setSending(false);
    }
  };
  return (
    <Modal label={title} className="room-dialog room-invite-dialog share-dialog" onClose={onClose} closesOnEscape>
      <header>
        <h2>{title}</h2>
        <button type="button" className="icon" title={t.shell.close} aria-label={t.shell.close} onClick={onClose}>
          ×
        </button>
      </header>
      <p className="hint">{what.page ? words.pageIntro : words.intro}</p>
      <form onSubmit={(event) => void submit(event)}>
        {what.conversation && (
          <fieldset className="room-field">
            <legend>{words.theySee}</legend>
            <div className="room-invite-roles share-visibilities">
              {SHARE_VISIBILITIES.map((each) => (
                <label key={each} data-chosen={visibility === each}>
                  <input type="radio" name="share-visibility" checked={visibility === each} onChange={() => setVisibility(each)} />
                  {words.visibilities[each]}
                </label>
              ))}
            </div>
            <p className="hint share-visibility-hint">{words.visibilityHints[visibility]}</p>
          </fieldset>
        )}
        <div className="room-invite-rows">
          <label className="room-invite-row">
            <span>{words.lasts}</span>
            <select
              className="share-lasting"
              value={picked}
              onChange={({ target }) => setLasting(target.value as ShareLastingPick)}
            >
              {lastingPicks.map((each) => (
                <option key={each} value={each}>
                  {each === AS_IT_LASTS ? lastsNow(sharesNow?.expiresAt ?? null) : words.lastings[each]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-actions">
          <button type="submit" className="primary" disabled={sending || !changed}>
            {share ? words.save : words.startSharing}
          </button>
        </div>
      </form>
      {share && <BrowserLink roomId={share.id} onChooseAddress={() => dispatch({ type: "open-overlay", overlay: { kind: "settings", page: "devices" } })} />}
      {share && waitingInvites.length > 0 && (
        <section className="share-readers share-invites" aria-label={roomWords.waitingInvites}>
          <h3>{roomWords.waitingInvites}</h3>
          <ul>
            {waitingInvites.map((waiting) => (
              <li key={waiting.id}>
                <span>{waitingShareInviteText(waiting)}</span>
                <button
                  type="button"
                  className="link"
                  aria-label={roomWords.withdrawInviteOf(roomWords.seatChoices(waiting.seats), roomWords.expiresIn(relativeTimeOf(waiting.expiresAt, locale)))}
                  onClick={() => connection.send({ type: "room.withdraw-invite", inviteId: waiting.id })}
                >
                  {roomWords.withdrawInvite}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {share && (
        <section className="share-readers" aria-label={words.readers}>
          <h3>{words.readers}</h3>
          {share.people.length === 0 ? (
            <p className="hint">{words.noReaders}</p>
          ) : (
            <ul>
              {share.people.map(({ personId }) => {
                const name = personGoesBy(
                  people.find(({ id }) => id === personId),
                  t.rooms.nameless,
                );
                return (
                  <li key={personId}>
                    <span>{name}</span>
                    <button type="button" className="icon" aria-label={words.stopReading(name)} data-hint={words.stopReading(name)} onClick={() => connection.send({ type: "room.remove-person", roomId: share.id, personId })}>
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="form-actions">
            {stopping ? (
              <>
                <span className="hint">{words.stopAsk}</span>
                <button type="button" onClick={() => setStopping(false)}>
                  {t.rooms.cancel}
                </button>
                <button
                  type="button"
                  className="danger share-stop-confirm"
                  onClick={() => {
                    connection.send({ type: "room.delete", roomId: share.id });
                    onClose();
                  }}
                >
                  {words.stop}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="danger share-stop" onClick={() => setStopping(true)}>
                  {words.stop}
                </button>
                <button type="button" className="share-invite" onClick={() => invite(share.id)}>
                  {words.invite}
                </button>
                {share.shares && (
                  <button type="button" className="share-to-room" data-hint={words.toRoomHint} onClick={() => dispatch({ type: "open-overlay", overlay: { kind: "share-to-room", roomId: share.id } })}>
                    {words.toRoom}
                  </button>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </Modal>
  );
}
