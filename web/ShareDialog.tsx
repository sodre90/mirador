import { useState, type Dispatch, type FormEvent } from "react";
import type { RoomInviteConnect } from "../shared/machines.ts";
import type { Conversation, Person, ShowItem } from "../shared/model.ts";
import { personGoesBy } from "../shared/people.ts";
import { relativeTimeOf } from "../shared/relative-time.ts";
import { defaultLetsIn, ROOM_INVITE_LETS_IN, ROOM_INVITE_LIFETIMES, ROOM_INVITE_SEATS, type Room, type RoomInvite, type RoomJoiner } from "../shared/rooms.ts";
import { AS_IT_LASTS, DEFAULT_SHARE_VISIBILITY, SHARE_VISIBILITIES, shareLastingPicks, type ShareLasting, type ShareLastingPick, type ShareVisibility } from "../shared/shares.ts";
import { BrowserLink } from "./BrowserLink.tsx";
import { connection } from "./connection.ts";
import { CopyButton } from "./CopyButton.tsx";
import { locale, t } from "./i18n/index.ts";
import { useUnexpired } from "./invite-expiry.ts";
import { Modal } from "./Palette.tsx";
import { ChoiceRow, ConnectRow, connectBy, FIRST_CHOICES, putOnClipboard, requestInvite, waysToConnect, withdraw, type InviteChoices } from "./RoomInvite.tsx";
import { WaitingToJoin } from "./RoomSettings.tsx";
import { shownTitle } from "./shown-title.ts";
import type { AppAction, DevicesListed } from "./state.ts";

const words = t.shares;
const roomWords = t.rooms;

const readableUntil = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

const lastsNow = (expiresAt: number | null) => (expiresAt === null ? words.lastings["until-stopped"] : words.lastsUntil(readableUntil.format(expiresAt)));

/** An invite into a share as the owner sees it waiting: its seats (and how many came, for several), how they come in and when it expires. */
function waitingShareInviteText({ seats, letsIn, taken, expiresAt }: RoomInvite) {
  return [seats === 1 ? roomWords.seatChoices(1) : roomWords.seatsTaken(taken, seats), roomWords.letsInChoices[letsIn], roomWords.expiresIn(relativeTimeOf(expiresAt, locale))].join(" · ");
}

/** What the owner shares: a whole conversation, or one page an agent showed in it. */
export type Shared = { conversation: Conversation; page?: undefined } | { page: ShowItem; conversation?: undefined };

/** Asks the host to share it, or to change how, and hears which room shares it; none when it refused. */
function shareIt(shared: Shared, visibility: ShareVisibility, lasting: ShareLasting | null) {
  return connection.sendAndAwait(
    (requestId) =>
      shared.page
        ? { type: "canvas.share-page", requestId, itemId: shared.page.id, untitled: words.untitledPage, lasting }
        : { type: "conversation.share", requestId, conversationId: shared.conversation.id, name: shownTitle(shared.conversation), untitled: words.untitledConversation, visibility, lasting },
    (message, requestId) => (message.type === "conversation.shared" && message.requestId === requestId ? message : message.type === "error" ? null : undefined),
  );
}

/** People invited to a share only read it, whatever role the invite would have given them in a room. */
const SHARE_INVITE_CHOICES: InviteChoices = { ...FIRST_CHOICES, role: "guest" };

/** The invite this dialog made, whose text only this dialog knows, with how it was made. */
interface MadeShareInvite {
  invite: RoomInvite;
  text: string;
  copied: boolean;
  choices: InviteChoices;
  connect: RoomInviteConnect;
}

const sameInvite = (made: MadeShareInvite, choices: InviteChoices, connect: RoomInviteConnect | null) =>
  made.choices.seats === choices.seats &&
  (made.choices.letsIn ?? defaultLetsIn(made.choices.seats)) === (choices.letsIn ?? defaultLetsIn(choices.seats)) &&
  made.choices.lifetime === choices.lifetime &&
  made.connect === connect;

/**
 * Invites people who have Mirador to read the share: "Copy invite" makes one as its folded options say and copies it.
 * While it waits, the same button copies it again; changed options make a new one, and the one before stops working.
 */
function InviteWithMirador({ share, devices, invites }: { share: Room; devices: DevicesListed | null; invites: RoomInvite[] }) {
  const [choices, setChoices] = useState<InviteChoices>(SHARE_INVITE_CHOICES);
  const [made, setMade] = useState<MadeShareInvite | null>(null);
  const [shown, setShown] = useState(false);
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const waiting = useUnexpired(invites);
  const ways = devices && waysToConnect(devices);
  const connect = ways && connectBy(choices.connect, ways);
  const madeWaiting = made !== null && waiting.some(({ id }) => id === made.invite.id) ? made : null;
  const copiesAgain = madeWaiting !== null && sameInvite(madeWaiting, choices, connect);
  const letsIn = choices.letsIn ?? defaultLetsIn(choices.seats);
  const change = (changed: Partial<InviteChoices>) => setChoices({ ...choices, ...changed });
  const copyNewInvite = async () => {
    if (!connect || making) return;
    setMaking(true);
    setProblem(null);
    try {
      const invited = await requestInvite(share.id, choices, connect);
      if (!invited.invite) return setProblem(invited.problem);
      if (madeWaiting) withdraw(madeWaiting.invite);
      const copied = await putOnClipboard(invited.text);
      setMade({ invite: invited.invite, text: invited.text, copied, choices, connect });
      setShown(!copied);
    } catch {
      // Disconnected; the page says so, and the host made no invite
    } finally {
      setMaking(false);
    }
  };
  return (
    <section className="share-way share-with-mirador" aria-label={words.withMirador}>
      <div className="share-way-head">
        <h3>{words.withMirador}</h3>
        {copiesAgain ? (
          <CopyButton className="primary" text={madeWaiting.text} label={roomWords.copyInviteAgain} />
        ) : (
          <button type="button" className="primary" autoFocus={made === null} disabled={!connect || making} onClick={() => void copyNewInvite()}>
            {roomWords.copyInvite}
          </button>
        )}
      </div>
      <details className="share-invite-options">
        <summary>{[roomWords.seatChoices(choices.seats), roomWords.letsInChoices[letsIn], roomWords.inviteLifetimes[choices.lifetime]].join(" · ")}</summary>
        <div className="room-invite-rows">
          <ChoiceRow label={roomWords.howMany} chosen={choices.seats} among={ROOM_INVITE_SEATS} labelOf={roomWords.seatChoices} onChoose={(seats) => change({ seats })} />
          <ChoiceRow label={roomWords.theyComeIn} chosen={letsIn} among={ROOM_INVITE_LETS_IN} labelOf={(each) => roomWords.letsInChoices[each]} onChoose={(picked) => change({ letsIn: picked })} />
          <ChoiceRow label={roomWords.inviteWorksFor} chosen={choices.lifetime} among={ROOM_INVITE_LIFETIMES} labelOf={(each) => roomWords.inviteLifetimes[each]} onChoose={(lifetime) => change({ lifetime })} />
          {ways && connect && <ConnectRow ways={ways} connect={connect} onChoose={(picked) => change({ connect: picked })} />}
        </div>
      </details>
      {ways && !connect && <ConnectRow ways={ways} connect={null} onChoose={() => {}} />}
      {problem && <p className="warning">{problem}</p>}
      {madeWaiting && !copiesAgain && <p className="hint">{roomWords.replacesInvite}</p>}
      {madeWaiting && (
        <div className={`room-invite-sent ${madeWaiting.copied ? "" : "uncopied"}`}>
          <strong role="status">{madeWaiting.copied ? roomWords.inviteCopied : roomWords.sendInvite}</strong>
          <span className="hint">{roomWords.whereToPasteInvite}</span>
        </div>
      )}
      {waiting.length > 0 && (
        <ul className="share-invites" aria-label={roomWords.waitingInvites}>
          {waiting.map((each) => (
            <li key={each.id}>
              <span>{waitingShareInviteText(each)}</span>
              {each.id === madeWaiting?.invite.id && (
                <button type="button" className="link room-invite-show" aria-expanded={shown} onClick={() => setShown(!shown)}>
                  {roomWords.showInvite}
                </button>
              )}
              <button
                type="button"
                className="link"
                aria-label={roomWords.withdrawInviteOf(roomWords.seatChoices(each.seats), roomWords.expiresIn(relativeTimeOf(each.expiresAt, locale)))}
                onClick={() => withdraw(each)}
              >
                {roomWords.withdrawInvite}
              </button>
            </li>
          ))}
        </ul>
      )}
      {madeWaiting && shown && <textarea className="room-invite-text" readOnly aria-label={roomWords.invite} value={madeWaiting.text} onFocus={(event) => event.target.select()} />}
    </section>
  );
}

function Readers({ share, people }: { share: Room; people: Person[] }) {
  return (
    <section className="share-readers" aria-label={words.readers}>
      <h3>{words.readers}</h3>
      {share.people.length === 0 ? (
        <p className="hint">{words.noReaders}</p>
      ) : (
        <ul>
          {share.people.map(({ personId, inBrowser }) => {
            const name = personGoesBy(
              people.find(({ id }) => id === personId),
              roomWords.nameless,
            );
            return (
              <li key={personId}>
                <span>{name}</span>
                <small className="hint share-reader-where">{inBrowser ? words.inBrowser : words.inMirador}</small>
                <button type="button" className="icon" aria-label={words.stopReading(name)} data-hint={words.stopReading(name)} onClick={() => connection.send({ type: "room.remove-person", roomId: share.id, personId })}>
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Shares the conversation, or one of its pages, read only: how much readers see and for how long; once shared, the two
 * ways to send it (an invite for people with Mirador, a link for anyone in a browser), who reads it, and stopping it.
 */
export function ShareDialog({
  shared: what,
  share,
  people,
  devices,
  invites,
  joiners,
  shareLasting,
  dispatch,
  onClose,
}: {
  shared: Shared;
  /** The room that shares it, while it is shared. */
  share: Room | undefined;
  people: Person[];
  devices: DevicesListed | null;
  invites: RoomInvite[];
  joiners: RoomJoiner[];
  shareLasting: ShareLasting;
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const sharesNow = share?.shares ?? share?.sharesPage;
  const [visibility, setVisibility] = useState<ShareVisibility>(share?.shares?.visibility ?? DEFAULT_SHARE_VISIBILITY);
  const [lasting, setLasting] = useState<ShareLastingPick>(sharesNow ? AS_IT_LASTS : shareLasting);
  const [sending, setSending] = useState(false);
  const [sharedSoon, setSharedSoon] = useState(false);
  const [stopping, setStopping] = useState(false);
  const lastingPicks = shareLastingPicks(sharesNow);
  const picked = lastingPicks.includes(lasting) ? lasting : shareLasting;
  const visibilityChanged = what.conversation !== undefined && visibility !== share?.shares?.visibility;
  const changed = share === undefined || visibilityChanged || picked !== AS_IT_LASTS;
  const busy = sending || (sharedSoon && share === undefined);
  const title = what.page ? words.pageTitle : words.title;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !changed) return;
    setSending(true);
    try {
      const shared = await shareIt(what, visibility, picked === AS_IT_LASTS ? null : picked);
      if (shared) setLasting(AS_IT_LASTS);
      if (shared && !share) setSharedSoon(true);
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
      <p className="hint share-intro" data-hint={what.page ? words.pageIntroHint : words.introHint}>
        {what.page ? words.pageIntro : words.intro}
      </p>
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
            <select className="share-lasting" value={picked} onChange={({ target }) => setLasting(target.value as ShareLastingPick)}>
              {lastingPicks.map((each) => (
                <option key={each} value={each}>
                  {each === AS_IT_LASTS ? lastsNow(sharesNow?.expiresAt ?? null) : words.lastings[each]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {(changed || busy) && (
          <div className="form-actions">
            <button type="submit" className="primary" disabled={busy}>
              {share ? words.save : words.startSharing}
            </button>
          </div>
        )}
      </form>
      {share && (
        <>
          <InviteWithMirador key={share.id} share={share} devices={devices} invites={invites} />
          <BrowserLink roomId={share.id} onChooseAddress={() => dispatch({ type: "open-overlay", overlay: { kind: "settings", page: "devices" } })} />
          {joiners.length > 0 && (
            <section className="share-joiners" aria-label={roomWords.waitingToJoin}>
              <WaitingToJoin joiners={joiners} readsOnly />
            </section>
          )}
          <Readers share={share} people={people} />
          <div className="form-actions share-ending">
            {stopping ? (
              <>
                <span className="hint">{words.stopAsk}</span>
                <button type="button" onClick={() => setStopping(false)}>
                  {roomWords.cancel}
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
                {share.shares && (
                  <button type="button" className="share-to-room" data-hint={words.toRoomHint} onClick={() => dispatch({ type: "open-overlay", overlay: { kind: "share-to-room", roomId: share.id } })}>
                    {words.toRoom}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
