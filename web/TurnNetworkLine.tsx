import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { NetworkQuestion, PlaceReached, TurnNetwork } from "../shared/sandbox-network.ts";
import { ALSO_REACHES_MOST } from "../shared/sandbox-places.ts";
import type { SandboxOwner, SandboxSetting } from "../shared/sandbox.ts";
import { turnUnderWayAt } from "../shared/timeline-turns.ts";
import { connection } from "./connection.ts";
import { formatNumber, t } from "./i18n/index.ts";
import { LineIcon } from "./LineIcon.tsx";
import { AllowPlace, bytesText, refusalText } from "./SandboxNetworkActivity.tsx";
import { placeText, writtenOf } from "./sandbox-connection-text.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.rooms.sandbox.network.activity;
const asks = words.question;

/** The sandbox a conversation's agent runs in, as its owner set it, on the owner's own page: where what its turns reached is shown. */
export interface SandboxOfConversation {
  owner: SandboxOwner;
  setting: SandboxSetting;
  /** The owner's questions about places the conversation's connections wait on, or were refused at for now. */
  questions: NetworkQuestion[];
}

interface TurnsReached extends Omit<SandboxOfConversation, "questions"> {
  /** By when each turn began. */
  turns: ReadonlyMap<number, TurnNetwork>;
  /** By when the turn under way as each was asked began. */
  questions: ReadonlyMap<number, NetworkQuestion[]>;
}

/** What the turns of the timeline drawn reached; null where its conversation runs in no sandbox, or the page isn't its owner's. */
export const TurnsReachedOfTimeline = createContext<TurnsReached | null>(null);

const startsOf = (key: string) => (key === "" ? [] : key.split(",").map(Number));

function useTurnsAsked(kind: SandboxOwner["kind"] | undefined, id: string | undefined, conversationId: string, startsKey: string) {
  const [turns, setTurns] = useState<ReadonlyMap<number, TurnNetwork>>(new Map());
  useEffect(() => {
    if (kind === undefined || id === undefined || startsKey === "") return;
    const owner = { kind, id };
    let requestId = "";
    const ask = () => {
      requestId = randomId();
      connection.send({ type: "sandbox.list-turn-network", requestId, owner, conversationId, turnStarts: startsOf(startsKey) });
    };
    const stopListening = connection.onMessage((message) => {
      if (message.type === "sandbox.turn-network" && message.requestId === requestId) setTurns(new Map(message.turns.map((turn) => [turn.turnStart, turn])));
      if (message.type === "sandbox.network-written" && writtenOf(message, owner, conversationId)) ask();
    });
    ask();
    return stopListening;
  }, [kind, id, conversationId, startsKey]);
  return turns;
}

/** What each of the conversation's turns reached through its sandbox, asked for again as the host writes more of it. */
export function useTurnsReached(sandbox: SandboxOfConversation | null, conversationId: string, turnStarts: number[]): TurnsReached | null {
  const startsKey = turnStarts.join(",");
  const turns = useTurnsAsked(sandbox?.owner.kind, sandbox?.owner.id, conversationId, startsKey);
  const questions = useQuestionsOfTurns(sandbox?.questions ?? [], turnStarts);
  const owner = sandbox?.owner;
  const setting = sandbox?.setting;
  return useMemo(() => (owner && setting ? { owner, setting, turns, questions } : null), [owner?.kind, owner?.id, setting, turns, questions]);
}

/** The questions, by when the turn under way as each was asked began, kept the same while the questions and turns are. */
function useQuestionsOfTurns(questions: NetworkQuestion[], turnStarts: number[]) {
  const questionsKey = questions.map(({ id }) => id).join(",");
  const startsKey = turnStarts.join(",");
  return useMemo(() => {
    const ofTurns = questions.flatMap((question) => {
      const turnStart = turnUnderWayAt(turnStarts, question.askedAt);
      return turnStart === undefined ? [] : [{ turnStart, question }];
    });
    return new Map([...Map.groupBy(ofTurns, ({ turnStart }) => turnStart)].map(([turnStart, asked]) => [turnStart, asked.map(({ question }) => question)]));
  }, [questionsKey, startsKey]);
}

const secondsLeftUntil = (until: number) => Math.max(0, Math.ceil((until - Date.now()) / 1000));

function useSecondsLeft(until: number) {
  const [seconds, setSeconds] = useState(() => secondsLeftUntil(until));
  useEffect(() => {
    setSeconds(secondsLeftUntil(until));
    if (secondsLeftUntil(until) === 0) return;
    const ticking = setInterval(() => {
      const left = secondsLeftUntil(until);
      setSeconds(left);
      if (left === 0) clearInterval(ticking);
    }, 1000);
    return () => clearInterval(ticking);
  }, [until]);
  return seconds;
}

const answerQuestion = (questionId: string, allow: boolean) => connection.send({ type: "sandbox.answer-network-question", questionId, allow });

/**
 * The owner's Allow and Refuse of a place a connection waits on: Allow lists it, where the sandbox is on and its list has
 * room; Refuse refuses it for whoever asked without asking again.
 */
export function NetworkQuestionAnswers({ setting, question: { id, place, host } }: { setting: SandboxSetting; question: NetworkQuestion }) {
  const full = setting.alsoReaches.length >= ALSO_REACHES_MOST;
  return (
    <span className="network-question-answers">
      <button type="button" className="option-allow_once" disabled={!setting.on || full} data-hint={full ? words.listFull(ALSO_REACHES_MOST) : asks.allowHint(place)} onClick={() => answerQuestion(id, true)}>
        {place === host ? words.allow : words.allowPlace(place)}
      </button>
      <button type="button" data-hint={asks.refuseHint} onClick={() => answerQuestion(id, false)}>
        {asks.refuse}
      </button>
    </span>
  );
}

/** How long the connection is still held for the owner's answer, and once it was refused, that the agent may try again. */
export function NetworkQuestionWait({ heldUntil }: Pick<NetworkQuestion, "heldUntil">) {
  const secondsLeft = useSecondsLeft(heldUntil);
  return <span className="network-question-wait">{secondsLeft > 0 ? asks.waiting(formatNumber(secondsLeft)) : asks.waitedOut}</span>;
}

function QuestionRow({ setting, question }: { setting: SandboxSetting; question: NetworkQuestion }) {
  return (
    <li className="turn-network-question" data-question-id={question.id}>
      <span className="turn-network-question-label">{asks.wants}</span>
      <code>{placeText(question)}</code>
      <NetworkQuestionWait heldUntil={question.heldUntil} />
      <NetworkQuestionAnswers setting={setting} question={question} />
    </li>
  );
}

function carriedText({ count, open, received }: PlaceReached) {
  if (open === count) return words.open;
  return open > 0 ? words.turn.someOpen(open, bytesText(received)) : words.turn.received(bytesText(received));
}

function PlaceRow({ sandbox, place }: { sandbox: Pick<SandboxOfConversation, "owner" | "setting">; place: PlaceReached }) {
  const { host, refused, placeToList, count, open, sent, received } = place;
  const standing = refused !== null ? "refused" : open > 0 ? "open" : "ended";
  return (
    <li className={`turn-network-place ${standing}`}>
      <code>{placeText(place)}</code>
      {count > 1 && <span className="turn-network-count">×{formatNumber(count)}</span>}
      {refused !== null ? (
        <span className="turn-network-outcome">{refusalText(refused, placeToList)}</span>
      ) : (
        <span className="turn-network-outcome" data-hint={words.carried(bytesText(sent), bytesText(received))}>
          {carriedText(place)}
        </span>
      )}
      {refused !== null && <AllowPlace owner={sandbox.owner} setting={sandbox.setting} place={placeToList} host={host} />}
    </li>
  );
}

const placesIn = (places: PlaceReached[]) => new Set(places.map(placeText)).size;

const NO_QUESTIONS: NetworkQuestion[] = [];

/**
 * What the turn's commands reached through the sandbox's web proxy, as one line folded under the turn's end: the places
 * a connection waits on for the owner, or was refused at for now, stay shown with Allow and Refuse; the other places
 * refused stay shown, each with the place to allow; and the rest once the owner opens it.
 */
export function TurnNetworkLine({ turnStart }: { turnStart: number }) {
  const reached = useContext(TurnsReachedOfTimeline);
  const [open, setOpen] = useState(false);
  const places = reached?.turns.get(turnStart)?.places ?? [];
  const asked = reached?.questions.get(turnStart) ?? NO_QUESTIONS;
  if (!reached || (places.length === 0 && asked.length === 0)) return null;
  const placesAsked = new Set(asked.map(({ place }) => place));
  const askedAbout = ({ placeToList }: PlaceReached) => placeToList !== null && placesAsked.has(placeToList);
  const refused = places.filter((place) => place.refused !== null);
  const shown = (open ? places : refused).filter((place) => !askedAbout(place));
  return (
    <div className="turn-network">
      {places.length > 0 && (
        <button type="button" className="turn-network-toggle" aria-expanded={open} data-hint={words.turn.hint} onClick={() => setOpen(!open)}>
          <LineIcon shape="globe" />
          {words.turn.summary(placesIn(places), placesIn(refused))}
        </button>
      )}
      {asked.length > 0 && (
        <ul className="turn-network-questions">
          {asked.map((question) => (
            <QuestionRow key={question.id} setting={reached.setting} question={question} />
          ))}
        </ul>
      )}
      {shown.length > 0 && (
        <ul className="turn-network-places">
          {shown.map((place) => (
            <PlaceRow key={`${place.host}:${place.port}:${place.method === "CONNECT"}:${place.refused}`} sandbox={reached} place={place} />
          ))}
        </ul>
      )}
    </div>
  );
}
