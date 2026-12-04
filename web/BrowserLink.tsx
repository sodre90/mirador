import { useEffect, useState } from "react";
import type { RoomInviteConnect } from "../shared/machines.ts";
import { connection } from "./connection.ts";
import { CopyButton } from "./CopyButton.tsx";
import { t } from "./i18n/index.ts";

const words = t.shares;

/** Where anyone without Mirador reads the share, in a browser: its link, at this Mirador's public address or peer to peer, or nowhere until it has one. */
export function BrowserLink({ roomId, onChooseAddress }: { roomId: string; onChooseAddress: () => void }) {
  const [answer, setAnswer] = useState<{ link: string | null; connect: RoomInviteConnect | null; openLink: boolean } | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    connection
      .sendAndAwait(
        (requestId) => ({ type: "share.browser-link", requestId, roomId }),
        (message, requestId) => (message.type === "share.browser-link" && message.requestId === requestId ? message : undefined),
      )
      .then(({ link, connect, openLink }) => setAnswer({ link, connect, openLink }), () => setAnswer(undefined));
  }, [roomId]);
  if (answer === undefined) return null;
  const { link, connect, openLink } = answer;
  const setAccess = async (nextOpenLink: boolean, rotate = false) => {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await connection.sendAndAwait(
        (requestId) => ({ type: "share.set-browser-access", requestId, roomId, openLink: nextOpenLink, ...(rotate && { rotate: true }) }),
        (message, requestId) => (message.type === "share.browser-link" && message.requestId === requestId ? message : undefined),
      );
      setAnswer({ link: updated.link, connect: updated.connect, openLink: updated.openLink });
    } catch {
      // Disconnected; the page says so
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="share-way share-browser-link" aria-label={words.inBrowserWay}>
      <div className="share-way-head">
        <h3>{words.inBrowserWay}</h3>
        {link && <CopyButton text={link} label={words.copyBrowserLink} />}
      </div>
      {link ? (
        <>
          <div className="room-invite-rows">
            <label className="room-invite-row">
              <span>{words.browserAccess}</span>
              <select
                value={openLink ? "open-link" : "paired"}
                disabled={saving}
                onChange={({ target }) => void setAccess(target.value === "open-link")}
              >
                <option value="paired">{words.browserAccessChoices.paired}</option>
                <option value="open-link">{words.browserAccessChoices.openLink}</option>
              </select>
            </label>
          </div>
          <p className="hint">{openLink ? words.browserOpenLinkHint : words.browserLinkHint}</p>
          {connect === "peer-to-peer" && (
            <p className="hint" data-hint={words.browserLinkPeerToPeerHint}>
              {words.browserLinkPeerToPeer}
            </p>
          )}
          <div className="share-link-line">
            <code className="invite-link" title={link}>
              {link}
            </code>
            {openLink && (
              <button type="button" className="link" disabled={saving} onClick={() => void setAccess(true, true)}>
                {words.rotateBrowserLink}
              </button>
            )}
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
