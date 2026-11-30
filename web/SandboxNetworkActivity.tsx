import { useEffect, useState } from "react";
import type { Conversation } from "../shared/model.ts";
import type { ConnectionRefusal, SandboxConnection } from "../shared/sandbox-network.ts";
import { ALSO_REACHES_MOST } from "../shared/sandbox-places.ts";
import { workspaceSandbox, type SandboxOwner, type SandboxSetting } from "../shared/sandbox.ts";
import { connection } from "./connection.ts";
import { useClosesAsDialog } from "./desktop-close.ts";
import { formatNumber, locale, t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";
import { placeText, writtenOf, type AskerOf } from "./sandbox-connection-text.ts";
import { formatFullTime } from "./timestamps.ts";

const words = t.rooms.sandbox.network.activity;

/** The sandbox's latest connections, or those of one of its conversations, asked for again as the host writes more; null until the host first answers. */
function useConnections(owner: SandboxOwner, conversationId: string | null) {
  const [connections, setConnections] = useState<SandboxConnection[] | null>(null);
  const { kind, id } = owner;
  useEffect(() => {
    let requestId = "";
    const ask = () => {
      requestId = crypto.randomUUID();
      connection.send({ type: "sandbox.list-network", requestId, owner: { kind, id }, conversationId });
    };
    const stopListening = connection.onMessage((message) => {
      if (message.type === "sandbox.network-listed" && message.requestId === requestId) setConnections(message.connections);
      if (message.type === "sandbox.network-written" && writtenOf(message, { kind, id }, conversationId)) ask();
    });
    ask();
    return stopListening;
  }, [kind, id, conversationId]);
  return connections;
}

const UNITS = [
  { unit: "gigabyte", bytes: 1e9 },
  { unit: "megabyte", bytes: 1e6 },
  { unit: "kilobyte", bytes: 1e3 },
] as const;

/** A count of bytes in the largest unit it makes at least one of, as disks are sold. */
export function bytesText(bytes: number) {
  const { unit, bytes: ofUnit } = UNITS.find((each) => bytes >= each.bytes) ?? { unit: "byte", bytes: 1 };
  return formatNumber(bytes / ofUnit, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 });
}

const clockToTheSecond = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const dayAndClock = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

const isToday = (at: number) => new Date(at).toDateString() === new Date().toDateString();

const startedText = (at: number) => (isToday(at) ? clockToTheSecond : dayAndClock).format(at);

/** Why the proxy refused a connection, as the owner is told. */
export function refusalText(refused: ConnectionRefusal, placeToList: string | null) {
  switch (refused) {
    case "closed":
      return words.refusedUnlisted;
    case "not-for-it":
      return placeToList === null ? words.refusedNowhere : words.refusedOwnNetworks;
    case "not-reached":
      return words.notReached;
  }
}

function outcomeText({ refused, placeToList, endedAt, sent, received }: SandboxConnection) {
  if (refused !== null) return refusalText(refused, placeToList);
  return endedAt === null ? words.open : words.carried(bytesText(sent), bytesText(received));
}

/** Lists the place that would have let a refused connection through, where there is one, for the sandbox to reach it from then on. */
export function AllowPlace({ owner, setting, place, host }: { owner: SandboxOwner; setting: SandboxSetting; place: string | null; host: string }) {
  if (place === null) return null;
  if (setting.alsoReaches.includes(place)) return <span className="hint sandbox-connection-listed">{words.listed}</span>;
  const full = setting.alsoReaches.length >= ALSO_REACHES_MOST;
  const allow = () => connection.send({ type: "sandbox.set-also-reaches", owner, alsoReaches: [...setting.alsoReaches, place] });
  return (
    <button type="button" disabled={!setting.on || full} data-hint={full ? words.listFull(ALSO_REACHES_MOST) : words.allowHint(place)} onClick={allow}>
      {place === host ? words.allow : words.allowPlace(place)}
    </button>
  );
}

/** Whose request it was, by name; one gone since, as a room agent's earlier conversation; or unknown, with why. */
function AskerCell({ asked, askerOf }: { asked: SandboxConnection; askerOf: AskerOf }) {
  const named = asked.conversationId !== null || asked.broughtAgent !== null;
  if (!named)
    return (
      <td className="sandbox-connection-asker unknown" data-hint={words.unknownHint}>
        {words.unknown}
      </td>
    );
  return <td className="sandbox-connection-asker">{askerOf(asked) ?? words.goneAsker}</td>;
}

function ConnectionRow({ owner, setting, asked, askerOf }: { owner: SandboxOwner; setting: SandboxSetting; asked: SandboxConnection; askerOf: AskerOf | null }) {
  const standing = asked.refused !== null ? "refused" : asked.endedAt === null ? "open" : "ended";
  return (
    <tr className={`sandbox-connection ${standing}`}>
      <td className="sandbox-connection-time">
        <time dateTime={new Date(asked.startedAt).toISOString()} data-hint={formatFullTime(asked.startedAt)}>
          {startedText(asked.startedAt)}
        </time>
      </td>
      <td className="sandbox-connection-place">
        <code>{placeText(asked)}</code>
        {asked.path !== null && (
          <span className="sandbox-connection-request">
            {asked.method} {asked.path}
          </span>
        )}
      </td>
      {askerOf && <AskerCell asked={asked} askerOf={askerOf} />}
      <td className="sandbox-connection-outcome">{outcomeText(asked)}</td>
      <td className="sandbox-connection-allow">
        <AllowPlace owner={owner} setting={setting} place={asked.placeToList} host={asked.host} />
      </td>
    </tr>
  );
}

/**
 * What the sandbox's commands reached out to through its web proxy, newest first, those refused alone where the owner
 * chooses, each refusal with the place to list for it to go through; whose request each was, where it lists them all.
 */
function NetworkActivityList({ owner, setting, conversationId, askerOf }: { owner: SandboxOwner; setting: SandboxSetting; conversationId: string | null; askerOf: AskerOf | null }) {
  const connections = useConnections(owner, conversationId);
  const [refusedOnly, setRefusedOnly] = useState(false);
  const shown = (connections ?? []).filter(({ refused }) => !refusedOnly || refused !== null);
  const emptyText = refusedOnly ? words.noneRefused : words.none;
  return (
    <div className="sandbox-network-activity">
      <div className="diff-style" role="group" aria-label={words.filter}>
        {[false, true].map((each) => (
          <button key={String(each)} type="button" className={refusedOnly === each ? "on" : ""} aria-pressed={refusedOnly === each} onClick={() => setRefusedOnly(each)}>
            {each ? words.refusedOnly : words.all}
          </button>
        ))}
      </div>
      {connections === null && <p className="hint">{words.loading}</p>}
      {connections !== null && shown.length === 0 && <p className="hint sandbox-network-activity-empty">{emptyText}</p>}
      {shown.length > 0 && (
        <div className="sandbox-network-activity-rows">
          <table>
            <thead>
              <tr>
                <th scope="col">{words.columns.time}</th>
                <th scope="col">{words.columns.place}</th>
                {askerOf && <th scope="col">{words.columns.asker}</th>}
                <th scope="col">{words.columns.outcome}</th>
                <th scope="col">
                  <span className="visually-hidden">{words.columns.allow}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((asked) => (
                <ConnectionRow key={asked.id} owner={owner} setting={setting} asked={asked} askerOf={askerOf} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint sandbox-network-activity-about">{words.about}</p>
    </div>
  );
}

/** The sandbox's network activity in its settings, of all its conversations and agents, listed and kept up to date only while the owner shows it. */
export function SandboxNetworkActivity({ id, owner, setting, askerOf }: { id: string; owner: SandboxOwner; setting: SandboxSetting; askerOf: AskerOf }) {
  const [shown, setShown] = useState(false);
  const labelId = `${id}-sandbox-network-activity`;
  return (
    <section className="room-sandbox-network-activity" aria-labelledby={labelId}>
      <div className="room-sandbox-network-activity-head">
        <span className="hint" id={labelId}>
          {words.title}
        </span>
        <button type="button" className="link" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? words.hide : words.show}
        </button>
      </div>
      {shown && <NetworkActivityList owner={owner} setting={setting} conversationId={null} askerOf={askerOf} />}
    </section>
  );
}

/** The sandbox's network activity as a page of its settings, of all its conversations and agents: listed, and kept up to date, only while the page is shown. */
export function SandboxNetworkActivityPage({ owner, setting, askerOf }: { owner: SandboxOwner; setting: SandboxSetting; askerOf: AskerOf }) {
  return (
    <section className="sandbox-network-activity-page" aria-label={words.title}>
      <NetworkActivityList owner={owner} setting={setting} conversationId={null} askerOf={askerOf} />
    </section>
  );
}

/** One conversation's network activity, opened from its sandbox mark. */
export function ConversationNetworkActivityDialog({ conversation, setting, onClose }: { conversation: Conversation; setting: SandboxSetting; onClose: () => void }) {
  useClosesAsDialog(() => {
    onClose();
    return true;
  });
  return (
    <Modal label={words.title} className="sandbox-network-activity-dialog" onClose={onClose} closesOnEscape>
      <h2>{words.title}</h2>
      <p className="hint">{words.ofConversation(conversation.title)}</p>
      <NetworkActivityList owner={workspaceSandbox(conversation.workspaceId)} setting={setting} conversationId={conversation.id} askerOf={null} />
      <div className="form-actions">
        <button type="button" className="primary" onClick={onClose}>
          {words.close}
        </button>
      </div>
    </Modal>
  );
}
