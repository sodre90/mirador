import { useEffect, useId, useState } from "react";
import type { RoomInviteConnect } from "../shared/machines.ts";
import { connection } from "./connection.ts";
import { CopyButton } from "./CopyButton.tsx";
import { t } from "./i18n/index.ts";

const words = t.shares;

export interface BrowserLinkState {
  link: string | null;
  connect: RoomInviteConnect | null;
  openLink: boolean;
}

export function fetchBrowserLink(roomId: string): Promise<BrowserLinkState> {
  return connection
    .sendAndAwait(
      (requestId) => ({ type: "share.browser-link", requestId, roomId }),
      (message, requestId) => (message.type === "share.browser-link" && message.requestId === requestId ? message : undefined),
    )
    .then(({ link, connect, openLink }) => ({ link, connect, openLink }));
}

/** Where anyone without Mirador reads the share, in a browser: its link, at this Mirador's public address or peer to peer, or nowhere until it has one. */
export function BrowserLink({
  roomId,
  initialState,
  initiallyCopiedLink,
  hidden = false,
  onChooseAddress,
}: {
  roomId: string;
  initialState?: BrowserLinkState | null;
  initiallyCopiedLink?: string | null;
  hidden?: boolean;
  onChooseAddress: () => void;
}) {
  const [answer, setAnswer] = useState<BrowserLinkState | undefined>(initialState ?? undefined);
  const [saving, setSaving] = useState(false);
  const accessId = useId();
  useEffect(() => {
    if (initialState) {
      setAnswer(initialState);
      return;
    }
    let cancelled = false;
    fetchBrowserLink(roomId).then(
      (fetched) => {
        if (!cancelled) setAnswer(fetched);
      },
      () => {
        if (!cancelled) setAnswer(undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [roomId, initialState]);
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
    <section
      id="share-panel-browser"
      role="tabpanel"
      aria-labelledby="share-tab-browser"
      hidden={hidden}
      className="share-panel share-browser-link"
    >
      {answer === undefined ? (
        <p className="hint share-loading">{words.loading}</p>
      ) : answer.link ? (
        <>
          <div className="share-url-bar">
            <code className="invite-link" title={answer.link}>
              {answer.link}
            </code>
            {answer.openLink && (
              <button
                type="button"
                className="icon share-rotate-link"
                aria-label={words.rotateBrowserLink}
                data-hint={words.rotateBrowserLinkHint}
                disabled={saving}
                onClick={() => void setAccess(true, true)}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
                  <path d="M13.5 2.5v2.8h-2.8" />
                </svg>
              </button>
            )}
            <CopyButton
              key={answer.link}
              className="primary"
              text={answer.link}
              label={words.copyBrowserLink}
              initiallyCopied={initiallyCopiedLink === answer.link}
            />
          </div>
          <div className="share-card-row">
            <div className="share-card-text">
              <label htmlFor={accessId}>{words.browserAccess}</label>
              <p className="hint">{answer.openLink ? words.browserOpenLinkHint : words.browserLinkHint}</p>
            </div>
            <select
              id={accessId}
              className="share-access-select"
              value={answer.openLink ? "open-link" : "paired"}
              disabled={saving}
              onChange={({ target }) => void setAccess(target.value === "open-link")}
            >
              <option value="paired">{words.browserAccessChoices.paired}</option>
              <option value="open-link">{words.browserAccessChoices.openLink}</option>
            </select>
          </div>
          {answer.connect === "peer-to-peer" && (
            <p className="hint share-trust-note" data-hint={words.browserLinkPeerToPeerHint}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <rect x="3" y="7" width="10" height="7" rx="1.5" />
                <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
              </svg>
              <span>{words.browserLinkPeerToPeer}</span>
            </p>
          )}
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
