import { useEffect, useRef, type CSSProperties, type Dispatch, type ReactNode, type RefObject } from "react";
import type { BroughtAgentHere, BroughtTaskWaiting } from "../shared/brought-agents.ts";
import type { Conversation, Profile, StoredEvent, Workspace } from "../shared/model.ts";
import { parseBroughtTaskPrompt } from "../shared/rooms.ts";
import { cutWithEllipsis } from "../shared/text-cut.ts";
import { oneLine } from "../shared/written-text.ts";
import { BroughtTaskCard, isBusy, JumpToLatest, PendingApprovals, QueuedMessages, TimelineOfEvents, useScrollAnchor } from "./Chat.tsx";
import { connection } from "./connection.ts";
import { ConversationSettingsPopover, ConversationSettingsToggle, useConversationSettings } from "./ConversationSettings.tsx";
import { useEarlierHistory } from "./earlier-history.ts";
import { FindBar, MatchesFind, useRenderedFind } from "./FindBar.tsx";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { LineIcon } from "./LineIcon.tsx";
import { ProfileDot } from "./ProfileDot.tsx";
import { asksYou } from "./brought-waiting.ts";
import { WorkspaceScopePill } from "./RoomWorkspace.tsx";
import { shortcutKeys } from "./shortcuts.ts";
import type { AppAction, OpenConversation } from "./state.ts";

const words = t.rooms;

/** An agent you brought into the room shown, with the conversation it works in on your computer. */
export interface BroughtHere {
  broughtId: string;
  conversation: Conversation;
  name: string;
  /** The local workspace name when it works in one of yours; null when it works in the room's workspace. */
  workspaceLabel: string | null;
  /** Whether an own-workspace brought agent streams its live steps into the room. */
  shareSteps: boolean;
  opened: OpenConversation | undefined;
  tasks: BroughtTaskWaiting[];
}

/** The agents you brought into this room of the machine, once each has a conversation of yours. */
export function broughtInto(
  machineId: string,
  roomId: string | null,
  {
    broughtAgents,
    broughtConversations,
    broughtWork,
    broughtTasks,
    profiles,
    workspaces = [],
  }: {
    broughtAgents: BroughtAgentHere[];
    broughtConversations: Conversation[];
    broughtWork: OpenConversation[];
    broughtTasks: BroughtTaskWaiting[];
    profiles: Profile[];
    workspaces?: Workspace[];
  },
): BroughtHere[] {
  return broughtAgents
    .filter((brought) => brought.machineId === machineId && brought.roomId === roomId)
    .flatMap(({ id, profileId, conversationId, workspaceId, shareSteps }) => {
      const conversation = broughtConversations.find(({ id: cid }) => cid === conversationId);
      if (!conversation) return [];
      const workspaceLabel = conversation.worksInRoomsWorkspace ? null : (workspaces.find(({ id: wid }) => wid === (workspaceId ?? conversation.workspaceId))?.name ?? null);
      return [
        {
          broughtId: id,
          conversation,
          name: profiles.find(({ id: pid }) => pid === profileId)?.name ?? words.agentGone,
          workspaceLabel,
          shareSteps: shareSteps === true,
          opened: broughtWork.find((open) => open.conversationId === conversation.id),
          tasks: broughtTasks.filter((task) => task.conversationId === conversation.id),
        },
      ];
    });
}

/** Whether the agent waits on you: a task of someone else for your OK, or one of its tools or questions. */
export const waitsForYou = ({ conversation, tasks }: BroughtHere) => tasks.length > 0 || asksYou(conversation);

/** Keeps the conversations of the agents you brought into the room shown subscribed, so what they wait on and do shows. */
export function useBroughtWorkKept(here: BroughtHere[], dispatch: Dispatch<AppAction>) {
  const conversationIds = here.map(({ conversation }) => conversation.id).join(" ");
  useEffect(() => dispatch({ type: "keep-brought-work", conversationIds: conversationIds ? conversationIds.split(" ") : [] }), [conversationIds]);
}

/** In this computer's line above the room: a capsule for each agent you brought, which opens its work, and its settings beside. */
export function BroughtAgentsBar({ here, workShown, profiles, dispatch }: { here: BroughtHere[]; workShown: string | null; profiles: Profile[]; dispatch: Dispatch<AppAction> }) {
  if (here.length === 0) return null;
  return (
    <span className="brought-agents-bar" role="group" aria-label={words.yourAgentsHere} style={{ "--brought-count": here.length } as CSSProperties}>
      {here.map((agent) => (
        <BroughtAgentCapsule key={agent.conversation.id} agent={agent} shown={workShown === agent.conversation.id} profiles={profiles} dispatch={dispatch} />
      ))}
    </span>
  );
}

const workspaceScopeOf = ({ conversation }: Pick<BroughtHere, "conversation">) => (conversation.worksInRoomsWorkspace ? "room" : "own");

const workspaceLabelOf = ({ conversation, workspaceLabel }: Pick<BroughtHere, "conversation" | "workspaceLabel">) =>
  conversation.worksInRoomsWorkspace ? words.workspaceScope.room : (workspaceLabel ?? words.workspaceScope.yourOwn);

const broughtHerePill = (agent: Pick<BroughtHere, "conversation" | "workspaceLabel">) => <WorkspaceScopePill scope={workspaceScopeOf(agent)} label={workspaceLabelOf(agent)} />;

function BroughtAgentCapsule({ agent, shown, profiles, dispatch }: { agent: BroughtHere; shown: boolean; profiles: Profile[]; dispatch: Dispatch<AppAction> }) {
  const settings = useConversationSettings();
  const { broughtId, conversation, name, shareSteps } = agent;
  const waits = waitsForYou(agent);
  const scope = workspaceScopeOf(agent);
  const canToggleShareSteps = !conversation.worksInRoomsWorkspace;
  const sharesSteps = canToggleShareSteps && shareSteps;
  return (
    <span className={`brought-agent-capsule${waits ? " waits" : ""}`} data-workspace-scope={scope}>
      <button
        type="button"
        className="brought-work-toggle"
        aria-label={[words.showWorkOf(name), conversation.bypassPermissions && "YOLO", sharesSteps && words.sharingSteps].filter(Boolean).join(", ")}
        aria-pressed={shown}
        data-hint={`${waits ? words.waitsForYou(name) : words.showWorkOf(name)}\n${workspaceLabelOf(agent)}`}
        onClick={() => dispatch({ type: "show-brought-work", conversationId: shown ? null : conversation.id })}
      >
        {waits ? <span className="brought-waiting-dot" aria-hidden="true" /> : <ProfileDot profile={profiles.find(({ id }) => id === conversation.profileId)} />}
        <LineIcon shape={scope === "own" ? "laptop" : "home"} />
        <span className="brought-capsule-name">{name}</span>
        {sharesSteps && (
          <span className="brought-sharing-on" data-hint={words.shareStepsHint}>
            <LineIcon shape="share" />
          </span>
        )}
        {conversation.bypassPermissions && (
          <span className="yolo-on" data-hint={hints.yoloOn}>
            YOLO
          </span>
        )}
      </button>
      <ConversationSettingsToggle conversation={conversation} profiles={profiles} settings={settings} label={words.settingsOf(name)} />
      <ConversationSettingsPopover
        conversation={conversation}
        profiles={profiles}
        begun={true}
        settings={settings}
        title={words.settingsOf(name)}
        note={words.broughtSettingsNote}
        extra={
          <>
            {canToggleShareSteps && (
              <label className="config" data-hint={words.shareStepsHint}>
                <input
                  type="checkbox"
                  aria-label={words.shareStepsInRoom}
                  checked={shareSteps}
                  onChange={(event) => connection.send({ type: "machine.set-brought-agent-sharing", broughtId, shareSteps: event.target.checked })}
                />
                {words.shareStepsInRoom}
              </label>
            )}
            <button
              type="button"
              className="link brought-agent-clear-context"
              disabled={conversation.acpSessionId === null && !isBusy(conversation)}
              data-hint={words.agentCard.clearAgentContextHint}
              onClick={() => connection.send({ type: "machine.clear-brought-agent-session", broughtId })}
            >
              {words.agentCard.clearAgentContext}
            </button>
          </>
        }
      />
    </span>
  );
}

function latestBroughtTaskContext(events: StoredEvent[] | undefined): { messageSeq: number | null; threadSeq: number | null; snippet: string } | null {
  if (!events) return null;
  const lastUser = events.findLast(({ event }) => event.type === "user-message");
  if (!lastUser || lastUser.event.type !== "user-message") return null;
  const parsed = parseBroughtTaskPrompt(lastUser.event.text);
  const snippet = cutWithEllipsis(oneLine(parsed.asked), 120);
  return parsed.threadSeq !== null || parsed.messageSeq !== null || snippet
    ? { messageSeq: parsed.messageSeq, threadSeq: parsed.threadSeq, snippet }
    : null;
}

/** At the bottom of the room: the tasks of others and the requests of its tools your agents wait on you for, to answer without leaving the room. */
export function BroughtAgentsWaiting({
  here,
  workShown,
  onJumpToRoom,
  dispatch,
}: {
  here: BroughtHere[];
  workShown: string | null;
  onJumpToRoom?: (target: { messageSeq?: number | null; threadSeq?: number | null }) => void;
  dispatch: Dispatch<AppAction>;
}) {
  const waiting = here.filter((agent) => agent.tasks.length > 0 || agent.opened?.loaded);
  if (waiting.length === 0) return null;
  return (
    <section className="brought-agents-waiting" aria-label={words.waitingForYouHere}>
      {waiting.map(({ conversation, name, opened, tasks }) => {
        const shown = workShown === conversation.id;
        const activeContext = opened?.loaded ? latestBroughtTaskContext(opened.events) : null;
        return (
          <div key={conversation.id} className="brought-agent-waiting" data-brought-conversation={conversation.id}>
            <div className="brought-agent-waiting-head">
              <span className="brought-waiting-dot" aria-hidden="true" />
              <span className="brought-agent-waiting-title">{words.waitsForYou(name)}</span>
              <button
                type="button"
                className="link brought-agent-waiting-work"
                aria-label={words.showWorkOf(name)}
                aria-pressed={shown}
                onClick={() => dispatch({ type: "show-brought-work", conversationId: shown ? null : conversation.id })}
              >
                {words.itsWork}
              </button>
            </div>
            {tasks.map((task) => (
              <BroughtTaskCard key={task.id} task={task} onJumpToRoom={onJumpToRoom} />
            ))}
            {opened?.loaded && (
              <PendingApprovalsOf
                name={name}
                conversationId={conversation.id}
                opened={opened}
                activeContext={activeContext}
                onJumpToRoom={onJumpToRoom}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}

function PendingApprovalsOf({
  name,
  conversationId,
  opened,
  activeContext,
  onJumpToRoom,
}: {
  name: string;
  conversationId: string;
  opened: OpenConversation;
  activeContext: { messageSeq: number | null; threadSeq: number | null; snippet: string } | null;
  onJumpToRoom?: (target: { messageSeq?: number | null; threadSeq?: number | null }) => void;
}) {
  const canJump = activeContext !== null && onJumpToRoom !== undefined && (activeContext.threadSeq !== null || activeContext.messageSeq !== null);
  return (
    <div className="brought-agent-approvals" aria-label={words.waitsForYou(name)}>
      {activeContext && (activeContext.snippet || canJump) && (
        <div className="brought-agent-waiting-task-row">
          {activeContext.snippet && <span className="brought-agent-waiting-task">{words.broughtWorkingOn(activeContext.snippet)}</span>}
          {canJump && (
            <button type="button" className="link brought-agent-waiting-context" onClick={() => onJumpToRoom(activeContext)}>
              {activeContext.threadSeq !== null ? words.openInRoomThread(activeContext.threadSeq) : words.showInRoomMessage(activeContext.messageSeq!)}
            </button>
          )}
        </div>
      )}
      <PendingApprovals conversationId={conversationId} events={opened.events} />
    </div>
  );
}

/** A room message to scroll to inside Its work; `at` distinguishes repeated clicks on the same task. */
export interface BroughtWorkJump {
  messageSeq: number;
  at: number;
}

/** Beside the room, what an agent you brought did on its tasks there, read as its conversation shows it, and nothing to write to it with. */
export function BroughtWorkPanel({
  agent,
  jumpTo = null,
  resizer,
  onClose,
}: {
  agent: BroughtHere;
  jumpTo?: BroughtWorkJump | null;
  resizer?: ReactNode;
  onClose: () => void;
}) {
  const { conversation, name, opened } = agent;
  const panelRef = useRef<HTMLElement>(null);
  const { ref, onScroll, rememberPlace, awayFromLatest, jumpToLatest } = useScrollAnchor();
  const find = useRenderedFind({ timelineRef: ref, revision: opened?.events, rememberPlace });
  const closeFind = () => {
    find.close();
    panelRef.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    connection.send({ type: "conversation.set-unread", conversationId: conversation.id, unread: false });
  }, [conversation.id]);
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, [conversation.id]);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return (
    <aside ref={panelRef} tabIndex={-1} className="side-chat brought-work" aria-label={words.workOf(name)} data-brought-work={conversation.id}>
      {resizer}
      <header className="side-chat-header">
        <div className="side-chat-heading">
          <h2>{words.workOf(name)}</h2>
          {broughtHerePill(agent)}
        </div>
        {isBusy(conversation) && (
          <button type="button" className="danger brought-work-stop" onClick={() => connection.send({ type: "conversation.cancel", conversationId: conversation.id })}>
            {t.chat.composer.stop}
          </button>
        )}
        <button
          type="button"
          className="link brought-work-clear"
          disabled={conversation.acpSessionId === null && !isBusy(conversation)}
          data-hint={words.agentCard.clearAgentContextHint}
          onClick={() => connection.send({ type: "machine.clear-brought-agent-session", broughtId: agent.broughtId })}
        >
          {words.agentCard.clearAgentContext}
        </button>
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
        <button type="button" className="icon" aria-label={words.closeWork} onClick={onClose}>
          ×
        </button>
      </header>
      {find.query !== null && <FindBar find={{ ...find, close: closeFind }} />}
      <MatchesFind.Provider value={find.matches}>
        <div className="timeline" ref={ref} onScroll={onScroll}>
          {opened?.loaded ? <WorkSoFar conversation={conversation} name={name} opened={opened} jumpTo={jumpTo} container={ref} /> : <div className="notice-line">{words.loading}</div>}
        </div>
      </MatchesFind.Provider>
      {awayFromLatest && <JumpToLatest onJump={jumpToLatest} />}
      {conversation.queuedMessages.length > 0 && (
        <QueuedMessages
          conversationId={conversation.id}
          harness={conversation.harness}
          messages={conversation.queuedMessages}
          onRemove={(message) => connection.send({ type: "conversation.queue.remove", conversationId: conversation.id, messageId: message.id })}
        />
      )}
      <div className="brought-work-footer hint">{words.tagItInTheRoom}</div>
    </aside>
  );
}

function WorkSoFar({
  conversation,
  name,
  opened,
  jumpTo,
  container,
}: {
  conversation: Conversation;
  name: string;
  opened: OpenConversation;
  jumpTo: BroughtWorkJump | null;
  container: RefObject<HTMLDivElement | null>;
}) {
  const earlier = useEarlierHistory(opened);
  const jumpedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpTo || jumpedAt.current === jumpTo.at) return;
    const target = container.current?.querySelector<HTMLElement>(`[data-room-message-seq="${jumpTo.messageSeq}"]`);
    if (target) {
      jumpedAt.current = jumpTo.at;
      target.scrollIntoView({ block: "start" });
      target.classList.remove("jumped");
      void target.offsetWidth;
      target.classList.add("jumped");
      return;
    }
    if (earlier.available && !earlier.loading) earlier.load();
  }, [jumpTo, opened.events.length, earlier.available, earlier.loading]);
  if (opened.events.length === 0) return <div className="notice-line">{words.noWorkYet}</div>;
  return (
    <>
      {earlier.available && (
        <button type="button" className="link brought-work-earlier" disabled={earlier.loading} onClick={() => earlier.load()}>
          {t.chat.timeline.showEarlier}
        </button>
      )}
      <TimelineOfEvents conversation={conversation} events={opened.events} agentName={name} onlyReads={false} />
    </>
  );
}
