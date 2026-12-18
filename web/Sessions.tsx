import { useEffect, useState, type Dispatch } from "react";
import {
  harnessForks,
  harnessLabels,
  type AdoptMode,
  type ExternalSession,
  type HarnessId,
  type Launch,
  type Profile,
  type SessionSearchHit,
  type SessionSourceFailure,
  type Workspace,
} from "../shared/model.ts";
import { MIN_SEARCH_LENGTH } from "../shared/find.ts";
import { relativeTimeOf } from "../shared/relative-time.ts";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { locale, t } from "./i18n/index.ts";
import { launchLabel } from "./launch-label.ts";
import { ProfileDot } from "./ProfileDot.tsx";
import type { AppAction } from "./state.ts";
import { hostErrorText } from "./host-error.ts";
import { WorktreeIcon } from "./Worktrees.tsx";
import { randomId } from "../shared/random-id.ts";

const words = t.shell.sessions;
const ALL_PROFILES = "all";

type Listing =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "listed"; sessions: ExternalSession[]; failedSources: SessionSourceFailure[] };
type SearchAnswer =
  | { query: string; sessions: SessionSearchHit[]; failedSources: SessionSourceFailure[] }
  | { query: string; failed: string };

const TYPING_PAUSE_MS = 150;
const isMessageSearchable = (harness: HarnessId) => harness === "claude" || harness === "opencode";

function useWorkspaceSessions(workspaceId: string, launch: Launch | undefined) {
  const [listing, setListing] = useState<Listing>({ state: "loading" });
  useEffect(() => {
    setListing({ state: "loading" });
    const requestId = randomId();
    const unsubscribe = connection.onMessage((message) => {
      if (message.type === "sessions.listed" && message.requestId === requestId) {
        setListing({ state: "listed", sessions: message.sessions, failedSources: message.failedSources ?? [] });
      }
      if (message.type === "sessions.failed" && message.requestId === requestId) setListing({ state: "failed", message: hostErrorText(message) });
    });
    connection.send({ type: "sessions.list", requestId, workspaceId, ...(launch && { launch }) });
    return unsubscribe;
  }, [workspaceId, launch?.harness, launch?.profileId]);
  return listing;
}

/** Sessions in the workspace holding what the query says, answered after a pause in the typing; null while searching. */
function useSessionSearch(workspaceId: string, launch: Launch | undefined, query: string, enabled: boolean) {
  const [answered, setAnswered] = useState<SearchAnswer | null>(null);
  useEffect(() => {
    setAnswered(null);
    const trimmed = query.trim();
    if (!enabled || trimmed.length < MIN_SEARCH_LENGTH) return;
    const requestId = randomId();
    const unsubscribe = connection.onMessage((message) => {
      if (message.type === "sessions.searched" && message.requestId === requestId) {
        setAnswered({ query: trimmed, sessions: message.sessions, failedSources: message.failedSources ?? [] });
      }
      if (message.type === "sessions.failed" && message.requestId === requestId) setAnswered({ query: trimmed, failed: hostErrorText(message) });
    });
    const timer = setTimeout(
      () => connection.send({ type: "sessions.search", requestId, workspaceId, ...(launch && { launch }), query: trimmed }),
      TYPING_PAUSE_MS,
    );
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [query, enabled, workspaceId, launch?.harness, launch?.profileId]);
  return answered;
}

const ago = (isoTime: string | null) => (isoTime ? relativeTimeOf(Date.parse(isoTime), locale) : "");

function SessionRow({
  session,
  profiles,
  showProfile,
  defaultHarness,
  onAdopt,
  onOpen,
}: {
  session: ExternalSession & { match?: string | null };
  profiles: Profile[];
  showProfile: boolean;
  defaultHarness: HarnessId;
  onAdopt: (session: ExternalSession, mode: AdoptMode) => void;
  onOpen: (conversationId: string) => void;
}) {
  const profile = session.launch ? profiles.find(({ id }) => id === session.launch!.profileId) : undefined;
  return (
    <li>
      <div className="session-summary">
        <div className="session-title">{session.title || words.untitled}</div>
        {session.match && <div className="session-match">{session.match}</div>}
        <div className="session-meta">
          {showProfile && session.launch && (
            <>
              <span className="session-profile">
                <ProfileDot profile={profile} />
                {launchLabel(session.launch, profiles)}
              </span>
              {" · "}
            </>
          )}
          {ago(session.updatedAt)} · <code>{session.sessionId.slice(0, 8)}</code>
          {session.inWorktree && (
            <>
              {" · "}
              <span className="session-worktree" data-hint={hints.sessionInWorktree}>
                <WorktreeIcon /> {words.inWorktree}
              </span>
            </>
          )}
        </div>
      </div>
      {session.conversationId ? (
        <button onClick={() => onOpen(session.conversationId!)}>{words.open}</button>
      ) : (
        <>
          <button className="primary" onClick={() => onAdopt(session, "continue")}>
            {words.continue}
          </button>
          {harnessForks[session.launch?.harness ?? defaultHarness] && <button onClick={() => onAdopt(session, "fork")}>{words.fork}</button>}
        </>
      )}
    </li>
  );
}

function FailedSources({ sources, profiles }: { sources: SessionSourceFailure[]; profiles: Profile[] }) {
  if (sources.length === 0) return null;
  return (
    <ul className="session-failures">
      {sources.map((source) => (
        <li key={`${source.launch.harness}:${source.launch.profileId ?? ""}`}>
          <strong>{launchLabel(source.launch, profiles)}</strong>: {hostErrorText(source)}
        </li>
      ))}
    </ul>
  );
}

export function SessionsDialog({
  workspace,
  profiles,
  dispatch,
  onClose,
}: {
  workspace: Workspace;
  profiles: Profile[];
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<string>(() => workspace.defaultLaunch.profileId ?? ALL_PROFILES);
  const allSelected = selected === ALL_PROFILES && profiles.length > 1;
  const selectedProfile = allSelected
    ? null
    : (profiles.find(({ id }) => id === selected) ?? profiles.find(({ id }) => id === workspace.defaultLaunch.profileId) ?? null);
  const activeLaunch: Launch | undefined = allSelected
    ? undefined
    : selectedProfile
      ? { harness: selectedProfile.harness, profileId: selectedProfile.id }
      : workspace.defaultLaunch;

  const listing = useWorkspaceSessions(workspace.id, activeLaunch);
  const [query, setQuery] = useState("");
  const searchable = activeLaunch ? isMessageSearchable(activeLaunch.harness) : profiles.some(({ harness }) => isMessageSearchable(harness));
  const searching = searchable && query.trim().length >= MIN_SEARCH_LENGTH;
  const answer = useSessionSearch(workspace.id, activeLaunch, query, searching);
  const failure = answer && "failed" in answer ? answer.failed : null;
  const hits = answer && "sessions" in answer ? answer.sessions : null;
  const searchFailures = answer && "sessions" in answer ? answer.failedSources : [];
  const agent = activeLaunch ? harnessLabels[activeLaunch.harness] : null;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const adopt = (session: ExternalSession, mode: AdoptMode) => {
    const launch = session.launch ?? activeLaunch ?? workspace.defaultLaunch;
    dispatch({ type: "awaiting-conversation", workspaceId: workspace.id });
    connection.send({
      type: "conversation.adopt",
      workspaceId: workspace.id,
      launch,
      session: { sessionId: session.sessionId, title: session.title, ...(session.inWorktree && { inWorktree: true }) },
      mode,
    });
    onClose();
  };
  const open = (conversationId: string) => {
    dispatch({ type: "select", conversationId });
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal sessions" role="dialog" aria-label={words.label}>
        <header>
          <h2>{words.title(workspace.name)}</h2>
          <button className="icon" title={t.shell.close} aria-label={t.shell.close} onClick={onClose}>
            ×
          </button>
        </header>
        {allSelected ? (
          <p className="hint">
            {words.startedInAllBefore} <code>{workspace.path}</code>
            {words.startedInAllAfter}
          </p>
        ) : (
          <p className="hint">
            {words.startedInBefore(agent!)} <code>{workspace.path}</code>
            {words.startedInMiddle} <strong>{launchLabel(activeLaunch!, profiles)}</strong>
            {words.startedInEnd}
          </p>
        )}
        <p className="warning">
          <strong>{words.continue}</strong> {words.continueKeepsBefore} <strong>{words.fork}</strong> {words.forkCopies}
        </p>
        {(profiles.length > 1 || searchable) && (
          <div className="session-controls">
            {profiles.length > 1 && (
              <select
                className="session-profile-filter"
                aria-label={words.profile}
                data-hint={hints.sessionProfile}
                value={allSelected ? ALL_PROFILES : (activeLaunch?.profileId ?? "")}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value={ALL_PROFILES}>{words.allProfiles}</option>
                {profiles.map(({ id, harness }) => (
                  <option key={id} value={id}>
                    {launchLabel({ harness, profileId: id }, profiles)}
                  </option>
                ))}
              </select>
            )}
            {searchable && (
              <input
                className="session-search"
                type="search"
                placeholder={words.searchPlaceholder}
                aria-label={words.searchPlaceholder}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoFocus
                data-hint={hints.sessionSearch}
              />
            )}
          </div>
        )}
        {searching ? (
          failure !== null ? (
            <div className="form-errors">{failure}</div>
          ) : hits === null ? (
            <div className="notice-line">{words.searching}</div>
          ) : (
            <>
              {hits.length === 0 ? (
                <div className="notice-line">{words.noneSayThat}</div>
              ) : (
                <ul className="session-list">
                  {hits.map((session) => (
                    <SessionRow
                      key={`${session.launch?.profileId ?? ""}:${session.sessionId}`}
                      session={session}
                      profiles={profiles}
                      showProfile={allSelected}
                      defaultHarness={(activeLaunch ?? workspace.defaultLaunch).harness}
                      onAdopt={adopt}
                      onOpen={open}
                    />
                  ))}
                </ul>
              )}
              <FailedSources sources={searchFailures} profiles={profiles} />
            </>
          )
        ) : (
          <>
            {listing.state === "loading" && <div className="notice-line">{words.loading}</div>}
            {listing.state === "failed" && <div className="form-errors">{listing.message}</div>}
            {listing.state === "listed" && (
              <>
                {listing.sessions.length === 0 ? (
                  <div className="notice-line">{allSelected ? words.noneYetAll : words.noneYet(agent!)}</div>
                ) : (
                  <ul className="session-list">
                    {listing.sessions.map((session) => (
                      <SessionRow
                        key={`${session.launch?.profileId ?? ""}:${session.sessionId}`}
                        session={session}
                        profiles={profiles}
                        showProfile={allSelected}
                        defaultHarness={(activeLaunch ?? workspace.defaultLaunch).harness}
                        onAdopt={adopt}
                        onOpen={open}
                      />
                    ))}
                  </ul>
                )}
                <FailedSources sources={listing.failedSources} profiles={profiles} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
