import { useEffect, useState, type FormEvent } from "react";
import { typedNumber } from "../shared/join-requests.ts";
import type { BrowserReaderWaiting, JoinRequest } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.devices.joinRequest;

const NUMBER_LENGTH = 6;

function useExpired(expiresAt: number) {
  const [expired, setExpired] = useState(() => expiresAt <= Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), expiresAt - Date.now());
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expired;
}

function JoinRequestPrompt({ request }: { request: JoinRequest }) {
  const [number, setNumber] = useState("");
  const [answering, setAnswering] = useState(false);
  if (useExpired(request.expiresAt)) return null;

  const approve = (event: FormEvent) => {
    event.preventDefault();
    setAnswering(connection.send({ type: "join-request.approve", requestId: randomId(), joinRequestId: request.id, number }));
  };

  return (
    <section className="join-request" role="alertdialog" aria-label={words.label(request.name)}>
      <h2>{words.title(request.name)}</h2>
      <p>
        {words.from(request.fromAddress)}
        {request.tailscaleUser && (
          <>
            {words.signedInAs} <strong>{request.tailscaleUser}</strong>
          </>
        )}
        {words.approveOnly}
      </p>
      <p className="join-request-full-control">{words.fullControl}</p>
      <form onSubmit={approve}>
        <input
          aria-label={words.number}
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          placeholder="123 456"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="primary" disabled={answering || typedNumber(number).length !== NUMBER_LENGTH}>
          {words.approve}
        </button>
        <button type="button" disabled={answering} onClick={() => setAnswering(connection.send({ type: "join-request.deny", joinRequestId: request.id }))}>
          {words.deny}
        </button>
      </form>
    </section>
  );
}

/**
 * On every page of this host, so whoever asked to join can be let in from whichever screen is at hand; and the browsers
 * asking to read a share beside them.
 */
export function JoinRequestPrompts({ joinRequests, browserReaders, rooms }: { joinRequests: JoinRequest[]; browserReaders: BrowserReaderWaiting[]; rooms: Room[] }) {
  if (joinRequests.length === 0 && browserReaders.length === 0) return null;
  return (
    <div className="join-requests">
      {joinRequests.map((request) => (
        <JoinRequestPrompt key={request.id} request={request} />
      ))}
      {browserReaders.map((waiting) => (
        <BrowserReaderPrompt key={waiting.id} waiting={waiting} share={rooms.find(({ id }) => id === waiting.roomId)?.name ?? ""} />
      ))}
    </div>
  );
}

const asking = t.shares.browserAsks;

function BrowserReaderPrompt({ waiting, share }: { waiting: BrowserReaderWaiting; share: string }) {
  const [number, setNumber] = useState("");
  const [answering, setAnswering] = useState(false);
  if (useExpired(waiting.expiresAt)) return null;

  const letIn = (event: FormEvent) => {
    event.preventDefault();
    setAnswering(connection.send({ type: "browser-reader.let-in", requestId: randomId(), waitingId: waiting.id, number }));
  };

  return (
    <section className="join-request browser-reader-request" role="alertdialog" aria-label={asking.label(waiting.name)}>
      <h2>{asking.title(waiting.name, share)}</h2>
      <p>{asking.from(waiting.fromAddress)}</p>
      <form onSubmit={letIn}>
        <input
          aria-label={asking.number}
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          placeholder="123 456"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="primary" disabled={answering || typedNumber(number).length !== NUMBER_LENGTH}>
          {asking.letIn}
        </button>
        <button type="button" disabled={answering} onClick={() => setAnswering(connection.send({ type: "browser-reader.deny", waitingId: waiting.id }))}>
          {asking.turnAway}
        </button>
      </form>
    </section>
  );
}
