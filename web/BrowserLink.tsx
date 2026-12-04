import { useEffect, useState } from "react";
import type { RoomInviteConnect } from "../shared/machines.ts";
import { connection } from "./connection.ts";
import { CopyButton } from "./CopyButton.tsx";
import { t } from "./i18n/index.ts";

const words = t.shares;

/** Where people without Mirador read the share, in a browser: at this Mirador's public address, or nowhere until it has one. */
export function BrowserLink({ roomId, onChooseAddress }: { roomId: string; onChooseAddress: () => void }) {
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
