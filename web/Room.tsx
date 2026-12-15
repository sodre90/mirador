import { flushSync } from "react-dom";
import { createContext, Fragment, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type ClipboardEvent, type CSSProperties, type Dispatch, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import type { ShownFile } from "../shared/shown-file.ts";
import { appPromptText, type AppDocumentState, type InstalledApp, type OpenApp } from "../shared/apps.ts";
import type { AskItem, CanvasItem, Conversation, HarnessId, Person, PluginCanvasItem, Profile, StoredEvent } from "../shared/model.ts";
import { personGoesBy } from "../shared/people.ts";
import { categoryChoices, chosenModel } from "../shared/config-options.ts";
import { mentionAt, withMention } from "../shared/mentions.ts";
import type { RoomApprovalAnswer } from "../shared/room-permissions.ts";
import { stillTagged, withTagAtCaret, type TaggablePerson } from "../shared/room-mentions.ts";
import { roomTagMenuGroups, type TagMenuAgent, type TagMenuGroupKind } from "../shared/room-tag-menu.ts";
import type { RoomQuestionVotes } from "../shared/room-votes.ts";
import { roomCanvasAuthorOf } from "../shared/room-canvas.ts";
import { DEFAULT_GIF_SEARCH_SETTING, roomGifCommand, type GifSearchSetting, type RoomGif } from "../shared/room-gifs.ts";
import {
  AGENT_TAGGED_TURNS_AFTER_A_PERSON,
  agentStandIn,
  approvesIn,
  broughtAgentName,
  broughtWorkspaceScope,
  canvasItemsOfAnswers,
  editableBy,
  eventsAnswering,
  firstReachingTheAgent,
  isHumanThread,
  isRoomRole,
  isRoomSystemEvent,
  messagesOfThread,
  quotedInRoom,
  reachedAmong,
  ROOM_MESSAGE_MOST_CHARACTERS,
  roomMessageLength,
  roomMessageTextOrGif,
  roomOpenApps,
  roomThreadsSummary,
  shownCanvasItemsOfAnswer,
  shownInRoom,
  standsForNoTurn,
  statusDetailWithoutAgent,
  taskWaits,
  threadPromptSnippet,
  turnOnMessageBegunAt,
  workPending,
  writtenByAgent,
  type BroughtAgent,
  type Room,
  type RoomAgentBackground,
  type RoomAgentModel,
  type RoomApproval,
  type RoomAuthor,
  type RoomJoiner,
  type RoomMessage,
  type RoomMessageSentAlong,
  type RoomPresence,
  type RoomReaction,
  type RoomRole,
  type RoomTask,
  type RoomTaskApproval,
  type RoomThread,
  type RoomThreadSummary,
  type RoomTimeline,
  type RoomWriter,
  type WorkPending,
} from "../shared/rooms.ts";
import { threadItemsBetween, type BroughtAgentActivity, type BroughtAgentPhase, type RoomBroughtStep, type RoomWorkspaceApproval, type RoomWorkspaceCall } from "../shared/room-workspace.ts";
import { cutWithEllipsis } from "../shared/text-cut.ts";
import { readableToolTitle } from "../shared/tool-title.ts";
import { oneLine } from "../shared/written-text.ts";
import { roomSandbox, type HeldChange, type SandboxSetting, type SandboxSetup } from "../shared/sandbox.ts";
import type { NetworkQuestion } from "../shared/sandbox-network.ts";
import { placedBelowOnItsSide, useClosing, useKeptInWindow, usePlacedNearAnchor } from "./BarMenu.tsx";
import { CanvasPanel, CanvasShown, type WorkspaceApps } from "./Canvas.tsx";
import { agentMarks, JumpToLatest, MessageWriters, pendingPermissionNeeded, PersonAvatar, PersonName, RoomAgentAvatar, TimelineOfEvents, Timestamp, usePersonName, usePersonNames, useScrollAnchor, useTurnsReachedOfEvents } from "./Chat.tsx";
import { NetworkQuestionAnswers, NetworkQuestionWait, TurnsReachedOfTimeline, type SandboxOfConversation } from "./TurnNetworkLine.tsx";
import { placeText } from "./sandbox-connection-text.ts";
import { ComposerGrip } from "./ComposerGrip.tsx";
import { MessageImages, PastedImages, useRoomComposerImages } from "./ComposerImages.tsx";
import { useDraft, useDraftGif, useDraftTags } from "./drafts.ts";
import { useComposerHeightIn } from "./composer-height.ts";
import { connection, type ConnectionStatus } from "./connection.ts";
import { BroughtAgentName, HintedWhenCutShort } from "./cut-short.tsx";
import { useEarlierHistory } from "./earlier-history.ts";
import type { EditRequest } from "./edit-approval.ts";
import { FindBar, MatchesFind } from "./FindBar.tsx";
import { FormatBarToggle } from "./FormatBar.tsx";
import { enterSends, FormattedBox } from "./FormattedBox.tsx";
import { hints } from "./hints.ts";
import type { RoomSettingsTab } from "./i18n/en/rooms.ts";
import { formatNumber, t } from "./i18n/index.ts";
import { LayoutToggles } from "./LayoutToggles.tsx";
import { movedCaretToLineEdge } from "./line-edge-keys.ts";
import { LineIcon } from "./LineIcon.tsx";
import { askParentToOpenBroughtWork, onParentRoomJump, shownInAnotherMirador } from "./machine-place.ts";
import { MarkdownText, MentionsOfMessage, RoomCustomEmojisContext, RoomReferencesContext, SlackMessageText, type AgentTagRead, type MentionsRead, type RoomCustomEmojisProvided, type RoomReferencesProvided } from "./Markdown.tsx";
import { customEmojiNameInToken } from "../shared/emojis.ts";
import {
  buildRoomReferenceIndex,
  resolveRoomReference,
  threadForSeq,
  withReferenceAtCaret,
  type RoomReference,
  type RoomReferenceSuggestion,
} from "../shared/room-references.ts";
import { EmojiPicker } from "./EmojiPicker.tsx";
import { useEmojiShortcodeMenu } from "./EmojiShortcodeMenu.tsx";
import { useRoomReferenceMenu } from "./RoomReferenceMenu.tsx";
import { roomEmojiAddress } from "./room-emojis.ts";
import { useMessageBox } from "./message-box.ts";
import { imageFilesIn, imagesToPaste, roomImageAddress } from "./pasted-images.ts";
import { toolTitlesOfPlugins } from "./plugin-settings.ts";
import { useRoomFind, type ThreadTimelineHandle } from "./room-find.ts";
import { writersIn, writingLine, WritingSignals } from "./room-writing.ts";
import { shortcutKeys } from "./shortcuts.ts";
import { gifFilesIn, roomGifAddress, uploadRoomGif } from "./room-gifs.ts";
import { RoomGifPicker } from "./RoomGifPicker.tsx";
import { StartedFromInRoom } from "./SharedConversation.tsx";
import { ConversationWithSide } from "./SideChat.tsx";
import type { AppAction, OpenConversation, RoomTimelineWithCanvas, StartedFromOpen } from "./state.ts";
import { GroupedSuggestionList, suggestionAttributes, suggestionKey, usePickedSuggestion } from "./SuggestionList.tsx";
import { offeredAlready, RoomAgentModelChoice } from "./RoomAgents.tsx";
import { nameOf } from "./RoomAgentSetup.tsx";
import { HeldChangeCard } from "./Sandbox.tsx";
import { ImageFileChangedCard, type ImageFileOfSandbox } from "./SandboxImageFile.tsx";
import { roomLineWaitingForSandbox } from "./sandbox-setup-steps.ts";
import { JoinerAtTheDoor, RemovePerson, RoleSelect, WaitingToJoin } from "./RoomSettings.tsx";
import { RoomVote } from "./RoomVote.tsx";
import { broughtScopeLabel, BroughtThreadActivity, WorkspaceAccessApproval, WorkspaceAccessLine, WorkspaceActivityLine, WorkspaceActivityPanel, WorkspaceCallApproval, WorkspaceScopePill } from "./RoomWorkspace.tsx";
import { useSpellCheck } from "./spell-check.ts";
import { formatDuration, formatFullTime } from "./timestamps.ts";
import { useTypingAidAttributes } from "./typing-aids.ts";
import type { WorkspacePluginTab } from "./WorkspaceTabView.tsx";

const words = t.rooms;

interface RoomAgentShown {
  profileId: string;
  name: string;
  harness: HarnessId | undefined;
  /** Of an agent a person brought from their own Mirador: by whom, by the name they go by, and whether it is here. */
  brought: (BroughtAgent & { bringer: string }) | undefined;
  profile: Profile | undefined;
  conversation: Conversation | undefined;
  /** All saved room conversations for this agent in this room (including earlier ones if removed and re-added). */
  conversations?: Conversation[];
  /** The room message the agent's turn under way answers. */
  answering: string | null;
  /** Background jobs/tasks this agent is waiting on. */
  background?: RoomAgentBackground;
  /** Chosen for the agent in this room; only the owner is told. */
  model: RoomAgentModel;
}

type RoomAgentToTag = RoomAgentShown & { harness: HarnessId };

const isTaggable = (agent: RoomAgentShown): agent is RoomAgentToTag => agent.harness !== undefined;

const agentNames = (profileIds: string[], agentsById: Map<string, RoomAgentShown>) => profileIds.map((profileId) => agentsById.get(profileId)?.name ?? words.agentGone).join(", ");

/** Whether you only read the room: let in to read in a browser the share it was, you write, react and reply in nothing. */
const RoomReadsOnly = createContext(false);

function AuthorMark({ author, agentsById }: { author: RoomAuthor; agentsById: Map<string, RoomAgentShown> }) {
  if (!writtenByAgent(author)) return <PersonAvatar personId={author.personId} />;
  const agent = agentsById.get(author.profileId);
  return <RoomAgentAvatar ownerPersonId={agent?.brought?.personId ?? null} harness={agent?.harness} />;
}

function AuthorName({ author, agentsById }: { author: RoomAuthor; agentsById: Map<string, RoomAgentShown> }) {
  if (!writtenByAgent(author)) return <PersonName personId={author.personId} />;
  const agent = agentsById.get(author.profileId);
  if (agent?.brought) {
    return (
      <HintedWhenCutShort className="room-author-name" whole={agent.name}>
        <BroughtAgentName name={agent.brought.name} bringer={agent.brought.bringer} />
      </HintedWhenCutShort>
    );
  }
  return <span>{agent?.name ?? words.agentGone}</span>;
}

function answerEnding(message: RoomMessage) {
  if (message.ended === "stopped") return words.stopped;
  if (message.ended === "failed") return words.failed;
  if (message.ended === "declined") return words.declined;
  if (message.ended === "away") return words.away;
  if (message.ended === "refused") return words.refused;
  if (message.ended === "taken-out") return words.takenOut;
  return message.text || message.gif || message.imageIds?.length || !writtenByAgent(message.author) ? null : words.noAnswer;
}

const tagsYou = (message: RoomMessage, you: string | null) => message.mentions?.some(({ personId }) => personId === you) === true;

const writtenBy = (message: RoomMessage | undefined, you: string | null) => message !== undefined && !writtenByAgent(message.author) && message.author.personId === you;

/** Whether the whole entry stands out for you: it tags you, and is not merely an agent answering what you wrote, whose tag of you alone shows. */
const callsOnYou = (message: RoomMessage, answered: RoomMessage | undefined, you: string | null) => tagsYou(message, you) && !writtenBy(answered, you);

const agentTagsOf = (message: RoomMessage, agentsById: Map<string, RoomAgentShown>) =>
  message.tags.flatMap((agentId): AgentTagRead[] => {
    const agent = agentsById.get(agentId);
    return agent ? [{ agentId, written: agent.name, harness: agent.harness }] : [];
  });

/**
 * Whom the message tags and who reads it; the same object while the tagged agents keep their names and harnesses,
 * though the room's agents are worked out again on every update, so an agent's answer isn't parsed again each time.
 */
function useMentionsRead(message: RoomMessage, agentsById: Map<string, RoomAgentShown>, you: string | null): MentionsRead | null {
  const agents = agentTagsOf(message, agentsById);
  const agentsWritten = JSON.stringify(agents);
  return useMemo(() => (message.mentions || agents.length > 0 ? { mentions: message.mentions ?? [], agents, you } : null), [message.mentions, agentsWritten, you]);
}

const entryClasses = (message: RoomMessage, answered: RoomMessage | undefined, agentsById: Map<string, RoomAgentShown>, you: string | null, highlighted = false) => {
  const harness = writtenByAgent(message.author) ? (agentsById.get(message.author.profileId)?.harness ?? "gone") : null;
  return ["timeline-entry", "group-start", "room-entry", ...(harness ? ["written-by-agent", `agent-${harness}`] : []), ...(callsOnYou(message, answered, you) ? ["tags-you"] : []), ...(highlighted ? ["highlighted"] : [])].join(" ");
};

function RoomReactions({
  roomId,
  reactions,
  agentsById,
  you,
  onToggle,
  onOpenPicker,
}: {
  roomId: string;
  reactions: RoomReaction[];
  agentsById: Map<string, RoomAgentShown>;
  you: string | null;
  onToggle: (emoji: string) => void;
  onOpenPicker: (button: HTMLElement) => void;
}) {
  const roomEmojis = useContext(RoomCustomEmojisContext);
  const personIds = useMemo(
    () => [...new Set(reactions.flatMap(({ author }) => (writtenByAgent(author) ? [] : [author.personId])))],
    [reactions],
  );
  const personNamesList = usePersonNames(personIds);
  const nameByPersonId = useMemo(() => new Map(personIds.map((id, index) => [id, personNamesList[index] ?? ""])), [personIds, personNamesList]);

  const groups = useMemo(() => {
    const grouped = new Map<string, { emoji: string; count: number; reactedByYou: boolean; names: string[] }>();
    for (const reaction of reactions) {
      const existing = grouped.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, reactedByYou: false, names: [] };
      existing.count += 1;
      if (writtenByAgent(reaction.author)) {
        existing.names.push(agentsById.get(reaction.author.profileId)?.name ?? words.agentGone);
      } else {
        if (reaction.author.personId === you) {
          existing.reactedByYou = true;
          existing.names.push(t.emojis.you);
        } else {
          existing.names.push(nameByPersonId.get(reaction.author.personId) || words.nameless);
        }
      }
      grouped.set(reaction.emoji, existing);
    }
    return [...grouped.values()];
  }, [reactions, agentsById, you, nameByPersonId]);

  const readsOnly = useContext(RoomReadsOnly);
  return (
    <div className="room-reactions">
      {groups.map((group) => {
        const customName = customEmojiNameInToken(group.emoji);
        const custom = customName !== null ? roomEmojis?.byName.get(customName) : undefined;
        const tooltip = t.emojis.reactedBy(group.emoji, group.names.join(", "));
        return (
          <button
            key={group.emoji}
            type="button"
            className={`room-reaction${group.reactedByYou ? " reacted" : ""}`}
            aria-pressed={group.reactedByYou}
            aria-label={tooltip}
            data-hint={tooltip}
            data-reaction-emoji={group.emoji}
            disabled={readsOnly}
            onClick={() => onToggle(group.emoji)}
          >
            {custom ? (
              <img className="room-reaction-custom" src={roomEmojiAddress(roomId, custom.id)} alt={group.emoji} />
            ) : (
              <span className="room-reaction-glyph">{group.emoji}</span>
            )}
            <span className="room-reaction-count">{group.count}</span>
          </button>
        );
      })}
      {!readsOnly && (
        <button
          type="button"
          className="room-reaction room-reaction-add"
          aria-label={t.emojis.reactButtonLabel}
          aria-haspopup="dialog"
          data-hint={hints.roomReact}
          onClick={(event) => onOpenPicker(event.currentTarget)}
        >
          <LineIcon shape="smilePlus" />
        </button>
      )}
    </div>
  );
}

function useRoomReactionPicker(roomId: string, messageId: string) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  anchorRef.current = anchor;
  const pickerRef = useRef<HTMLDivElement>(null);
  const close = () => setAnchor(null);
  useClosing(anchor !== null, [anchorRef, pickerRef], close);
  usePlacedNearAnchor(pickerRef, anchor);
  const toggleFrom = (button: HTMLElement) => setAnchor((current) => (current === button ? null : button));
  const toggleReaction = (emoji: string) => {
    connection.send({ type: "room.react", roomId, messageId, emoji });
  };
  return { open: anchor !== null, pickerRef, close, toggleFrom, toggleReaction };
}

/** Reactions and share action under a thread agent reply drawn through TimelineOfEvents instead of RoomEntry. */
function RoomThreadAnswerActions({
  message,
  agentsById,
  you,
  onToggleShare,
}: {
  message: RoomMessage;
  agentsById: Map<string, RoomAgentShown>;
  you: string | null;
  onToggleShare?: () => void;
}) {
  const roomEmojis = useContext(RoomCustomEmojisContext);
  const readsOnly = useContext(RoomReadsOnly);
  const { open, pickerRef, close, toggleFrom, toggleReaction } = useRoomReactionPicker(message.roomId, message.id);
  const hasReactions = Boolean(message.reactions && message.reactions.length > 0);
  return (
    <div className="room-thread-share-row" data-room-message={message.id} data-room-seq={message.seq}>
      <div className="room-thread-answer-reactions">
        {hasReactions ? (
          <RoomReactions
            roomId={message.roomId}
            reactions={message.reactions!}
            agentsById={agentsById}
            you={you}
            onToggle={toggleReaction}
            onOpenPicker={toggleFrom}
          />
        ) : (
          !readsOnly && (
            <button
              type="button"
              className={`icon room-react-button${open ? " active" : ""}`}
              aria-label={t.emojis.reactButtonLabel}
              aria-haspopup="dialog"
              aria-expanded={open}
              data-hint={hints.roomReact}
              onClick={(event) => toggleFrom(event.currentTarget)}
            >
              <LineIcon shape="smilePlus" />
            </button>
          )
        )}
        {open && (
          <div ref={pickerRef} className="room-react-picker-anchor">
            <EmojiPicker
              roomId={message.roomId}
              customEmojis={roomEmojis?.list}
              canManageCustom={roomEmojis?.owns ?? false}
              showQuickBar
              onPick={(emoji) => {
                toggleReaction(emoji);
                close();
              }}
              onClose={close}
            />
          </div>
        )}
      </div>
      {onToggleShare && !readsOnly && (
        <button
          type="button"
          className={`link room-share-to-room${message.sharedInRoom ? " is-shared" : ""}`}
          aria-pressed={Boolean(message.sharedInRoom)}
          onClick={onToggleShare}
        >
          {message.sharedInRoom ? words.sharedToRoom : words.shareToRoom}
        </button>
      )}
    </div>
  );
}

function shareInRoom(roomId: string, messageId: string, shared: boolean) {
  connection.send({ type: "room.share-message", roomId, messageId, shared });
}

function editMessageIn(roomId: string, messageId: string, text: string) {
  connection.send({ type: "room.edit-message", roomId, messageId, text });
}

function RoomMessageEditor({
  message,
  onSave,
  onCancel,
}: {
  message: RoomMessage;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(message.text);
  const input = useRef<HTMLTextAreaElement>(null);
  const typingAidAttributes = useTypingAidAttributes();
  const { enabled: spellCheck } = useSpellCheck();
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
    element.scrollIntoView({ block: "nearest" });
  }, []);
  const length = roomMessageLength(draft);
  const tooLong = length > ROOM_MESSAGE_MOST_CHARACTERS;
  const hasAttachment = message.gif !== undefined || Boolean(message.imageIds && message.imageIds.length > 0);
  const canSave = (Boolean(draft.trim()) || hasAttachment) && !tooLong;
  const save = () => {
    if (!canSave) return;
    if (draft.trim() === message.text) {
      onCancel();
      return;
    }
    onSave(draft);
  };
  const onContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && enterSends(event)) {
      event.preventDefault();
      event.stopPropagation();
      save();
    }
  };
  return (
    <div className="room-message-editor" onKeyDown={onContainerKeyDown}>
      <textarea
        ref={input}
        className="room-edit-input"
        rows={Math.min(12, Math.max(2, draft.split("\n").length))}
        aria-label={words.editMessage}
        spellCheck={spellCheck}
        {...typingAidAttributes}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {tooLong && (
        <div className="notice-line room-message-too-long" role="alert">
          {words.messageTooLong(formatNumber(length), formatNumber(ROOM_MESSAGE_MOST_CHARACTERS))}
        </div>
      )}
      <div className="room-edit-actions">
        <span className="room-edit-hint">{words.editMessageHint}</span>
        <div className="room-edit-buttons">
          <button type="button" onClick={onCancel}>
            {words.cancel}
          </button>
          <button type="button" className="primary" disabled={!canSave} onClick={save}>
            {words.save}
          </button>
        </div>
      </div>
    </div>
  );
}

function RoomEntry({
  message,
  answered,
  quoted,
  agentsById,
  highlighted = false,
  editing = false,
  onInsertReference: insertReference,
  onJumpToMessage,
  onReplyInThread: replyInThread,
  onToggleShare: toggleShare,
  onStartEdit: startEdit,
  onSaveEdit,
  onCancelEdit,
  sharedFromThreadSeq,
  onOpenSharedThread,
  children,
}: {
  message: RoomMessage;
  /** The message it answers, where it is loaded. */
  answered: RoomMessage | undefined;
  quoted?: RoomMessage;
  agentsById: Map<string, RoomAgentShown>;
  highlighted?: boolean;
  editing?: boolean;
  onInsertReference?: (token: string) => void;
  onJumpToMessage?: (message: RoomMessage) => void;
  onReplyInThread?: () => void;
  onToggleShare?: () => void;
  onStartEdit?: () => void;
  onSaveEdit?: (text: string) => void;
  onCancelEdit?: () => void;
  sharedFromThreadSeq?: number;
  onOpenSharedThread?: () => void;
  children?: ReactNode;
}) {
  const ending = answerEnding(message);
  const byAgent = writtenByAgent(message.author);
  const broughtAuthor = writtenByAgent(message.author) ? agentsById.get(message.author.profileId)?.brought : undefined;
  const { you } = useContext(MessageWriters);
  const roomEmojis = useContext(RoomCustomEmojisContext);
  const readsOnly = useContext(RoomReadsOnly);
  const onInsertReference = readsOnly ? undefined : insertReference;
  const onReplyInThread = readsOnly ? undefined : replyInThread;
  const onToggleShare = readsOnly ? undefined : toggleShare;
  const onStartEdit = readsOnly ? undefined : startEdit;
  const isEditing = !readsOnly && editing && onSaveEdit !== undefined && onCancelEdit !== undefined;
  const { open: reacting, pickerRef: reactPicker, close: closeReacting, toggleFrom: toggleReactingFrom, toggleReaction } = useRoomReactionPicker(message.roomId, message.id);
  const mentionsRead = useMentionsRead(message, agentsById, you);
  return (
    <div className={`${entryClasses(message, answered, agentsById, you, highlighted)}${isEditing ? " is-editing" : ""}`} data-room-message={message.id} data-room-seq={message.seq}>
      <div className="gutter">
        <AuthorMark author={message.author} agentsById={agentsById} />
      </div>
      <div className="entry-body">
        <div className="author">
          <AuthorName author={message.author} agentsById={agentsById} />
          {message.fromPlugin && (
            <span className="room-role-label" data-hint={hints.pluginMessage}>
              {message.fromPlugin}
            </span>
          )}
          {broughtAuthor && <WorkspaceScopePill scope={broughtWorkspaceScope(broughtAuthor)} label={broughtScopeLabel(broughtAuthor)} />}
          {message.authorRole && <span className="room-role-label">{words.roles[message.authorRole]}</span>}
          <Timestamp at={message.at} />
          {message.editedAt !== undefined && (
            <span className="room-message-edited" data-hint={words.editedAt(formatFullTime(message.editedAt))}>
              {words.edited}
            </span>
          )}
          {onInsertReference ? (
            <button
              type="button"
              className="room-message-seq"
              data-room-seq-button={message.seq}
              aria-label={words.insertMessageReference(message.seq)}
              data-hint={words.insertMessageReferenceHint(message.seq)}
              onClick={() => onInsertReference(`#${message.seq}`)}
            >
              #{message.seq}
            </button>
          ) : (
            <span className="room-message-seq">#{message.seq}</span>
          )}
          {!readsOnly && (
            <button
              type="button"
              className={`icon room-react-button${reacting ? " active" : ""}`}
              aria-label={t.emojis.reactButtonLabel}
              aria-haspopup="dialog"
              aria-expanded={reacting}
              data-hint={hints.roomReact}
              onClick={(event) => toggleReactingFrom(event.currentTarget)}
            >
              <LineIcon shape="smilePlus" />
            </button>
          )}
          {onStartEdit && (
            <button
              type="button"
              className={`icon room-edit-button${isEditing ? " active" : ""}`}
              aria-label={words.editMessage}
              data-hint={hints.roomEditMessage}
              onClick={onStartEdit}
            >
              <LineIcon shape="pencil" />
            </button>
          )}
          {onToggleShare && (
            <button
              type="button"
              className={`link room-share-to-room${message.sharedInRoom ? " is-shared" : ""}`}
              aria-pressed={Boolean(message.sharedInRoom)}
              onClick={onToggleShare}
            >
              {message.sharedInRoom ? words.sharedToRoom : words.shareToRoom}
            </button>
          )}
        </div>
        {sharedFromThreadSeq !== undefined && onOpenSharedThread && (
          <button type="button" className="link room-shared-origin" onClick={onOpenSharedThread}>
            {words.sharedFromThread(sharedFromThreadSeq)}
          </button>
        )}
        {reacting && (
          <div ref={reactPicker} className="room-react-picker-anchor">
            <EmojiPicker
              roomId={message.roomId}
              customEmojis={roomEmojis?.list}
              canManageCustom={roomEmojis?.owns ?? false}
              showQuickBar
              onPick={(emoji) => {
                toggleReaction(emoji);
                closeReacting();
              }}
              onClose={closeReacting}
            />
          </div>
        )}
        {quoted &&
          (onJumpToMessage ? (
            <button
              type="button"
              className="room-quote room-quote-link"
              aria-label={words.jumpToMessage(quoted.seq)}
              data-hint={words.jumpToMessage(quoted.seq)}
              onClick={() => onJumpToMessage(quoted)}
            >
              <span className="room-quote-author">
                <AuthorName author={quoted.author} agentsById={agentsById} />
              </span>
              {quoted.authorRole && <span className="room-role-label">{words.roles[quoted.authorRole]}</span>}
              <span className="room-quote-seq">#{quoted.seq}</span>
              <span className="room-quote-text">{roomMessageTextOrGif(quoted)}</span>
            </button>
          ) : (
            <blockquote className="room-quote">
              <span className="room-quote-author">
                <AuthorName author={quoted.author} agentsById={agentsById} />
              </span>
              {quoted.authorRole && <span className="room-role-label">{words.roles[quoted.authorRole]}</span>}
              <span className="room-quote-seq">#{quoted.seq}</span>
              <span className="room-quote-text">{roomMessageTextOrGif(quoted)}</span>
            </blockquote>
          ))}
        {isEditing ? (
          <RoomMessageEditor key={message.id} message={message} onSave={onSaveEdit} onCancel={onCancelEdit} />
        ) : (
          message.text && (
            <MentionsOfMessage.Provider value={mentionsRead}>
              <div className={`message ${byAgent ? "agent" : "user"}`}>{byAgent ? <MarkdownText text={message.text} /> : <SlackMessageText text={message.text} />}</div>
            </MentionsOfMessage.Provider>
          )
        )}
        {message.imageIds && message.imageIds.length > 0 && (
          <MessageImages imageIds={message.imageIds} srcOf={(imageId) => roomImageAddress(message.roomId, imageId)} />
        )}
        {message.gif && (
          <figure className="room-gif">
            <img
              src={roomGifAddress(message.roomId, message.gif.id)}
              alt={message.gif.title || words.gifs.gif}
              title={message.gif.title || undefined}
              width={message.gif.width}
              height={message.gif.height}
              loading="lazy"
            />
          </figure>
        )}
        {ending && <div className="notice-line">{ending}</div>}
        {byAgent && message.tags.length > 0 && <div className="room-tags-line">{words.tagged(agentNames(message.tags, agentsById))}</div>}
        {message.tagsDropped && <div className="notice-line room-tags-dropped">{words.tagsDropped(agentNames(message.tagsDropped, agentsById), AGENT_TAGGED_TURNS_AFTER_A_PERSON)}</div>}
        {message.reactions && message.reactions.length > 0 && (
          <RoomReactions
            roomId={message.roomId}
            reactions={message.reactions}
            agentsById={agentsById}
            you={you}
            onToggle={toggleReaction}
            onOpenPicker={toggleReactingFrom}
          />
        )}
        {children}
        {onReplyInThread && !isEditing && (
          <button type="button" className="link room-reply-in-thread" onClick={onReplyInThread}>
            {words.replyInThread}
          </button>
        )}
      </div>
    </div>
  );
}

function WorkspaceDecisionEntry({ message, agentsById, highlighted = false }: { message: RoomMessage; agentsById: Map<string, RoomAgentShown>; highlighted?: boolean }) {
  const event = message.workspaceEvent!;
  const personName = usePersonName(writtenByAgent(message.author) ? null : message.author.personId);
  const agentName = agentsById.get(event.agentId)?.name ?? event.agentName;
  return (
    <div className={`timeline-entry group-start room-event-entry${highlighted ? " highlighted" : ""}`} data-room-message={message.id} data-room-seq={message.seq} data-workspace-decision={event.decision}>
      <div className="gutter">
        <span className="room-event-mark" aria-hidden="true">
          <LineIcon shape="home" />
        </span>
      </div>
      <div className="entry-body room-event-body">
        <span className="room-event-text">{words.workspaceDecision[event.decision](personName, agentName)}</span>
        <Timestamp at={message.at} />
      </div>
    </div>
  );
}

function AgentEventEntry({ message, highlighted = false }: { message: RoomMessage; highlighted?: boolean }) {
  const event = message.agentEvent!;
  return (
    <div className={`timeline-entry group-start room-event-entry${highlighted ? " highlighted" : ""}`} data-room-message={message.id} data-room-seq={message.seq} data-agent-event={event.event}>
      <div className="gutter">
        <span className="room-event-mark" aria-hidden="true">
          {event.harness ? agentMarks[event.harness] : "—"}
        </span>
      </div>
      <div className="entry-body room-event-body">
        <span className="room-event-text">{words.agentRemoved(event.agentName)}</span>
        <Timestamp at={message.at} />
      </div>
    </div>
  );
}

/** Live-updating elapsed duration ("12 s", "2 min"), ticking once per second while an agent works. */
function ElapsedSince({ since, inline = false }: { since: number; inline?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - since);
  if (elapsed < 1_000) return null;
  return inline ? <span className="room-working-elapsed">{formatDuration(elapsed)}</span> : <div className="room-working-elapsed">{formatDuration(elapsed)}</div>;
}

const STOP_FORCE_GRACE_MS = 3_000;

type RoomStopStage = "idle" | "stopping" | "force";

interface RoomStopControl {
  agentName: string;
  stage: RoomStopStage;
  canForce: boolean;
  onStop: () => void;
}

/** Tracks per-agent stop/force-stop progress across every Stop button in the room so they stay in sync. */
function useRoomAgentStops(room: Room, agents: RoomAgentShown[], agentsById: Map<string, RoomAgentShown>, owns: boolean, you: string | null) {
  const [stages, setStages] = useState<Partial<Record<string, Exclude<RoomStopStage, "idle">>>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const clearAgent = (profileId: string) => {
    const timer = timers.current.get(profileId);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(profileId);
    }
    setStages((current) => {
      if (!(profileId in current)) return current;
      const next = { ...current };
      delete next[profileId];
      return next;
    });
  };
  useEffect(() => {
    return () => {
      timers.current.forEach((timer) => clearTimeout(timer));
      timers.current.clear();
    };
  }, [room.id]);
  useEffect(() => {
    const answeringIds = new Set(agents.filter((agent) => agent.answering !== null).map((agent) => agent.profileId));
    for (const profileId of Object.keys(stages)) {
      if (!answeringIds.has(profileId)) clearAgent(profileId);
    }
  }, [agents, stages]);
  const stopFor = (agent: RoomAgentShown | undefined): RoomStopControl | undefined => {
    if (!agent || agent.answering === null) return undefined;
    const allowed = owns || (you !== null && (approvesIn(room, you) || agent.brought?.personId === you));
    if (!allowed) return undefined;
    const canForce = owns && !agent.brought;
    const stage: RoomStopStage = stages[agent.profileId] ?? "idle";
    const onStop = () => {
      if (stage === "idle") {
        connection.send({ type: "room.stop-agent", roomId: room.id, profileId: agent.profileId });
        setStages((current) => ({ ...current, [agent.profileId]: "stopping" }));
        const existing = timers.current.get(agent.profileId);
        if (existing !== undefined) clearTimeout(existing);
        timers.current.set(
          agent.profileId,
          setTimeout(() => {
            timers.current.delete(agent.profileId);
            if (canForce) {
              setStages((current) => (current[agent.profileId] === "stopping" ? { ...current, [agent.profileId]: "force" } : current));
            } else {
              clearAgent(agent.profileId);
            }
          }, STOP_FORCE_GRACE_MS),
        );
        return;
      }
      if (!canForce) return;
      const existing = timers.current.get(agent.profileId);
      if (existing !== undefined) {
        clearTimeout(existing);
        timers.current.delete(agent.profileId);
      }
      connection.send({ type: "room.stop-agent", roomId: room.id, profileId: agent.profileId, force: true });
      setStages((current) => ({ ...current, [agent.profileId]: "force" }));
    };
    return { agentName: agent.name, stage, canForce, onStop };
  };
  const stopForWork = (work: WorkUnderWayItem | null | undefined): RoomStopControl | undefined => {
    if (!work || work.background !== undefined) return undefined;
    const agent = agentsById.get(work.profileId);
    if (!agent || agent.answering !== work.message.id) return undefined;
    return stopFor(agent);
  };
  return { stopFor, stopForWork };
}

function RoomStopButton({ control }: { control: RoomStopControl }) {
  const { agentName, stage, canForce, onStop } = control;
  const label = stage === "idle" ? t.chat.composer.stop : stage === "stopping" ? t.chat.composer.stopping : t.chat.composer.forceStop;
  const ariaLabel = stage === "force" ? words.agentCard.forceStopAgent(agentName) : words.agentCard.stopAgent(agentName);
  const hint = stage === "force" ? words.agentCard.forceStopAgentHint : words.agentCard.stopAgentHint;
  const disabled = stage === "stopping" && !canForce;
  return (
    <button
      type="button"
      className={`room-stop-button stop-${stage}`}
      aria-label={ariaLabel}
      data-hint={hint}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onStop();
      }}
    >
      {label}
    </button>
  );
}

function ThreadWorkingLine({ work, startedAt, stop }: { work: WorkUnderWayItem; startedAt?: number | null; stop?: RoomStopControl }) {
  const since = startedAt ?? work.startedAt;
  const queued = !work.active && !work.waiting;
  return (
    <div className={`room-working-row${work.waiting ? " waiting" : ""}${queued ? " queued" : ""}`} data-waiting={work.waiting || undefined} data-queued={queued || undefined}>
      <div className={`working${work.waiting ? " waiting" : ""}${queued ? " queued" : ""}`}>{work.baseText}</div>
      {work.progress && work.text !== work.baseText && <div className="room-working-progress">{work.progress}</div>}
      {work.active && since !== null && <ElapsedSince since={since} />}
      {stop && <RoomStopButton control={stop} />}
    </div>
  );
}

function ThreadLink({
  text,
  active = false,
  waiting = false,
  waitingBackground = false,
  progress,
  startedAt = null,
  originSeq,
  onJumpToOrigin,
  taskSnippet,
  messageCount,
  isOpen = false,
  onOpen,
  onOpenWork,
  stop,
}: {
  text?: string;
  active?: boolean;
  waiting?: boolean;
  waitingBackground?: boolean;
  progress?: string | null;
  startedAt?: number | null;
  originSeq?: number;
  onJumpToOrigin?: () => void;
  taskSnippet?: string;
  messageCount?: number;
  isOpen?: boolean;
  onOpen: () => void;
  onOpenWork?: () => void;
  stop?: RoomStopControl;
}) {
  const highlighted = active || waitingBackground;
  const statusClass = active ? "room-working-status" : waitingBackground ? "room-working-status is-background" : undefined;
  return (
    <div className={`room-thread-line${highlighted ? " room-working-line" : ""}${waiting ? " is-waiting" : ""}${waitingBackground && !active ? " is-background" : ""}${isOpen ? " is-open" : ""}`}>
      {text && <span className={statusClass}>{text}</span>}
      {originSeq !== undefined && onJumpToOrigin && (
        <button
          type="button"
          className="room-working-origin"
          aria-label={words.jumpToMessage(originSeq)}
          data-hint={words.jumpToMessage(originSeq)}
          onClick={onJumpToOrigin}
        >
          {words.onMessage(originSeq)}
        </button>
      )}
      {progress && <div className="room-working-progress">{progress}</div>}
      {(active || waitingBackground) && startedAt !== null && <ElapsedSince since={startedAt} />}
      {taskSnippet && <div className="room-working-task">“{taskSnippet}”</div>}
      <button type="button" className="link" aria-pressed={isOpen || undefined} onClick={onOpen}>
        {words.openThread}
      </button>
      {messageCount !== undefined && messageCount > 0 && <div className="room-thread-count">{words.threadMessages(messageCount)}</div>}
      {onOpenWork && (
        <button type="button" className="link" onClick={onOpenWork}>
          {words.showInItsWork}
        </button>
      )}
      {stop && <RoomStopButton control={stop} />}
    </div>
  );
}

/** Shown directly under a message whose thread is actively running or waiting on background work once newer messages have arrived below it. */
function InlineActiveThread({ work, messageCount, isOpen, onOpen }: { work: WorkUnderWayItem; messageCount?: number; isOpen: boolean; onOpen: () => void }) {
  const isBackground = work.background !== undefined && !work.active;
  const detail = work.progress ?? statusDetailWithoutAgent(work.baseText, work.agentName);
  return (
    <button type="button" className={`room-inline-thread${work.waiting ? " is-waiting" : ""}${isBackground ? " is-background" : ""}${isOpen ? " is-open" : ""}`} aria-pressed={isOpen} onClick={onOpen}>
      {(work.active || isBackground) && <span className={`room-working-dot${work.waiting ? " waiting" : ""}${isBackground ? " is-background" : ""}`} aria-hidden="true" />}
      <span className="room-inline-thread-agent">{work.agentName}</span>
      <span className="room-inline-thread-detail">{detail}</span>
      {(work.active || isBackground) && work.startedAt !== null && <ElapsedSince since={work.startedAt} inline />}
      {messageCount !== undefined && messageCount > 0 && <span className="room-inline-thread-count">{words.threadMessages(messageCount)}</span>}
      <span className="room-inline-thread-action">{isOpen ? words.threadOpen : words.openThread}</span>
    </button>
  );
}

/** Compact summary card shown under a thread root in the main room timeline so replies stay inside their thread. */
function RoomThreadSummaryCard({
  thread,
  latest,
  agentsById,
  messageCount,
  isOpen,
  onOpen,
  onOpenWork,
}: {
  thread: RoomThread;
  latest: RoomMessage | undefined;
  agentsById: Map<string, RoomAgentShown>;
  messageCount: number;
  isOpen: boolean;
  onOpen: () => void;
  onOpenWork?: () => void;
}) {
  const human = isHumanThread(thread);
  const agent = thread.profileId !== null ? agentsById.get(thread.profileId) : undefined;
  const preview = latest
    ? cutWithEllipsis(oneLine(roomMessageTextOrGif(latest)) || answerEnding(latest) || "", 110)
    : "";
  const latestAuthor = latest ? <AuthorName author={latest.author} agentsById={agentsById} /> : null;
  const label = !human && agent ? agent.name : latestAuthor;
  return (
    <div className={`room-thread-summary${isOpen ? " is-open" : ""}`} data-thread-summary={thread.id}>
      <button type="button" className="room-thread-summary-main" aria-pressed={isOpen} onClick={onOpen}>
        <span className="room-thread-summary-mark" aria-hidden="true">
          {human ? <LineIcon shape="thread" /> : <AuthorMark author={{ profileId: thread.profileId! }} agentsById={agentsById} />}
        </span>
        {label && <span className="room-thread-summary-author">{label}</span>}
        {preview && <span className="room-thread-summary-preview">{preview}</span>}
        <span className="room-thread-count">{words.threadMessages(messageCount)}</span>
        <span className="room-thread-summary-action">{isOpen ? words.threadOpen : words.openThread}</span>
      </button>
      {onOpenWork && (
        <button type="button" className="link room-thread-summary-work" onClick={onOpenWork}>
          {words.showInItsWork}
        </button>
      )}
    </div>
  );
}

/** Side panel listing active and recent threads in the room, so ongoing threads stay easy to spot and open. */
function ThreadsPanel({
  summaries,
  underWayByThread,
  agentsById,
  canonicalSeqByThreadId,
  openThreadId,
  onOpenThread,
  onClose,
}: {
  summaries: RoomThreadSummary[];
  underWayByThread: Map<string, WorkUnderWayItem>;
  agentsById: Map<string, RoomAgentShown>;
  canonicalSeqByThreadId: ReadonlyMap<string, number>;
  openThreadId: string | null;
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
}) {
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };
  const active = summaries.filter(({ pending }) => pending !== undefined);
  const recent = summaries.filter(({ pending }) => pending === undefined);
  const renderSummary = (summary: RoomThreadSummary) => {
    const human = isHumanThread(summary.thread);
    const agent = summary.thread.profileId !== null ? agentsById.get(summary.thread.profileId) : undefined;
    const work = underWayByThread.get(summary.thread.id);
    const promptMessage = summary.pending?.message ?? summary.root;
    const stripTagOf = work?.agentName ?? (human ? undefined : (agent?.name ?? words.agentGone));
    const prompt = promptMessage ? threadPromptSnippet(promptMessage, stripTagOf, 90) : "";
    const isOpen = openThreadId === summary.thread.id;
    const isBackground = work?.background !== undefined && !work.active;
    const threadSeq = canonicalSeqByThreadId.get(summary.thread.id) ?? summary.root?.seq;
    return (
      <li key={summary.thread.id} className="room-threads-item">
        <button type="button" className={`room-threads-card${work?.active || isBackground ? " active" : ""}${isBackground ? " is-background" : ""}${isOpen ? " is-open" : ""}`} aria-current={isOpen ? "true" : undefined} onClick={() => onOpenThread(summary.thread.id)}>
          <div className="room-threads-card-head">
            {human ? (
              summary.root && <AuthorMark author={summary.root.author} agentsById={agentsById} />
            ) : (
              <AuthorMark author={{ profileId: summary.thread.profileId! }} agentsById={agentsById} />
            )}
            <span className="room-threads-card-agent">
              {human ? (summary.root ? <AuthorName author={summary.root.author} agentsById={agentsById} /> : words.humanThread) : (agent?.name ?? words.agentGone)}
            </span>
            {threadSeq !== undefined && <span className="room-message-seq">#{threadSeq}</span>}
            {(work?.active || isBackground) && <span className={`room-working-dot${isBackground ? " is-background" : ""}`} aria-hidden="true" />}
            {summary.lastAt > 0 && <Timestamp at={summary.lastAt} />}
          </div>
          {prompt && <div className="room-threads-card-prompt">{prompt}</div>}
          <div className="room-threads-card-meta">
            {work && <span className="room-threads-card-status">{work.progress ?? work.baseText}</span>}
            {work && summary.messageCount > 0 && <span aria-hidden="true">·</span>}
            {summary.messageCount > 0 && <span>{words.threadMessages(summary.messageCount)}</span>}
          </div>
        </button>
      </li>
    );
  };
  return (
    <aside className="side-chat room-threads-panel" aria-label={words.threads} onKeyDown={closeOnEscape}>
      <header className="side-chat-header">
        <div className="side-chat-heading">
          <h2>{words.threads}</h2>
        </div>
        <button type="button" className="icon" aria-label={words.closeThreads} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="timeline room-threads-timeline">
        {summaries.length === 0 ? (
          <div className="notice-line">{words.noThreadsYet}</div>
        ) : (
          <>
            {active.length > 0 && (
              <section className="room-threads-group" aria-label={words.activeThreads}>
                <h3 className="room-threads-group-title">{words.activeThreads}</h3>
                <ul className="room-threads-list">{active.map(renderSummary)}</ul>
              </section>
            )}
            {recent.length > 0 && (
              <section className="room-threads-group" aria-label={words.recentThreads}>
                <h3 className="room-threads-group-title">{words.recentThreads}</h3>
                <ul className="room-threads-list">{recent.map(renderSummary)}</ul>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/** A line under an answer whose turn put pages, plugin items or questions on the room's canvas, which opens the latest of them there. */
function CanvasLine({ items, onOpen }: { items: CanvasItem[]; onOpen: (itemId: string) => void }) {
  const shownPages = items.filter(({ kind }) => kind === "show" || kind === "plugin");
  const pages = shownPages.length;
  const questions = items.filter(({ kind }) => kind === "ask").length;
  const latest = items.toSorted((a, b) => b.createdAt - a.createdAt)[0]!;
  return (
    <div className="room-thread-line room-canvas-line">
      <span>{words.madeOnCanvas(pages, questions)}</span>
      {shownPages.length > 0 && (
        <span className="room-canvas-titles">
          {shownPages.map((page) => (
            <button key={page.id} type="button" className="room-canvas-title-chip" onClick={() => onOpen(page.id)}>
              {page.title}
            </button>
          ))}
        </span>
      )}
      <button type="button" className="link" onClick={() => onOpen(latest.id)}>
        {words.openOnCanvas}
      </button>
    </div>
  );
}

/** One the room's message box tags: an agent, which the message then reaches, or a person, who is only called by it. */
type Taggable = { agent: RoomAgentShown } | { person: TaggablePerson };

const nameToTag = (taggable: Taggable) => ("agent" in taggable ? taggable.agent.name : taggable.person.name);

const keyOfTaggable = (taggable: Taggable) => ("agent" in taggable ? `agent:${taggable.agent.profileId}` : `person:${taggable.person.personId}`);

function tagGroupLabel(group: TagMenuGroupKind) {
  switch (group.kind) {
    case "your-agents":
      return words.tagGroups.yourAgents;
    case "room-agents":
      return group.ownerName ? words.tagGroups.agentsOf(group.ownerName) : words.tagGroups.roomAgents;
    case "person-agents":
      return words.tagGroups.agentsOf(group.ownerName);
    case "people":
      return words.people;
  }
}

/**
 * The agents and people to tag for the @ being written where the caret is, grouped by owner and matching name
 * prefixes, name substrings, and owner names.
 */
function useTagMenu({
  agents,
  people,
  text,
  caret,
  take,
}: {
  agents: RoomAgentShown[];
  people: TaggablePerson[];
  text: string;
  caret: number;
  take: (taggable: Taggable) => void;
}) {
  const menuId = useId();
  const { people: roomPeople, ownerId, you } = useContext(MessageWriters);
  const query = agents.length > 0 || people.length > 0 ? (mentionAt(text, caret)?.query ?? null) : null;
  const ownerName = ownerId ? (roomPeople.find(({ id }) => id === ownerId)?.name.trim() || null) : null;
  const agentCandidates: TagMenuAgent<RoomAgentShown>[] = agents.map((agent) =>
    agent.brought
      ? {
          agent,
          name: agent.name,
          baseName: agent.brought.name,
          ownerId: agent.brought.personId,
          ownerName: agent.brought.bringer,
          isBrought: true,
          isYours: you !== null && agent.brought.personId === you,
        }
      : {
          agent,
          name: agent.name,
          baseName: agent.name,
          ownerId,
          ownerName,
          isBrought: false,
          isYours: you !== null && ownerId !== null && ownerId === you,
        },
  );
  const groups = query === null ? [] : roomTagMenuGroups(agentCandidates, people, query);
  const suggestionGroups = groups.map(({ key, group, items }) => ({
    key,
    label: tagGroupLabel(group),
    items: items.map((entry): Taggable => ("agent" in entry ? { agent: entry.agent.agent } : entry)),
  }));
  const offered = suggestionGroups.flatMap(({ items }) => items);
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const { pickedIndex, move } = usePickedSuggestion(offered.length, query);
  const open = offered.length > 0 && dismissedAt !== text;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const key = open ? suggestionKey(event) : null;
    if (!key) return false;
    if (key === "next") move(1);
    else if (key === "previous") move(-1);
    else if (key === "dismiss") setDismissedAt(text);
    else take(offered[pickedIndex]!);
    event.preventDefault();
    return true;
  };
  const menu = open ? (
    <GroupedSuggestionList id={menuId} label={words.tagMenu} className="mention-paths room-tags" groups={suggestionGroups} keyOf={keyOfTaggable} pickedIndex={pickedIndex} onPick={take}>
      {(each) => {
        if ("person" in each) {
          return (
            <span className="room-tag-option person">
              <span className="room-tag-main">
                <PersonAvatar personId={each.person.personId} />
                <span className="room-tag-name">@{each.person.name}</span>
              </span>
            </span>
          );
        }
        const { agent } = each;
        const away = agent.brought !== undefined && !agent.brought.here;
        return (
          <span className={`room-tag-option${away ? " away" : ""}`}>
            <span className="room-tag-main">
              <RoomAgentAvatar ownerPersonId={agent.brought?.personId ?? null} harness={agent.harness} />
              <span className="room-tag-name">
                {agent.brought ? <BroughtAgentName prefix="@" name={agent.brought.name} bringer={agent.brought.bringer} /> : `@${agent.name}`}
              </span>
            </span>
            <span className="room-tag-meta">
              {away && <span className="room-tag-away">{words.agentAway}</span>}
              {agent.brought ? (
                <WorkspaceScopePill scope={broughtWorkspaceScope(agent.brought)} label={broughtScopeLabel(agent.brought)} />
              ) : (
                <WorkspaceScopePill scope="room" label={words.workspaceScope.room} />
              )}
            </span>
          </span>
        );
      }}
    </GroupedSuggestionList>
  ) : null;
  return { onKeyDown, textareaAttributes: suggestionAttributes(menuId, open, pickedIndex), menu };
}

interface RoomComposerHandle {
  /** Tags the agent where the caret is and gives the composer the focus, to go on writing its task. */
  tag: (agent: RoomAgentShown) => void;
  /** Inserts a message or thread reference (such as `#118` or `thread #118`) where the caret is and focuses the box. */
  insertReference: (token: string) => void;
  /** Returns focus to the message box. */
  focus: () => void;
}

/** In the composer's place for one who only reads the room. */
function ReadsOnlyLine() {
  return (
    <p className="room-reads-only">
      <span className="badge shared-read-only" data-hint={t.shares.readOnlyHint}>
        {t.shares.readOnly}
      </span>
    </p>
  );
}

/**
 * A message box for the room or a thread, whose @ tags its agents and people;
 * the room's people see that you write in it while you do.
 */
function RoomComposer({
  roomId,
  draftKey,
  owns,
  gifSearch,
  placeholder,
  agents,
  people,
  referenceCandidates = [],
  onSend,
  onEditLast,
  onOpenGifSettings,
  tellWriting,
  ref,
}: {
  roomId: string;
  /** Where its unsent message is kept; give the box this as its `key` too, so it starts afresh with another one. */
  draftKey: string;
  owns: boolean;
  gifSearch: GifSearchSetting;
  placeholder: string;
  agents: RoomAgentShown[];
  people: TaggablePerson[];
  referenceCandidates?: readonly RoomReferenceSuggestion[];
  onSend: (text: string, tags: string[], gif?: RoomGif, imageIds?: string[]) => void;
  /** Called when ArrowUp is pressed in an empty composer; returns true if an editable message was opened. */
  onEditLast?: () => boolean;
  onOpenGifSettings?: () => void;
  tellWriting: (writing: boolean) => void;
  ref?: Ref<RoomComposerHandle>;
}) {
  const [text, setText] = useDraft(draftKey);
  const [caret, setCaret] = useState(text.length);
  const [tagged, setTagged] = useDraftTags(draftKey);
  const [pickerState, setPickerState] = useState<{ open: true; initialQuery: string } | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [pendingGif, setPendingGif] = useDraftGif(draftKey);
  const [uploadingGif, setUploadingGif] = useState(false);
  const [gifProblem, setGifProblem] = useState<string | null>(null);
  const [draggingGif, setDraggingGif] = useState(false);
  const roomEmojis = useContext(RoomCustomEmojisContext);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const messageArea = useRef<HTMLDivElement>(null);
  const composerHeight = useComposerHeightIn(messageArea, textarea);
  const gifButton = useRef<HTMLButtonElement>(null);
  const pickerContainer = useRef<HTMLDivElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const emojiPickerContainer = useRef<HTMLDivElement>(null);
  const messageBox = useMessageBox();
  const typingAidAttributes = useTypingAidAttributes();
  const { enabled: spellCheck } = useSpellCheck();
  const [writingSignals] = useState(() => new WritingSignals(tellWriting));
  useEffect(() => () => writingSignals.stopped(), []);
  useClosing(pickerState !== null, [gifButton, pickerContainer], () => setPickerState(null));
  useClosing(emojiPickerOpen, [emojiButton, emojiPickerContainer], () => setEmojiPickerOpen(false));
  const write = (next: { text: string; caret: number }, taggedAgent: RoomAgentShown | null) => {
    writingSignals.typed(next.text);
    flushSync(() => {
      setText(next.text);
      setCaret(next.caret);
    });
    if (taggedAgent) setTagged((already) => [...already.filter(({ profileId }) => profileId !== taggedAgent.profileId), { profileId: taggedAgent.profileId, name: taggedAgent.name }]);
    textarea.current?.focus();
    textarea.current?.setSelectionRange(next.caret, next.caret);
  };
  const take = (taken: Taggable) => write(withMention(text, caret, { path: nameToTag(taken), directory: false }), "agent" in taken ? taken.agent : null);
  useImperativeHandle(ref, () => ({
    tag: (agent) => write(withTagAtCaret(text, caret, agent.name), agent),
    insertReference: (token) => {
      const at = textarea.current?.selectionStart ?? caret;
      write(withReferenceAtCaret(text, at, token), null);
    },
    focus: () => textarea.current?.focus(),
  }));
  const tagMenu = useTagMenu({ agents, people, text, caret, take });
  const referenceMenu = useRoomReferenceMenu({
    text,
    caret,
    setText: (nextText) => {
      setText(nextText);
      writingSignals.typed(nextText);
    },
    setCaret,
    textarea,
    candidates: referenceCandidates,
  });
  const emojiMenu = useEmojiShortcodeMenu({
    text,
    caret,
    setText: (nextText) => {
      setText(nextText);
      writingSignals.typed(nextText);
    },
    setCaret,
    textarea,
    roomId,
    customEmojis: roomEmojis?.list,
  });
  const insertEmoji = (emoji: string) => {
    const start = textarea.current?.selectionStart ?? caret;
    const end = textarea.current?.selectionEnd ?? start;
    const nextText = text.slice(0, start) + emoji + text.slice(end);
    const nextCaret = start + emoji.length;
    setEmojiPickerOpen(false);
    write({ text: nextText, caret: nextCaret }, null);
  };
  const activeMenu = tagMenu.menu ? tagMenu : referenceMenu.menu ? referenceMenu : emojiMenu;
  const boxAttributes = { ...typingAidAttributes, spellCheck, ...activeMenu.textareaAttributes };
  const length = roomMessageLength(text);
  const tooLong = length > ROOM_MESSAGE_MOST_CHARACTERS;
  const typed = (value: string, caretAfter: number) => {
    setText(value);
    setCaret(caretAfter);
    writingSignals.typed(value);
  };
  const roomImages = useRoomComposerImages(roomId, draftKey, text, setText, textarea, (nextText, nextCaret) => {
    setCaret(nextCaret);
    writingSignals.typed(nextText);
  });
  const sendWithGif = (gif: RoomGif | undefined) => {
    const command = gif === undefined ? roomGifCommand(text) : null;
    if (command !== null) {
      setText("");
      setCaret(0);
      writingSignals.typed("");
      setGifProblem(null);
      setPickerState({ open: true, initialQuery: command.query });
      return;
    }
    const chosenGif = gif ?? pendingGif ?? undefined;
    const imageIds = roomImages.referenced.map(({ imageId }) => imageId);
    if ((!text.trim() && chosenGif === undefined && imageIds.length === 0) || tooLong || uploadingGif || roomImages.uploading) return;
    onSend(
      text,
      stillTagged(text, tagged, people, agents).map(({ profileId }) => profileId),
      chosenGif,
      imageIds.length > 0 ? imageIds : undefined,
    );
    writingSignals.sent();
    roomImages.clearAfterSending();
    setText("");
    setTagged([]);
    setPendingGif(null);
    setGifProblem(null);
    setPickerState(null);
  };
  const send = () => sendWithGif(undefined);
  const stageGifFile = async (file: File) => {
    if (uploadingGif) return;
    setUploadingGif(true);
    setGifProblem(null);
    try {
      const uploaded = await uploadRoomGif(roomId, file);
      setPendingGif(uploaded);
      textarea.current?.focus();
    } catch (error) {
      setGifProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setUploadingGif(false);
    }
  };
  const handleImageTransfer = (transfer: DataTransfer | null, clipboardText: string | null): boolean => {
    const rawImages = imageFilesIn(transfer);
    const rawGifs = gifFilesIn(transfer);
    const images = clipboardText === null ? rawImages : imagesToPaste(clipboardText, rawImages);
    const gifs = clipboardText === null ? rawGifs : imagesToPaste(clipboardText, rawGifs);
    const nonGifImages = images.filter((file) => !gifs.includes(file));
    if (gifs.length === 1 && nonGifImages.length === 0) {
      void stageGifFile(gifs[0]!);
      return true;
    }
    const toAttach = images.length > 0 ? images : gifs;
    if (toAttach.length === 0) return false;
    roomImages.attach(toAttach);
    return true;
  };
  const onPaste = (event: ClipboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (handleImageTransfer(event.clipboardData, event.clipboardData.getData("text/plain"))) {
      event.preventDefault();
    }
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDraggingGif(true);
  };
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingGif(false);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDraggingGif(false);
    if (!event.dataTransfer.types.includes("Files")) return;
    if (handleImageTransfer(event.dataTransfer, null)) {
      event.preventDefault();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (tagMenu.onKeyDown(event) || referenceMenu.onKeyDown(event) || emojiMenu.onKeyDown(event) || movedCaretToLineEdge(event.nativeEvent)) return;
    if (
      onEditLast &&
      event.key === "ArrowUp" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.nativeEvent.isComposing &&
      pickerState === null &&
      !emojiPickerOpen &&
      text === "" &&
      pendingGif === null &&
      roomImages.referenced.length === 0 &&
      !uploadingGif &&
      !roomImages.uploading
    ) {
      if (onEditLast()) {
        event.preventDefault();
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || !enterSends(event)) return;
    event.preventDefault();
    send();
  };
  const canSend = (Boolean(text.trim()) || pendingGif !== null || roomImages.referenced.length > 0) && !tooLong && !uploadingGif && !roomImages.uploading;
  return (
    <div ref={messageArea} className="composer-area room-composer">
      <ComposerGrip textarea={textarea} />
      {emojiPickerOpen && (
        <div ref={emojiPickerContainer} className="emoji-picker-anchor">
          <EmojiPicker
            roomId={roomId}
            customEmojis={roomEmojis?.list}
            canManageCustom={owns}
            onPick={insertEmoji}
            onClose={() => {
              setEmojiPickerOpen(false);
              textarea.current?.focus();
            }}
          />
        </div>
      )}
      {pickerState && (
        <div ref={pickerContainer} className="room-gif-picker-anchor">
          <RoomGifPicker
            roomId={roomId}
            owns={owns}
            gifSearch={gifSearch}
            initialQuery={pickerState.initialQuery}
            onPick={(gif) => sendWithGif(gif)}
            onOpenSettings={onOpenGifSettings}
            onClose={() => {
              setPickerState(null);
              textarea.current?.focus();
            }}
          />
        </div>
      )}
      {pendingGif && (
        <div className="room-gif-staged">
          <img src={roomGifAddress(roomId, pendingGif.id)} alt={pendingGif.title || words.gifs.gif} />
          <span className="room-gif-staged-title">{pendingGif.title || words.gifs.gif}</span>
          <button type="button" className="icon room-gif-staged-remove" aria-label={words.gifs.removeStaged} onClick={() => setPendingGif(null)}>
            ×
          </button>
        </div>
      )}
      <PastedImages
        attachments={roomImages.referenced}
        uploadingNumbers={roomImages.uploadingNumbers}
        srcOf={(imageId) => roomImageAddress(roomId, imageId)}
        onRemove={roomImages.detach}
      />
      {roomImages.problem && (
        <div className="composer-problem" role="alert">
          {roomImages.problem}
        </div>
      )}
      <div
        className={`composer${draggingGif ? " dragging-gif" : ""}`}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {activeMenu.menu}
        {messageBox === "formatted" ? (
          <FormattedBox
            text={text}
            facade={textarea}
            placeholder={placeholder}
            attributes={boxAttributes}
            style={composerHeight === null ? undefined : { minHeight: composerHeight }}
            onText={typed}
            onCaret={setCaret}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        ) : (
          <textarea
            ref={textarea}
            rows={Math.min(10, Math.max(2, text.split("\n").length))}
            style={composerHeight === null ? undefined : { minHeight: composerHeight }}
            {...boxAttributes}
            value={text}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => typed(event.target.value, event.target.selectionStart)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        )}
        <div className="composer-actions">
          {messageBox === "formatted" && <FormatBarToggle />}
          <button
            ref={emojiButton}
            type="button"
            className="icon emoji-button room-emoji-button"
            aria-label={t.emojis.buttonLabel}
            aria-haspopup="dialog"
            aria-expanded={emojiPickerOpen}
            data-hint={hints.emojiPicker}
            onClick={() => {
              setPickerState(null);
              setEmojiPickerOpen((open) => !open);
            }}
          >
            <LineIcon shape="smile" />
          </button>
          <button
            ref={gifButton}
            type="button"
            className="room-gif-button"
            aria-label={words.gifs.openPicker}
            aria-haspopup="dialog"
            aria-expanded={pickerState !== null}
            data-hint={hints.roomGifPicker}
            onClick={() => {
              setEmojiPickerOpen(false);
              setPickerState((current) => (current ? null : { open: true, initialQuery: "" }));
            }}
          >
            {words.gifs.button}
          </button>
          <button type="button" className="primary" disabled={!canSend} onClick={send}>
            {uploadingGif ? words.gifs.uploading : words.send}
          </button>
        </div>
      </div>
      {gifProblem && (
        <div className="notice-line room-gif-problem" role="alert">
          {gifProblem}
        </div>
      )}
      {tooLong && (
        <div className="notice-line room-message-too-long" role="alert">
          {words.messageTooLong(formatNumber(length), formatNumber(ROOM_MESSAGE_MOST_CHARACTERS))}
        </div>
      )}
    </div>
  );
}

const roomDraftKey = (roomId: string) => `room-${roomId}`;
const threadDraftKey = (roomId: string, threadId: string) => `${roomDraftKey(roomId)}-thread-${threadId}`;

const writeIn = (roomId: string, text: string, tags: string[], threadId: string | null, gif?: RoomGif, replyToMessageId?: string, imageIds?: string[]) =>
  connection.send({ type: "room.write", roomId, text, tags, threadId, ...(gif && { gif }), ...(replyToMessageId && { replyToMessageId }), ...(imageIds && imageIds.length > 0 && { imageIds }) });

const tellWritingIn = (roomId: string, threadId: string | null) => (writing: boolean) => connection.send({ type: "room.writing", roomId, threadId, writing });

/** Who of the others writes in the room itself, or in the thread, now. */
function WritingLine({ writing, threadId, you }: { writing: RoomWriter[]; threadId: string | null; you: string | null }) {
  const line = writingLine(usePersonNames(writersIn(writing, threadId, you)));
  return (
    <div className="room-writing" aria-live="polite">
      {line}
    </div>
  );
}

const approve = ({ roomId, profileId, request }: RoomApproval, answer: RoomApprovalAnswer) =>
  connection.send({ type: "room.approve", roomId, profileId, permissionId: request.permissionId, answer });

const answerTask = ({ roomId, messageId }: RoomTaskApproval, answer: "allow" | "deny") => connection.send({ type: "room.answer-task", roomId, messageId, answer });

/** A place a room agent's connection waits on in the room's sandbox for the owner, with the agent's name and the sandbox as the owner set it. */
interface NetworkAsked {
  question: NetworkQuestion;
  agentName: string;
  setting: SandboxSetting;
}

type WaitingForYou =
  | { kind: "request"; approval: RoomApproval; at: number }
  | { kind: "task"; task: RoomTaskApproval; at: number }
  | { kind: "workspace"; asked: RoomWorkspaceApproval; at: number }
  | { kind: "network"; asked: NetworkAsked; at: number };

/**
 * What waits for you in the room, oldest first: the agents' requests, the tasks people other than the owner gave them,
 * what agents people brought ask to do in the room's workspace, and the places the agents' connections wait on.
 */
const waitingInOrder = (approvals: RoomApproval[], tasks: RoomTaskApproval[], workspace: RoomWorkspaceApproval[], network: NetworkAsked[]): WaitingForYou[] =>
  [
    ...approvals.map((approval) => ({ kind: "request" as const, approval, at: approval.at })),
    ...tasks.map((task) => ({ kind: "task" as const, task, at: task.at })),
    ...workspace.map((asked) => ({ kind: "workspace" as const, asked, at: asked.at })),
    ...network.map((asked) => ({ kind: "network" as const, asked, at: asked.question.askedAt })),
  ].toSorted((a, b) => a.at - b.at);

/** What waits for you in the room, oldest first: the first with its answers, and how many wait in all. */
function ApprovalStrip({
  approvals,
  tasks = [],
  workspace,
  network = [],
  agentsById,
  you,
}: {
  approvals: RoomApproval[];
  tasks?: RoomTaskApproval[];
  workspace: RoomWorkspaceApproval[];
  network?: NetworkAsked[];
  agentsById: Map<string, RoomAgentShown>;
  you: string | null;
}) {
  const waiting = waitingInOrder(approvals, tasks, workspace, network);
  const first = waiting[0];
  if (!first) return null;
  const count = waiting.length > 1 && <span className="room-approval-count">{words.approvalPosition(waiting.length)}</span>;
  switch (first.kind) {
    case "task":
      return <TaskApproval key={first.task.messageId} task={first.task} agentsById={agentsById} count={count} />;
    case "request":
      return <RequestApproval approval={first.approval} agentsById={agentsById} you={you} count={count} />;
    case "network":
      return <NetworkApproval key={first.asked.question.id} asked={first.asked} count={count} />;
    case "workspace": {
      const { asked } = first;
      const agentName = agentNames([asked.agentId], agentsById);
      return asked.asks === "access" ? (
        <WorkspaceAccessApproval key={asked.agentId} asked={asked} agentName={agentName} count={count} />
      ) : (
        <WorkspaceCallApproval key={asked.callId} asked={asked} agentName={agentName} count={count} task={asked.task && <TaskOfApproval task={asked.task} you={you} />} />
      );
    }
  }
}

/**
 * A person's task that reaches no agent until you allow it: who gives it, in what role, through which agent they brought
 * if one, to which agents, all it says, and the room's other messages its agents would be sent with it.
 */
function TaskApproval({ task, agentsById, count }: { task: RoomTaskApproval; agentsById: Map<string, RoomAgentShown>; count: ReactNode }) {
  const personName = usePersonName(task.personId);
  const [wholeShown, setWholeShown] = useState(false);
  const role = words.authorRoles[task.role];
  const asked = agentNames(task.profileIds, agentsById);
  return (
    <section className="room-approvals room-task-approval" aria-label={words.approvalsWaiting} data-task-message-id={task.messageId}>
      <div className="room-approval-head">
        <span className="room-approval-asker">
          {task.byAgent === undefined ? words.taskFrom(personName, role, asked) : words.taskOnBehalfOf(agentNames([task.byAgent], agentsById), personName, role, asked)}
        </span>
        {count}
      </div>
      <div className={`room-approval-task-text${wholeShown ? " whole" : ""}`}>{task.text}</div>
      <div className="room-approval-task-size">
        <span className="room-approval-task-lines">{words.taskLines(task.text.split("\n").length)}</span>
        <button type="button" className="link" aria-expanded={wholeShown} onClick={() => setWholeShown(!wholeShown)}>
          {wholeShown ? words.showLessOfTask : words.showWholeTask}
        </button>
      </div>
      {task.sentAlong.length > 0 && <MessagesSentAlong messages={task.sentAlong} agentsById={agentsById} />}
      <div className="permission-options">
        <button type="button" className="option-allow_once" onClick={() => answerTask(task, "allow")}>
          {words.allow}
        </button>
        <button type="button" onClick={() => answerTask(task, "deny")}>
          {words.deny}
        </button>
      </div>
    </section>
  );
}

function MessagesSentAlong({ messages, agentsById }: { messages: RoomMessageSentAlong[]; agentsById: Map<string, RoomAgentShown> }) {
  const [listed, setListed] = useState(false);
  return (
    <div className="room-approval-sent-along">
      <div>
        <span>{words.sentAlong(messages.length)}</span>{" "}
        <button type="button" className="link" aria-expanded={listed} onClick={() => setListed(!listed)}>
          {listed ? words.hideSentAlong : words.showSentAlong}
        </button>
      </div>
      {listed && (
        <ol className="room-approval-sent-along-list">
          {messages.map(({ messageId, author, role, text }) => (
            <li key={messageId} data-room-message={messageId}>
              <span className="room-approval-sent-along-author">
                <AuthorName author={author} agentsById={agentsById} />
              </span>
              <span className="room-role-label">{words.authorRoles[role]}</span>
              <div className="room-approval-sent-along-text">{text}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Whose task the agent asks for it on, so the approver judges the two together. */
function TaskOfApproval({ task, you }: { task: RoomTask; you: string | null }) {
  const personName = usePersonName(task.personId);
  return <div className="room-approval-task">{task.personId === you ? words.yourTask(task.text) : words.approvalTask(personName, words.authorRoles[task.role], task.text)}</div>;
}

function RequestApproval({ approval: first, agentsById, you, count }: { approval: RoomApproval; agentsById: Map<string, RoomAgentShown>; you: string | null; count: ReactNode }) {
  const detail = first.request.command ?? first.file;
  return (
    <section className="room-approvals" aria-label={words.approvalsWaiting} data-permission-id={first.request.permissionId}>
      <div className="room-approval-head">
        <span className="room-approval-asker">{words.asks(agentsById.get(first.profileId)?.name ?? words.agentGone)}</span>
        <span className="room-approval-subject">{pendingPermissionNeeded(first.request)}</span>
        {count}
      </div>
      {detail && <code className="room-approval-detail">{detail}</code>}
      {first.outsideWorkspace && <div className="room-approval-outside">{words.outsideWorkspace}</div>}
      {first.task && <TaskOfApproval task={first.task} you={you} />}
      <div className="permission-options">
        <button type="button" className="option-allow_once" onClick={() => approve(first, "allow")}>
          {words.allow}
        </button>
        <button type="button" data-hint={hints.roomAllowForTask} onClick={() => approve(first, "allow-for-task")}>
          {words.allowForTask}
        </button>
        <button type="button" onClick={() => approve(first, "deny")}>
          {words.deny}
        </button>
      </div>
    </section>
  );
}

/** The agent whose connection waits on the place: one brought into the room by its own VM, else the room's agent whose conversation asked. */
function networkAskerName({ conversationId, broughtAgent }: NetworkQuestion, room: Room, agentsById: Map<string, RoomAgentShown>) {
  const profileId = broughtAgent ?? room.agents.find((agent) => agent.conversationId === conversationId)?.profileId;
  return (profileId === undefined ? undefined : agentsById.get(profileId)?.name) ?? words.agentGone;
}

/** A place an agent's connection waits on in the room's sandbox, how long it still waits, and the owner's Allow and Refuse. */
function NetworkApproval({ asked: { question, agentName, setting }, count }: { asked: NetworkAsked; count: ReactNode }) {
  return (
    <section className="room-approvals room-network-approval" aria-label={words.approvalsWaiting} data-question-id={question.id}>
      <div className="room-approval-head">
        <span className="room-approval-asker">{words.sandbox.network.activity.question.agentWants(agentName)}</span>
        {count}
      </div>
      <code className="room-approval-detail">{placeText(question)}</code>
      <NetworkQuestionWait heldUntil={question.heldUntil} />
      <div className="permission-options">
        <NetworkQuestionAnswers setting={setting} question={question} />
      </div>
    </section>
  );
}

const NO_EVENTS: StoredEvent[] = [];

const callsWaiting = (workspace: RoomWorkspaceApproval[]) => workspace.flatMap((asked) => (asked.asks === "call" ? [asked] : []));

const threadAgentKey = (threadId: string, profileId: string) => `${threadId}\n${profileId}`;

/** The (thread, agent) pairs waiting for an approver, for a request or to do something in the room's workspace. */
const threadsWaiting = (approvals: RoomApproval[], workspace: RoomWorkspaceApproval[]) =>
  new Set([
    ...approvals.flatMap(({ threadId, profileId }) => (threadId ? [threadAgentKey(threadId, profileId)] : [])),
    ...callsWaiting(workspace).map(({ threadId, agentId }) => threadAgentKey(threadId, agentId)),
  ]);

const isAnswerOfAgent = (message: RoomMessage, profileId: string) => writtenByAgent(message.author) && message.author.profileId === profileId;

/** What an agent someone brought did in the room's workspace during the turn that produced `answer`. */
function workspaceCallsOfAnswer(timeline: RoomTimelineWithCanvas, answer: RoomMessage): RoomWorkspaceCall[] {
  if (answer.answers === undefined || !answer.threadId || !writtenByAgent(answer.author)) return [];
  const thread = timeline.threads.find(({ id }) => id === answer.threadId);
  if (!thread) return [];
  const authorId = answer.author.profileId;
  const callsInThread = timeline.workspaceCalls.filter(({ threadId, agentId }) => threadId === thread.id && agentId === authorId);
  if (callsInThread.length === 0) return [];
  const threadMessages = messagesOfThread(timeline, thread);
  const index = threadMessages.findIndex(({ id }) => id === answer.id);
  if (index <= 0) return [];
  const previous = threadMessages.slice(0, index).findLast((message) => message.id === answer.answers || isAnswerOfAgent(message, authorId)) ?? threadMessages[index - 1]!;
  return threadItemsBetween(callsInThread, { at: previous.at, byThisAgent: isAnswerOfAgent(previous, authorId) }, { at: answer.at, byThisAgent: true });
}

/** A guest writes in the room, but tags none of its agents and follows up in none of their threads; the owner is no guest anywhere. */
const isGuestIn = (room: Room, you: string | null) => room.people.some(({ personId, role }) => personId === you && role === "guest");

function scrollToRoomNode(container: HTMLElement, node: HTMLElement, unpin: () => void) {
  const containerRect = container.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const targetTop = Math.max(0, Math.min(maxScroll, nodeRect.top - containerRect.top + container.scrollTop - (container.clientHeight - nodeRect.height) / 2));
  if (container.scrollHeight - targetTop - container.clientHeight >= 40) unpin();
  node.scrollIntoView({ behavior: "smooth", block: "center" });
}

function ThreadColumn({
  thread,
  threadSeq,
  timeline,
  pending,
  agent,
  threadConversations,
  agentsById,
  agentsToTag,
  waitedIn,
  waitingForYou,
  workspaceCalls,
  sandboxSetup,
  broughtSteps,
  broughtActivities,
  workspaceWaitingForYou,
  answersWorkspace,
  you,
  owns,
  gifSearch,
  onOpenGifSettings,
  followsUp,
  onlyReads,
  peopleToTag,
  referenceCandidates,
  writing,
  inSandbox,
  sandbox,
  jumpMessageTarget,
  onJumpHandled,
  highlightedMessageId,
  onInsertRoomReference,
  onJumpToMessage,
  stopForWork,
  onRegisterTimeline,
  onClose,
}: {
  thread: RoomThread;
  threadSeq: number | null;
  timeline: RoomTimeline;
  pending: WorkPending[];
  agent: RoomAgentShown | null;
  threadConversations: OpenConversation[];
  agentsById: Map<string, RoomAgentShown>;
  agentsToTag: RoomAgentToTag[];
  /** The threads in which an agent waits for an approver. */
  waitedIn: Set<string>;
  waitingForYou: RoomApproval[];
  workspaceCalls: RoomWorkspaceCall[];
  sandboxSetup: SandboxSetup;
  broughtSteps: RoomBroughtStep[];
  broughtActivities: BroughtAgentActivity[];
  workspaceWaitingForYou: RoomWorkspaceApproval[];
  /** You let agents people brought into the room's workspace, and take that away. */
  answersWorkspace: boolean;
  you: string | null;
  owns: boolean;
  gifSearch: GifSearchSetting;
  onOpenGifSettings?: () => void;
  followsUp: boolean;
  /** Someone other than the machine's owner reads the agent's work there, and acts on none of it. */
  onlyReads: boolean;
  peopleToTag: TaggablePerson[];
  referenceCandidates: readonly RoomReferenceSuggestion[];
  writing: RoomWriter[];
  inSandbox: boolean;
  /** The room's sandbox, where the agent's turns in it are shown with what they reached, to its owner. */
  sandbox: SandboxOfConversation | null;
  jumpMessageTarget: { messageId: string; nonce: number } | null;
  onJumpHandled: (nonce: number) => void;
  highlightedMessageId: string | null;
  onInsertRoomReference: (token: string) => void;
  onJumpToMessage: (message: RoomMessage) => void;
  stopForWork: (work: WorkUnderWayItem | null | undefined) => RoomStopControl | undefined;
  onRegisterTimeline?: (handle: ThreadTimelineHandle | null) => void;
  onClose: () => void;
}) {
  const shownHere = messagesOfThread(timeline, thread);
  const openedByConversation = useMemo(() => new Map(threadConversations.map((open) => [open.conversationId, open])), [threadConversations]);
  const openedForAgent = (profileId: string, messageId?: string): { opened: OpenConversation; conversation: Conversation } | undefined => {
    const info = agentsById.get(profileId);
    const candidates = info?.conversations ?? (info?.conversation ? [info.conversation] : []);
    if (messageId !== undefined) {
      for (const conversation of candidates) {
        const openedCandidate = openedByConversation.get(conversation.id);
        if (openedCandidate?.loaded && reachedAmong(openedCandidate.events, messageId)) {
          return { opened: openedCandidate, conversation };
        }
      }
    }
    const primary = info?.conversation;
    const openedPrimary = primary ? openedByConversation.get(primary.id) : undefined;
    return primary && openedPrimary?.loaded ? { opened: openedPrimary, conversation: primary } : undefined;
  };
  const displayAgent = agent ?? (thread.profileId !== null ? agentsById.get(thread.profileId) : undefined);
  const opened = displayAgent ? openedForAgent(displayAgent.profileId, thread.messageId)?.opened : undefined;
  const reached = useTurnsReachedOfEvents(sandbox && opened ? opened.events : NO_EVENTS, sandbox, agent?.conversation?.id ?? "");
  const messagesById = useMemo(() => new Map(timeline.messages.map((message) => [message.id, message])), [timeline.messages]);
  const firstReached = agent ? firstReachingTheAgent(timeline, thread, agent.answering) : undefined;
  const workHere = workUnderWay(pending, agentsById, waitedIn, workspaceCalls, broughtSteps, broughtActivities, sandboxSetup).filter((work) => work.thread.id === thread.id);
  const workByTurn = new Map(workHere.map((work) => [`${work.message.id}:${work.profileId}`, work]));
  const renderedWorkKeys = new Set<string>();
  const activeWork = workHere.find((work) => work.active || work.waiting) ?? null;
  const activeStop = stopForWork(activeWork) ?? workHere.map(stopForWork).find((control): control is RoomStopControl => control !== undefined);
  const startedAtFor = (work: WorkUnderWayItem) => {
    const openedWork = openedForAgent(work.profileId, work.message.id)?.opened;
    return openedWork ? (turnOnMessageBegunAt(openedWork.events, work.message.id) ?? work.startedAt) : work.startedAt;
  };
  const callsHere = workspaceCalls.filter(({ threadId }) => threadId === thread.id);
  const stepsHere = broughtSteps.filter(({ threadId }) => threadId === thread.id);
  const access = agent?.brought?.workspace;
  const { ref: threadTimeline, onScroll, rememberPlace, unpin, jumpToLatest } = useScrollAnchor();
  const rememberThreadPlace = useRef(rememberPlace);
  rememberThreadPlace.current = rememberPlace;
  useLayoutEffect(() => {
    onRegisterTimeline?.({ threadId: thread.id, element: threadTimeline.current, rememberPlace: () => rememberThreadPlace.current() });
    return () => onRegisterTimeline?.(null);
  }, [thread.id, onRegisterTimeline]);
  const threadComposer = useRef<RoomComposerHandle>(null);
  const readsOnly = useContext(RoomReadsOnly);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  useEffect(() => setEditingMessageId(null), [thread.id]);
  const editLastInThread = () => {
    const last = shownHere.findLast((message) => editableBy(message, you));
    if (!last) return false;
    setEditingMessageId(last.id);
    return true;
  };
  const finishThreadEdit = () => {
    setEditingMessageId(null);
    requestAnimationFrame(() => threadComposer.current?.focus());
  };
  const insertInThreadOrRoom = (token: string) => {
    if (followsUp && threadComposer.current) threadComposer.current.insertReference(token);
    else onInsertRoomReference(token);
  };
  useEffect(() => {
    if (!jumpMessageTarget) return;
    const { messageId, nonce } = jumpMessageTarget;
    const frame = requestAnimationFrame(() => {
      const container = threadTimeline.current;
      if (!container) return;
      const target = messagesById.get(messageId);
      const candidates = [messageId, target?.answers, thread.messageId].filter((id): id is string => Boolean(id));
      for (const id of candidates) {
        const node = container.querySelector(`[data-room-message="${CSS.escape(id)}"]`);
        if (node instanceof HTMLElement) {
          scrollToRoomNode(container, node, unpin);
          break;
        }
      }
      onJumpHandled(nonce);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpMessageTarget?.nonce, jumpMessageTarget?.messageId]);
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };
  const [threadPrefix = "", threadSuffix = ""] = words.thread("\0").split("\0");
  const activeWorkStartedAt = activeWork ? startedAtFor(activeWork) : null;
  const nextMessageForAgent = (afterIndex: number, profileId: string) =>
    shownHere
      .slice(afterIndex + 1)
      .find((other) => isAnswerOfAgent(other, profileId) || other.tags.includes(profileId));
  const renderAskedAgents = (message: RoomMessage, index: number, askedAgents: string[]) =>
    askedAgents.map((profileId) => {
      const target = agentsById.get(profileId);
      const workForTurn = workByTurn.get(`${message.id}:${profileId}`);
      if (workForTurn) renderedWorkKeys.add(workForTurn.key);
      if (target?.conversation) {
        const matched = openedForAgent(profileId, message.id);
        const ownAnswer = shownHere.find(
          (entry) => entry.answers === message.id && writtenByAgent(entry.author) && entry.author.profileId === profileId && !standsForNoTurn(entry),
        );
        const answeredHere = ownAnswer && matched && reachedAmong(matched.opened.events, message.id) ? ownAnswer : null;
        return (
          <Fragment key={`${message.id}-${profileId}`}>
            {matched && (
              <TurnsReachedOfTimeline.Provider value={profileId === agent?.profileId ? reached : null}>
                <TimelineOfEvents
                  conversation={matched.conversation}
                  events={eventsAnswering(matched.opened.events, message.id)}
                  agentName={target.name}
                  onlyReads={onlyReads}
                  turnBegunBefore={turnOnMessageBegunAt(matched.opened.events, message.id)}
                  inSandbox={inSandbox}
                  profileSandboxSignedIn={Boolean(target.profile?.sandboxSignedIn)}
                  roomAnswerId={answeredHere?.id}
                  roomPendingTurn={!ownAnswer && reachedAmong(matched.opened.events, message.id) ? `${message.id}:${profileId}` : undefined}
                />
              </TurnsReachedOfTimeline.Provider>
            )}
            {answeredHere && (
              <RoomThreadAnswerActions
                message={answeredHere}
                agentsById={agentsById}
                you={you}
                onToggleShare={followsUp ? () => shareInRoom(thread.roomId, answeredHere.id, !answeredHere.sharedInRoom) : undefined}
              />
            )}
            {workForTurn && <ThreadWorkingLine work={workForTurn} startedAt={startedAtFor(workForTurn)} stop={stopForWork(workForTurn)} />}
          </Fragment>
        );
      }
      const nextForTarget = nextMessageForAgent(index, profileId);
      const from = { at: message.at, byThisAgent: false };
      const to = nextForTarget ? { at: nextForTarget.at, byThisAgent: isAnswerOfAgent(nextForTarget, profileId) } : undefined;
      const callsForTurn = threadItemsBetween(
        callsHere.filter(({ agentId }) => agentId === profileId),
        from,
        to,
      );
      const stepsForTurn = threadItemsBetween(
        stepsHere.filter(({ agentId }) => agentId === profileId),
        from,
        to,
      );
      const finalAnswerText = nextForTarget && isAnswerOfAgent(nextForTarget, profileId) ? nextForTarget.text : undefined;
      const targetAccess = target?.brought?.workspace;
      const stepsStayOnComputer = target?.brought ? (targetAccess !== undefined ? targetAccess !== "allowed" : !target.brought.sharesSteps) : false;
      const isYourTarget = target?.brought !== undefined && you !== null && target.brought.personId === you;
      const opensTargetWorkInParent = isYourTarget && shownInAnotherMirador();
      return (
        <Fragment key={`${message.id}-${profileId}`}>
          <BroughtThreadActivity
            agentAvatar={<AuthorMark author={{ profileId }} agentsById={agentsById} />}
            agentAuthor={<AuthorName author={{ profileId }} agentsById={agentsById} />}
            calls={callsForTurn}
            steps={stepsForTurn}
            finalAnswerText={finalAnswerText}
          />
          {isYourTarget && (stepsStayOnComputer || opensTargetWorkInParent) && (
            <div className="room-brought-steps-link">
              {stepsStayOnComputer && <span className="hint">{words.broughtStepsOnYourComputer}</span>}
              {opensTargetWorkInParent && (
                <button
                  type="button"
                  className="link"
                  onClick={() => askParentToOpenBroughtWork({ roomId: thread.roomId, agentId: profileId, messageSeq: message.seq })}
                >
                  {words.showInItsWork}
                </button>
              )}
            </div>
          )}
          {workForTurn && <ThreadWorkingLine work={workForTurn} startedAt={startedAtFor(workForTurn)} stop={stopForWork(workForTurn)} />}
        </Fragment>
      );
    });
  const heading = displayAgent ? words.thread(displayAgent.name) : words.humanThread;
  const defaultAsked = thread.profileId ? [thread.profileId] : [];
  const quickTagAgents = useMemo(() => {
    const ids = new Set<string>();
    if (thread.profileId) ids.add(thread.profileId);
    for (const message of shownHere) {
      if (writtenByAgent(message.author)) ids.add(message.author.profileId);
      for (const taggedId of message.tags) ids.add(taggedId);
    }
    return [...ids]
      .map((profileId) => agentsToTag.find((candidate) => candidate.profileId === profileId))
      .filter((candidate): candidate is RoomAgentToTag => candidate !== undefined);
  }, [thread.profileId, shownHere, agentsToTag]);
  return (
    <aside className="side-chat room-thread" aria-label={heading} onKeyDown={closeOnEscape}>
      <header className="side-chat-header">
        <div className="side-chat-heading">
          <h2>
            <HintedWhenCutShort className="room-thread-title" whole={heading}>
              {agent?.brought ? <BroughtAgentName prefix={threadPrefix} name={agent.brought.name} bringer={agent.brought.bringer} suffix={threadSuffix} /> : heading}
            </HintedWhenCutShort>
          </h2>
          {threadSeq !== null && (
            <button
              type="button"
              className="room-thread-ref-button"
              data-thread-ref-seq={threadSeq}
              aria-label={words.insertThreadReference(threadSeq)}
              data-hint={words.insertThreadReferenceHint(threadSeq)}
              onClick={() => onInsertRoomReference(`thread #${threadSeq}`)}
            >
              <LineIcon shape="thread" />
              <span>#{threadSeq}</span>
            </button>
          )}
          {activeWork && (
            <span className={`room-thread-working-pill${activeWork.waiting ? " waiting" : ""}`}>
              <span className={`room-working-dot${activeWork.waiting ? " waiting" : ""}`} aria-hidden="true" />
              <span>{activeWork.progress ?? (activeWork.profileId === agent?.profileId ? words.agentWorking : activeWork.baseText)}</span>
              {activeWork.active && activeWorkStartedAt !== null && <ElapsedSince since={activeWorkStartedAt} inline />}
            </span>
          )}
        </div>
        {activeStop && <RoomStopButton control={activeStop} />}
        <button type="button" className="icon" aria-label={words.closeThread} onClick={onClose}>
          ×
        </button>
      </header>
      {access && agent ? (
        <WorkspaceAccessLine roomId={thread.roomId} agentId={agent.profileId} agentName={agent.name} access={access} answers={answersWorkspace} />
      ) : (
        agent?.brought && (
          <div className="workspace-access" data-workspace-scope="own">
            <LineIcon shape="laptop" />
            <span>{words.worksInOwnWorkspaceOf(agent.brought.bringer)}</span>
            <span className="workspace-access-note">
              {agent.brought.sharesSteps ? words.sharingStepsInThread : words.agentCard.stepsStayOnComputer(agent.brought.bringer)}
            </span>
          </div>
        )
      )}
      <div className="timeline" ref={threadTimeline} onScroll={onScroll}>
        {agent?.conversation && opened && firstReached && <HistoryReachingBack opened={opened} messageId={firstReached.id} />}
        {shownHere.flatMap((message) => {
          if (message.id === thread.messageId) return [];
          return message.tags.flatMap((profileId) => {
            if (profileId === agent?.profileId) return [];
            const target = agentsById.get(profileId);
            const reachedTarget =
              target?.answering === message.id ||
              shownHere.some(({ answers, author }) => answers === message.id && writtenByAgent(author) && author.profileId === profileId);
            if (!reachedTarget) return [];
            const openedOther = openedForAgent(profileId, message.id)?.opened;
            return openedOther ? [<HistoryReachingBack key={`hist-${message.id}-${profileId}`} opened={openedOther} messageId={message.id} />] : [];
          });
        })}
        {shownHere.map((message, index) => {
          if (message.id !== thread.messageId && message.answers !== undefined && writtenByAgent(message.author)) {
            const authorId = message.author.profileId;
            const openedAuthor = openedForAgent(authorId, message.answers)?.opened;
            const alreadyShown = Boolean(openedAuthor && reachedAmong(openedAuthor.events, message.answers));
            const hasDroppedTags = Boolean(message.tagsDropped && message.tagsDropped.length > 0);
            if (alreadyShown && message.tags.length === 0 && !hasDroppedTags) return null;
            const authorAgent = agentsById.get(authorId);
            const nextForAuthor = !alreadyShown && !authorAgent?.conversation ? nextMessageForAgent(index, authorId) : undefined;
            const from = { at: message.at, byThisAgent: true };
            const to = nextForAuthor ? { at: nextForAuthor.at, byThisAgent: isAnswerOfAgent(nextForAuthor, authorId) } : undefined;
            const callsAfter = !alreadyShown && !authorAgent?.conversation ? threadItemsBetween(callsHere.filter(({ agentId }) => agentId === authorId), from, to) : [];
            const stepsAfter = !alreadyShown && !authorAgent?.conversation ? threadItemsBetween(stepsHere.filter(({ agentId }) => agentId === authorId), from, to) : [];
            const finalAnswerText = nextForAuthor && isAnswerOfAgent(nextForAuthor, authorId) ? nextForAuthor.text : undefined;
            return (
              <div key={message.id} className="room-thread-turn" data-room-message={alreadyShown ? message.id : undefined}>
                {alreadyShown ? (
                  <>
                    {message.tags.length > 0 && <div className="room-tags-line">{words.tagged(agentNames(message.tags, agentsById))}</div>}
                    {hasDroppedTags && (
                      <div className="notice-line room-tags-dropped">{words.tagsDropped(agentNames(message.tagsDropped!, agentsById), AGENT_TAGGED_TURNS_AFTER_A_PERSON)}</div>
                    )}
                  </>
                ) : (
                  <>
                    <RoomEntry
                      message={message}
                      answered={messagesById.get(message.answers)}
                      agentsById={agentsById}
                      highlighted={highlightedMessageId === message.id}
                      onInsertReference={insertInThreadOrRoom}
                      onJumpToMessage={onJumpToMessage}
                      onToggleShare={followsUp && !standsForNoTurn(message) ? () => shareInRoom(thread.roomId, message.id, !message.sharedInRoom) : undefined}
                    />
                    {!authorAgent?.conversation && (
                      <BroughtThreadActivity
                        agentAvatar={<AuthorMark author={{ profileId: authorId }} agentsById={agentsById} />}
                        agentAuthor={<AuthorName author={{ profileId: authorId }} agentsById={agentsById} />}
                        calls={callsAfter}
                        steps={stepsAfter}
                        finalAnswerText={finalAnswerText}
                      />
                    )}
                  </>
                )}
                {renderAskedAgents(message, index, message.tags)}
              </div>
            );
          }
          const legacyAnsweredByThreadAgent =
            agent !== null &&
            message.tags.length === 0 &&
            (agent.answering === message.id || shownHere.some(({ answers, author }) => answers === message.id && writtenByAgent(author) && author.profileId === agent.profileId));
          const askedAgents =
            message.id === thread.messageId
              ? defaultAsked
              : message.tags.length > 0
                ? message.tags
                : legacyAnsweredByThreadAgent
                  ? defaultAsked
                  : [];
          return (
            <div key={message.id} className="room-thread-turn">
              <RoomEntry
                message={message}
                answered={message.answers === undefined ? undefined : messagesById.get(message.answers)}
                agentsById={agentsById}
                highlighted={highlightedMessageId === message.id}
                editing={editingMessageId === message.id}
                onInsertReference={insertInThreadOrRoom}
                onJumpToMessage={onJumpToMessage}
                onToggleShare={followsUp && message.id !== thread.messageId && !standsForNoTurn(message) ? () => shareInRoom(thread.roomId, message.id, !message.sharedInRoom) : undefined}
                onStartEdit={editableBy(message, you) ? () => setEditingMessageId(message.id) : undefined}
                onSaveEdit={(next) => {
                  editMessageIn(thread.roomId, message.id, next);
                  finishThreadEdit();
                }}
                onCancelEdit={finishThreadEdit}
              />
              {renderAskedAgents(message, index, askedAgents)}
            </div>
          );
        })}
        {workHere
          .filter((work) => !renderedWorkKeys.has(work.key))
          .map((work) => (
            <ThreadWorkingLine key={work.key} work={work} startedAt={startedAtFor(work)} stop={stopForWork(work)} />
          ))}
        <WritingLine writing={writing} threadId={thread.id} you={you} />
      </div>
      <ApprovalStrip
        approvals={waitingForYou.filter(({ threadId }) => threadId === thread.id)}
        workspace={callsWaiting(workspaceWaitingForYou).filter(({ threadId }) => threadId === thread.id)}
        agentsById={agentsById}
        you={you}
      />
      {followsUp && !readsOnly && (agent !== null || agentsToTag.length > 0) && (
        <>
          <ThreadQuickTags agents={quickTagAgents} onTag={(target) => threadComposer.current?.tag(target)} />
          <RoomComposer
            key={threadDraftKey(thread.roomId, thread.id)}
            ref={threadComposer}
            roomId={thread.roomId}
            draftKey={threadDraftKey(thread.roomId, thread.id)}
            owns={owns}
            gifSearch={gifSearch}
            placeholder={agent ? words.followUpPlaceholder(agent.name) : words.tagToFollowUpPlaceholder}
            agents={agentsToTag}
            people={peopleToTag}
            referenceCandidates={referenceCandidates}
            onSend={(text, tags, gif, imageIds) => {
              writeIn(thread.roomId, text, tags, thread.id, gif, undefined, imageIds);
              jumpToLatest();
            }}
            onEditLast={editLastInThread}
            onOpenGifSettings={onOpenGifSettings}
            tellWriting={tellWritingIn(thread.roomId, thread.id)}
          />
        </>
      )}
    </aside>
  );
}

function ThreadQuickTags({ agents, onTag }: { agents: readonly RoomAgentToTag[]; onTag: (agent: RoomAgentToTag) => void }) {
  if (agents.length === 0) return null;
  return (
    <div className="room-thread-quick-tags" role="group" aria-label={words.quickTagAgents}>
      <span className="room-thread-quick-tags-label">{words.askAgentLabel}</span>
      {agents.map((target) => (
        <button
          key={target.profileId}
          type="button"
          className="room-thread-tag-chip"
          onClick={() => onTag(target)}
        >
          @{target.name}
        </button>
      ))}
    </div>
  );
}

/** A human-started discussion thread (or a draft before its first reply): people chat freely and can tag @Agent to bring any agent in. */
function HumanThreadColumn({
  roomId,
  thread,
  threadSeq,
  root,
  timeline,
  underWay,
  threadConversations,
  agentsById,
  agentsToTag,
  tagsAgents,
  waitingForYou,
  workspaceCalls,
  broughtSteps,
  workspaceWaitingForYou,
  you,
  owns,
  gifSearch,
  onOpenGifSettings,
  onlyReads,
  peopleToTag,
  referenceCandidates,
  writing,
  inSandbox,
  jumpMessageTarget,
  onJumpHandled,
  highlightedMessageId,
  onInsertRoomReference,
  onJumpToMessage,
  stopForWork,
  onRegisterTimeline,
  onClose,
}: {
  roomId: string;
  thread: RoomThread | null;
  threadSeq: number | null;
  root: RoomMessage | undefined;
  timeline: RoomTimeline;
  underWay: WorkUnderWayItem[];
  threadConversations: OpenConversation[];
  agentsById: Map<string, RoomAgentShown>;
  agentsToTag: RoomAgentToTag[];
  tagsAgents: boolean;
  waitingForYou: RoomApproval[];
  workspaceCalls: RoomWorkspaceCall[];
  broughtSteps: RoomBroughtStep[];
  workspaceWaitingForYou: RoomWorkspaceApproval[];
  you: string | null;
  owns: boolean;
  gifSearch: GifSearchSetting;
  onOpenGifSettings?: () => void;
  onlyReads: boolean;
  peopleToTag: TaggablePerson[];
  referenceCandidates: readonly RoomReferenceSuggestion[];
  writing: RoomWriter[];
  inSandbox: boolean;
  jumpMessageTarget: { messageId: string; nonce: number } | null;
  onJumpHandled: (nonce: number) => void;
  highlightedMessageId: string | null;
  onInsertRoomReference: (token: string) => void;
  onJumpToMessage: (message: RoomMessage) => void;
  stopForWork: (work: WorkUnderWayItem | null | undefined) => RoomStopControl | undefined;
  onRegisterTimeline?: (handle: ThreadTimelineHandle | null) => void;
  onClose: () => void;
}) {
  const messagesById = useMemo(() => new Map(timeline.messages.map((message) => [message.id, message])), [timeline.messages]);
  const openedByConversation = useMemo(() => new Map(threadConversations.map((open) => [open.conversationId, open])), [threadConversations]);
  const shownHere = thread ? messagesOfThread(timeline, thread) : root ? [root] : [];
  const callsHere = thread ? workspaceCalls.filter(({ threadId }) => threadId === thread.id) : [];
  const stepsHere = thread ? broughtSteps.filter(({ threadId }) => threadId === thread.id) : [];
  const workingHere = thread ? underWay.filter((work) => work.thread.id === thread.id) : [];
  const workByTurn = new Map(workingHere.map((work) => [`${work.message.id}:${work.profileId}`, work]));
  const renderedWorkKeys = new Set<string>();
  const activeHumanWork = workingHere.find((work) => work.active || work.waiting) ?? null;
  const activeHumanStop = stopForWork(activeHumanWork) ?? workingHere.map(stopForWork).find((control): control is RoomStopControl => control !== undefined);
  const quickTagAgents = useMemo(() => {
    if (!tagsAgents) return [];
    const ids = new Set<string>();
    for (const message of shownHere) {
      if (writtenByAgent(message.author)) ids.add(message.author.profileId);
      for (const taggedId of message.tags) ids.add(taggedId);
    }
    return [...ids]
      .map((profileId) => agentsToTag.find((candidate) => candidate.profileId === profileId))
      .filter((candidate): candidate is RoomAgentToTag => candidate !== undefined);
  }, [tagsAgents, shownHere, agentsToTag]);
  const { ref: threadTimeline, onScroll, rememberPlace, unpin, jumpToLatest } = useScrollAnchor();
  const rememberThreadPlace = useRef(rememberPlace);
  rememberThreadPlace.current = rememberPlace;
  useLayoutEffect(() => {
    onRegisterTimeline?.({ threadId: thread?.id ?? null, element: threadTimeline.current, rememberPlace: () => rememberThreadPlace.current() });
    return () => onRegisterTimeline?.(null);
  }, [thread?.id, onRegisterTimeline]);
  const threadComposer = useRef<RoomComposerHandle>(null);
  const readsOnly = useContext(RoomReadsOnly);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  useEffect(() => setEditingMessageId(null), [thread?.id, root?.id]);
  const editLastInThread = () => {
    const last = shownHere.findLast((message) => editableBy(message, you));
    if (!last) return false;
    setEditingMessageId(last.id);
    return true;
  };
  const finishThreadEdit = () => {
    setEditingMessageId(null);
    requestAnimationFrame(() => threadComposer.current?.focus());
  };
  const humanThreadDraftKey = thread ? threadDraftKey(roomId, thread.id) : `${roomDraftKey(roomId)}-reply-${root?.id}`;
  const insertInThreadOrRoom = (token: string) => {
    if (threadComposer.current) threadComposer.current.insertReference(token);
    else onInsertRoomReference(token);
  };
  useEffect(() => {
    if (!jumpMessageTarget) return;
    const { messageId, nonce } = jumpMessageTarget;
    const frame = requestAnimationFrame(() => {
      const container = threadTimeline.current;
      if (!container) return;
      const target = messagesById.get(messageId);
      const candidates = [messageId, target?.answers, thread?.messageId ?? root?.id].filter((id): id is string => Boolean(id));
      for (const id of candidates) {
        const node = container.querySelector(`[data-room-message="${CSS.escape(id)}"]`);
        if (node instanceof HTMLElement) {
          scrollToRoomNode(container, node, unpin);
          break;
        }
      }
      onJumpHandled(nonce);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpMessageTarget?.nonce, jumpMessageTarget?.messageId]);
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };
  const openedForAgent = (profileId: string, messageId?: string): { opened: OpenConversation; conversation: Conversation } | undefined => {
    const info = agentsById.get(profileId);
    const candidates = info?.conversations ?? (info?.conversation ? [info.conversation] : []);
    if (messageId !== undefined) {
      for (const conversation of candidates) {
        const openedCandidate = openedByConversation.get(conversation.id);
        if (openedCandidate?.loaded && reachedAmong(openedCandidate.events, messageId)) {
          return { opened: openedCandidate, conversation };
        }
      }
    }
    const primary = info?.conversation;
    const openedPrimary = primary ? openedByConversation.get(primary.id) : undefined;
    return primary && openedPrimary?.loaded ? { opened: openedPrimary, conversation: primary } : undefined;
  };
  const nextMessageForAgent = (afterIndex: number, profileId: string) =>
    shownHere.slice(afterIndex + 1).find((other) => isAnswerOfAgent(other, profileId) || other.tags.includes(profileId));
  const renderTaggedAgents = (message: RoomMessage, index: number, taggedInThread: string[]) =>
    taggedInThread.map((profileId) => {
      const agent = agentsById.get(profileId);
      const workForTurn = workByTurn.get(`${message.id}:${profileId}`);
      if (workForTurn) renderedWorkKeys.add(workForTurn.key);
      if (agent?.conversation) {
        const matched = openedForAgent(profileId, message.id);
        const startedAt = workForTurn && matched ? (turnOnMessageBegunAt(matched.opened.events, message.id) ?? workForTurn.startedAt) : workForTurn?.startedAt;
        const ownAnswer = shownHere.find(
          (entry) => entry.answers === message.id && writtenByAgent(entry.author) && entry.author.profileId === profileId && !standsForNoTurn(entry),
        );
        const answeredHere = ownAnswer && matched && reachedAmong(matched.opened.events, message.id) ? ownAnswer : null;
        return (
          <Fragment key={`${message.id}-${profileId}`}>
            {matched && (
              <TimelineOfEvents
                conversation={matched.conversation}
                events={eventsAnswering(matched.opened.events, message.id)}
                agentName={agent.name}
                onlyReads={onlyReads}
                turnBegunBefore={turnOnMessageBegunAt(matched.opened.events, message.id)}
                inSandbox={inSandbox}
                profileSandboxSignedIn={Boolean(agent.profile?.sandboxSignedIn)}
                roomAnswerId={answeredHere?.id}
                roomPendingTurn={!ownAnswer && reachedAmong(matched.opened.events, message.id) ? `${message.id}:${profileId}` : undefined}
              />
            )}
            {answeredHere && (
              <RoomThreadAnswerActions
                message={answeredHere}
                agentsById={agentsById}
                you={you}
                onToggleShare={tagsAgents ? () => shareInRoom(roomId, answeredHere.id, !answeredHere.sharedInRoom) : undefined}
              />
            )}
            {workForTurn && <ThreadWorkingLine work={workForTurn} startedAt={startedAt} stop={stopForWork(workForTurn)} />}
          </Fragment>
        );
      }
      const next = nextMessageForAgent(index, profileId);
      const from = { at: message.at, byThisAgent: false };
      const to = next ? { at: next.at, byThisAgent: isAnswerOfAgent(next, profileId) } : undefined;
      const callsForTurn = threadItemsBetween(
        callsHere.filter(({ agentId }) => agentId === profileId),
        from,
        to,
      );
      const stepsForTurn = threadItemsBetween(
        stepsHere.filter(({ agentId }) => agentId === profileId),
        from,
        to,
      );
      const finalAnswerText = next && isAnswerOfAgent(next, profileId) ? next.text : undefined;
      return (
        <Fragment key={`${message.id}-${profileId}`}>
          <BroughtThreadActivity
            agentAvatar={<AuthorMark author={{ profileId }} agentsById={agentsById} />}
            agentAuthor={<AuthorName author={{ profileId }} agentsById={agentsById} />}
            calls={callsForTurn}
            steps={stepsForTurn}
            finalAnswerText={finalAnswerText}
          />
          {workForTurn && <ThreadWorkingLine work={workForTurn} stop={stopForWork(workForTurn)} />}
        </Fragment>
      );
    });
  return (
    <aside className="side-chat room-thread" aria-label={words.humanThread} onKeyDown={closeOnEscape}>
      <header className="side-chat-header">
        <div className="side-chat-heading">
          <h2>{words.humanThread}</h2>
          {threadSeq !== null && (
            <button
              type="button"
              className="room-thread-ref-button"
              data-thread-ref-seq={threadSeq}
              aria-label={words.insertThreadReference(threadSeq)}
              data-hint={words.insertThreadReferenceHint(threadSeq)}
              onClick={() => onInsertRoomReference(`thread #${threadSeq}`)}
            >
              <LineIcon shape="thread" />
              <span>#{threadSeq}</span>
            </button>
          )}
          {activeHumanWork && (
            <span className={`room-thread-working-pill${activeHumanWork.waiting ? " waiting" : ""}`}>
              <span className={`room-working-dot${activeHumanWork.waiting ? " waiting" : ""}`} aria-hidden="true" />
              <span>{activeHumanWork.progress ?? words.agentWorking}</span>
              {activeHumanWork.active && activeHumanWork.startedAt !== null && <ElapsedSince since={activeHumanWork.startedAt} inline />}
            </span>
          )}
        </div>
        {activeHumanStop && <RoomStopButton control={activeHumanStop} />}
        <button type="button" className="icon" aria-label={words.closeThread} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="timeline" ref={threadTimeline} onScroll={onScroll}>
        {thread &&
          shownHere.flatMap((message) => {
            if (message.threadId !== thread.id) return [];
            return message.tags.flatMap((profileId) => {
              const opened = openedForAgent(profileId, message.id)?.opened;
              return opened ? [<HistoryReachingBack key={`hist-${message.id}-${profileId}`} opened={opened} messageId={message.id} />] : [];
            });
          })}
        {shownHere.map((message, index) => {
          if (message.answers !== undefined && writtenByAgent(message.author)) {
            const opened = openedForAgent(message.author.profileId, message.answers)?.opened;
            const alreadyShown = Boolean(opened && reachedAmong(opened.events, message.answers));
            const taggedHere = thread && message.threadId === thread.id ? message.tags : [];
            const droppedHere = thread && message.threadId === thread.id ? message.tagsDropped : undefined;
            const hasDroppedTags = Boolean(droppedHere && droppedHere.length > 0);
            if (alreadyShown && taggedHere.length === 0 && !hasDroppedTags) return null;
            return (
              <div key={message.id} className="room-thread-turn" data-room-message={alreadyShown ? message.id : undefined}>
                {alreadyShown ? (
                  <>
                    {taggedHere.length > 0 && <div className="room-tags-line">{words.tagged(agentNames(taggedHere, agentsById))}</div>}
                    {hasDroppedTags && (
                      <div className="notice-line room-tags-dropped">{words.tagsDropped(agentNames(droppedHere!, agentsById), AGENT_TAGGED_TURNS_AFTER_A_PERSON)}</div>
                    )}
                  </>
                ) : (
                  <RoomEntry
                    message={message}
                    answered={messagesById.get(message.answers)}
                    agentsById={agentsById}
                    highlighted={highlightedMessageId === message.id}
                    onInsertReference={insertInThreadOrRoom}
                    onJumpToMessage={onJumpToMessage}
                    onToggleShare={tagsAgents && !standsForNoTurn(message) ? () => shareInRoom(roomId, message.id, !message.sharedInRoom) : undefined}
                  />
                )}
                {renderTaggedAgents(message, index, taggedHere)}
              </div>
            );
          }
          const taggedInThread = thread && message.threadId === thread.id ? message.tags : [];
          return (
            <div key={message.id} className="room-thread-turn">
              <RoomEntry
                message={message}
                answered={message.answers === undefined ? undefined : messagesById.get(message.answers)}
                agentsById={agentsById}
                highlighted={highlightedMessageId === message.id}
                editing={editingMessageId === message.id}
                onInsertReference={insertInThreadOrRoom}
                onJumpToMessage={onJumpToMessage}
                onToggleShare={tagsAgents && thread && message.id !== thread.messageId && !standsForNoTurn(message) ? () => shareInRoom(roomId, message.id, !message.sharedInRoom) : undefined}
                onStartEdit={editableBy(message, you) ? () => setEditingMessageId(message.id) : undefined}
                onSaveEdit={(next) => {
                  editMessageIn(roomId, message.id, next);
                  finishThreadEdit();
                }}
                onCancelEdit={finishThreadEdit}
              />
              {renderTaggedAgents(message, index, taggedInThread)}
            </div>
          );
        })}
        {!thread && <div className="notice-line">{words.replyInThreadHint}</div>}
        {workingHere.filter((work) => !renderedWorkKeys.has(work.key)).map((work) => (
          <ThreadWorkingLine key={work.key} work={work} stop={stopForWork(work)} />
        ))}
        {thread && <WritingLine writing={writing} threadId={thread.id} you={you} />}
      </div>
      {thread && (
        <ApprovalStrip
          approvals={waitingForYou.filter(({ threadId }) => threadId === thread.id)}
          workspace={callsWaiting(workspaceWaitingForYou).filter(({ threadId }) => threadId === thread.id)}
          agentsById={agentsById}
          you={you}
        />
      )}
      {readsOnly ? (
        <ReadsOnlyLine />
      ) : (
        <>
          <ThreadQuickTags agents={quickTagAgents} onTag={(target) => threadComposer.current?.tag(target)} />
          <RoomComposer
            key={humanThreadDraftKey}
            ref={threadComposer}
            roomId={roomId}
            draftKey={humanThreadDraftKey}
            owns={owns}
            gifSearch={gifSearch}
            placeholder={tagsAgents ? words.replyInThreadPlaceholder : words.guestReplyInThreadPlaceholder}
            agents={agentsToTag}
            people={peopleToTag}
            referenceCandidates={referenceCandidates}
            onSend={(text, tags, gif, imageIds) => {
              writeIn(roomId, text, tags, thread?.id ?? null, gif, thread ? undefined : root?.id, imageIds);
              jumpToLatest();
            }}
            onEditLast={editLastInThread}
            onOpenGifSettings={onOpenGifSettings}
            tellWriting={thread ? tellWritingIn(roomId, thread.id) : () => {}}
          />
        </>
      )}
    </aside>
  );
}

/** Asks the host for earlier parts of the agent's conversation until they reach back to the room message, so its thread shows all the work on it. */
function HistoryReachingBack({ opened, messageId }: { opened: OpenConversation; messageId: string }) {
  const earlier = useEarlierHistory(opened);
  const reached = reachedAmong(opened.events, messageId);
  useEffect(() => {
    if (!reached && earlier.available && !earlier.loading) earlier.load();
  });
  return null;
}

const LIVE_CALL_ABOUT_MAX = 60;

interface WorkUnderWayItem {
  key: string;
  message: RoomMessage;
  thread: RoomThread;
  profileId: string;
  agentName: string;
  baseText: string;
  text: string;
  progress: string | null;
  active: boolean;
  waiting: boolean;
  startedAt: number | null;
  background?: RoomAgentBackground;
  snippet: string;
}

const broughtPhaseText = (name: string, bringer: string, phase: BroughtAgentPhase) =>
  phase === "working"
    ? words.working(name)
    : phase === "waiting-for-bringer"
      ? words.broughtPhase.waitingForBringer(name, bringer)
      : words.broughtPhase[phase](name);

/** Live progress of a working agent for the room view: current tool and tool-call count (or brought steps/calls/activity). */
function liveProgressOf(
  agent: RoomAgentShown | undefined,
  threadId: string,
  sinceAt: number,
  workspaceCalls: RoomWorkspaceCall[],
  broughtSteps: RoomBroughtStep[],
  broughtActivity: BroughtAgentActivity | undefined,
): string | null {
  if (!agent) return null;
  if (!agent.brought) {
    const activity = agent.conversation?.activity;
    if (!activity) return null;
    const title = activity.kind === "tool" && activity.title ? cutWithEllipsis(oneLine(readableToolTitle(activity.title, toolTitlesOfPlugins())), LIVE_CALL_ABOUT_MAX) : null;
    const toolCalls = activity.toolCalls ?? 0;
    const count = toolCalls > 0 ? words.toolCallsCount(toolCalls) : null;
    if (title && count && toolCalls > 1) return `${title} · ${count}`;
    return title ?? count;
  }
  const stepsForTurn = broughtSteps.filter((step) => step.threadId === threadId && step.agentId === agent.profileId && step.at >= sinceAt);
  const runningTool = stepsForTurn.findLast((step) => step.kind === "tool" && step.status === "running");
  const toolStepCount = stepsForTurn.filter((step) => step.kind === "tool").length;
  const reportedTools = Math.max(broughtActivity?.toolCalls ?? 0, toolStepCount);
  if (runningTool) {
    const title = cutWithEllipsis(oneLine(readableToolTitle(runningTool.text, toolTitlesOfPlugins())), LIVE_CALL_ABOUT_MAX);
    return reportedTools > 1 ? `${title} · ${words.toolCallsCount(reportedTools)}` : title;
  }
  if (reportedTools > 0) return words.toolCallsCount(reportedTools);
  const callsCount = workspaceCalls.filter((call) => call.threadId === threadId && call.agentId === agent.profileId && call.at >= sinceAt).length;
  if (callsCount > 0) return words.toolCallsCount(callsCount);
  return stepsForTurn.length > 0 ? words.workingStepsCount(stepsForTurn.length) : null;
}

/**
 * What the room shows of its agents' work under way: a line for each message an agent has to answer, and whether it
 * works on it (with its current tool and step count when visible), runs a workspace call, waits for approval in it,
 * comes to it later, waits for its task to be allowed, or waits for the room's sandbox to be set up or to start.
 */
function workUnderWay(
  pending: WorkPending[],
  agentsById: Map<string, RoomAgentShown>,
  waitedIn: Set<string>,
  workspaceCalls: RoomWorkspaceCall[],
  broughtSteps: RoomBroughtStep[],
  broughtActivities: BroughtAgentActivity[],
  sandboxSetup: SandboxSetup,
): WorkUnderWayItem[] {
  const activePending = pending.filter(({ profileId }) => {
    const agent = agentsById.get(profileId);
    return agent !== undefined && (agent.brought !== undefined || agent.profile !== undefined);
  });
  const sent = activePending.filter(({ message, background }) => !background && !taskWaits(message));
  return activePending.map(({ message, thread, profileId, background }) => {
    const agent = agentsById.get(profileId);
    const name = agent?.name ?? words.agentGone;
    if (background) {
      const baseText = words.waitingOnBackground(name, background.count);
      return {
        key: `${message.id}-${thread.id}-${profileId}-bg`,
        message,
        thread,
        profileId,
        agentName: name,
        baseText,
        text: baseText,
        progress: null,
        active: false,
        waiting: false,
        startedAt: background.since,
        background,
        snippet: threadPromptSnippet(message, name),
      };
    }
    const first = sent.find((each) => each.profileId === profileId)?.message === message;
    const runningCall = first ? workspaceCalls.findLast((call) => call.threadId === thread.id && call.agentId === profileId && call.state === "running") : undefined;
    const broughtActivity = first && agent?.brought ? broughtActivities.find((each) => each.agentId === profileId && each.threadId === thread.id) : undefined;
    const sandboxWaiting = first ? roomLineWaitingForSandbox(name, agent?.conversation?.busyWith, sandboxSetup) : null;
    const waitsForApproval = waitedIn.has(threadAgentKey(thread.id, profileId));
    const baseText = taskWaits(message)
      ? words.taskWaits(name)
      : waitsForApproval
        ? words.waitingForApproval(name)
        : !first
          ? words.waiting(name)
          : agent?.brought && agent.answering === null
            ? words.notStartedYet(name)
            : runningCall
              ? words.workingOnCall[runningCall.kind](name, cutWithEllipsis(oneLine(runningCall.about), LIVE_CALL_ABOUT_MAX))
              : broughtActivity && agent?.brought
                ? broughtPhaseText(name, agent.brought.bringer, broughtActivity.phase)
                : (sandboxWaiting ?? words.working(name));
    const workingNow = !taskWaits(message) && !waitsForApproval && first && !(agent?.brought && agent.answering === null);
    const waiting = waitsForApproval || broughtActivity?.phase === "waiting-for-bringer";
    const progress = !workingNow
      ? null
      : runningCall
        ? cutWithEllipsis(oneLine(runningCall.about), LIVE_CALL_ABOUT_MAX)
        : sandboxWaiting
          ? null
          : liveProgressOf(agent, thread.id, message.at, workspaceCalls, broughtSteps, broughtActivity);
    const text = workingNow && !runningCall && !sandboxWaiting && progress ? `${baseText} · ${progress}` : baseText;
    return {
      key: `${message.id}-${thread.id}-${profileId}`,
      message,
      thread,
      profileId,
      agentName: name,
      baseText,
      text,
      progress,
      active: workingNow,
      waiting,
      startedAt: workingNow ? (broughtActivity?.startedAt ?? message.at) : null,
      snippet: threadPromptSnippet(message, name),
    };
  });
}

type RoleShown = "owner" | RoomRole | null;

/**
 * The model an agent of the room runs on: the one chosen in the room, else the one its session is on, by the name its
 * session lists, else the one its agent offered when this page asked it.
 */
function modelNameOf(agent: RoomAgentShown) {
  const live = agent.conversation?.configOptions ?? [];
  const value = agent.model.model ?? chosenModel(live)?.id ?? agent.profile?.model;
  const listed = categoryChoices(live, "model").length > 0 || !agent.profile ? live : offeredAlready(agent.profile.id);
  return value ? (categoryChoices(listed, "model").find((choice) => choice.value === value)?.name ?? value) : null;
}

/** Which workspace a brought agent works in, as the room knows it: this room's (with its access state), or its bringer's own. */
const broughtWorkspaceOf = (brought: BroughtAgent & { bringer: string }) =>
  brought.workspace ? words.workspaceAccess[brought.workspace] : words.worksInOwnWorkspaceOf(brought.bringer);

/**
 * An agent in the room's bar: its mark and name, and for the owner its model quietly beside them; cut short where the
 * bar is narrow, whole in a hint then. Clicking opens a card showing where it runs, which workspace it sees, and what
 * it can do in the room.
 */
function AgentChip({
  room,
  agent,
  showsModel,
  owns,
  answersWorkspace,
  stop,
  onOpenWork,
}: {
  room: Room;
  agent: RoomAgentShown;
  showsModel: boolean;
  owns: boolean;
  answersWorkspace: boolean;
  stop?: RoomStopControl;
  onOpenWork?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => setPlacement(open && opener.current ? placedBelowOnItsSide(opener.current) : null), [open]);
  useClosing(placement !== null, [opener, popover], () => setOpen(false));
  useKeptInWindow(popover, placement);

  const model = showsModel ? modelNameOf(agent) : null;
  const whereItRuns =
    agent.brought &&
    [agent.brought.here ? words.onComputerOf(agent.brought.bringer) : words.awayFrom(agent.brought.bringer), broughtWorkspaceOf(agent.brought)].join(" · ");
  const markPrefix = agent.harness ? `${agentMarks[agent.harness]} ` : "";
  const runsOnText = agent.brought
    ? agent.brought.here
      ? words.onComputerOf(agent.brought.bringer)
      : words.awayFrom(agent.brought.bringer)
    : owns
      ? words.agentCard.thisComputer
      : words.agentCard.roomsMachine;
  const workspaceText = agent.brought
    ? broughtWorkspaceOf(agent.brought)
    : owns && room.sandbox.on
      ? words.agentCard.roomsWorkspaceSandboxed
      : `${words.agentCard.roomsWorkspace} · ${words.presets[room.permissions]}`;
  const capabilities = agent.brought
    ? [
        words.agentCard.repliesInRoom,
        words.agentCard.usesRoomCanvas,
        agent.brought.workspace === "allowed"
          ? words.agentCard.workspaceStepsAndCallsInThread
          : agent.brought.workspace
            ? words.agentCard.workspaceCallsInThread(agent.brought.bringer)
            : agent.brought.sharesSteps
              ? words.agentCard.stepsInThread
              : words.agentCard.stepsStayOnComputer(agent.brought.bringer),
      ]
    : [words.agentCard.repliesInRoom, words.agentCard.usesRoomCanvas, words.agentCard.stepsInThread];

  const scope = agent.brought ? broughtWorkspaceScope(agent.brought) : undefined;
  return (
    <li className={`agent-chip${agent.brought && !agent.brought.here ? " away" : ""}`} data-workspace-scope={scope} data-hint={whereItRuns || undefined}>
      <button
        ref={opener}
        type="button"
        className="room-agent-chip-trigger"
        aria-haspopup="dialog"
        aria-expanded={placement !== null}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        {(agent.answering !== null || agent.background !== undefined) && (
          <span className={`room-working-dot${agent.answering === null ? " is-background" : ""}`} aria-hidden="true" />
        )}
        {scope && <LineIcon shape={scope === "own" ? "laptop" : "home"} />}
        <HintedWhenCutShort className="room-agent-label" whole={[agent.name, model, whereItRuns].filter(Boolean).join(" · ")}>
          {agent.brought ? <BroughtAgentName prefix={markPrefix} name={agent.brought.name} bringer={agent.brought.bringer} /> : `${markPrefix}${agent.name}`}
          {model && <span className="room-agent-model">{model}</span>}
        </HintedWhenCutShort>
      </button>
      {placement && (
        <div ref={popover} className="room-agent-card" role="dialog" aria-label={agent.name} style={placement}>
          <div className="room-agent-card-head">
            <RoomAgentAvatar ownerPersonId={agent.brought?.personId ?? null} harness={agent.harness} />
            <span className="room-agent-card-name">{agent.name}</span>
            {agent.answering !== null ? (
              <span className="room-agent-working">{words.agentWorking}</span>
            ) : agent.background !== undefined ? (
              <span className="room-agent-working is-background">{words.agentWaiting}</span>
            ) : null}
          </div>
          <dl className="room-agent-card-facts">
            <div>
              <dt>{words.agentCard.runsOn}</dt>
              <dd>{runsOnText}</dd>
            </div>
            <div>
              <dt>{words.agentCard.workspace}</dt>
              <dd>{workspaceText}</dd>
            </div>
          </dl>
          <div className="room-agent-card-section">
            <h3>{words.agentCard.capabilities}</h3>
            <ul>
              {capabilities.map((capability) => (
                <li key={capability}>{capability}</li>
              ))}
            </ul>
          </div>
          {owns && !agent.brought ? (
            <div className="room-agent-card-actions">
              <RoomAgentModelChoice room={room} profileId={agent.profileId} agentName={agent.name} profile={agent.profile} conversation={agent.conversation} />
              {stop && <RoomStopButton control={stop} />}
              <button
                type="button"
                className="link room-agent-clear-context"
                disabled={!agent.conversation || (agent.conversation.acpSessionId === null && agent.answering === null)}
                data-hint={words.agentCard.clearAgentContextHint}
                onClick={() => {
                  connection.send({ type: "room.clear-agent-session", roomId: room.id, profileId: agent.profileId });
                  setOpen(false);
                }}
              >
                {words.agentCard.clearAgentContext}
              </button>
            </div>
          ) : stop ? (
            <div className="room-agent-card-actions">
              <RoomStopButton control={stop} />
            </div>
          ) : null}
          {agent.brought?.workspace && answersWorkspace && (
            <WorkspaceAccessLine roomId={room.id} agentId={agent.profileId} agentName={agent.name} access={agent.brought.workspace} answers={answersWorkspace} />
          )}
          {onOpenWork && (
            <div className="room-agent-card-actions">
              <button
                type="button"
                className="link"
                onClick={() => {
                  setOpen(false);
                  onOpenWork();
                }}
              >
                {words.showInItsWork}
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** The room's people as this page knows them, each with their role where it is known: the owner, everyone the room lets in, and whoever else is here now. */
function peopleOfRoom(room: Room, ownerId: string | null, here: string[]): { personId: string; role: RoleShown; inBrowser?: true }[] {
  const known: { personId: string; role: RoleShown; inBrowser?: true }[] = [...(ownerId ? [{ personId: ownerId, role: "owner" as const }] : []), ...room.people];
  const knownIds = new Set(known.map(({ personId }) => personId));
  return [...known, ...here.filter((personId) => !knownIds.has(personId)).map((personId) => ({ personId, role: null }))];
}

/** The people of the room you can tag: everyone there with a name but you, by the name they go by, whom the host finds in the message too. */
const taggablePeople = (room: Room, ownerId: string | null, people: Person[], you: string | null): TaggablePerson[] =>
  [...(ownerId ? [{ personId: ownerId }] : []), ...room.people.filter(({ nameClash }) => nameClash === undefined)].flatMap(({ personId }) => {
    const name = people.find(({ id }) => id === personId)?.name.trim();
    return name && personId !== you ? [{ personId, name }] : [];
  });

/** Whether the room notifies you; muted, what you have not read still counts. */
function MuteToggle({ roomId, muted }: { roomId: string; muted: boolean }) {
  return (
    <button
      type="button"
      className={`icon room-mute${muted ? " muted" : ""}`}
      aria-label={words.muteRoom}
      aria-pressed={muted}
      data-hint={muted ? words.mutedHint : words.muteRoom}
      onClick={() => connection.send({ type: "room.mute", roomId, muted: !muted })}
    >
      <LineIcon shape={muted ? "bellOff" : "bell"} />
    </button>
  );
}

const isAsk = (item: CanvasItem): item is AskItem => item.kind === "ask";

/** Questions its agents wait on that no answer of theirs holds yet, as while the turn that asks is still under way. */
function questionsOfNoAnswer(canvas: CanvasItem[], canvasOfAnswers: Map<string, CanvasItem[]>) {
  const held = new Set([...canvasOfAnswers.values()].flat().map(({ id }) => id));
  return canvas.filter(isAsk).filter((item) => item.status === "waiting" && !held.has(item.id));
}

/** Where an agent a person brought runs, or that it is away while their Mirador is. */
function BroughtMark({ brought }: { brought: BroughtAgent & { bringer: string } }) {
  return <span className={`room-agent-brought${brought.here ? "" : " away"}`}>{brought.here ? words.onComputerOf(brought.bringer) : words.awayFrom(brought.bringer)}</span>;
}

/** The most people waiting at the door the room's banner names; the room's list of people has them all. */
const DOOR_BANNER_MOST = 3;

/**
 * Above the room's messages while people wait at its door, for its owner: the first few, each to let in or turn away,
 * and how many more wait, which opens the room's list of people once the page knows who is here.
 */
function DoorBanner({ joiners, onShowAll }: { joiners: RoomJoiner[]; onShowAll: (() => void) | null }) {
  if (joiners.length === 0) return null;
  const more = joiners.length - DOOR_BANNER_MOST;
  return (
    <section className="room-door-banner" aria-label={words.peopleWaitingToJoin}>
      <div className="room-door-banner-head">{words.waitingAtTheDoor(joiners.length)}</div>
      <ul className="room-joiners">
        {joiners.slice(0, DOOR_BANNER_MOST).map((joiner) => (
          <JoinerAtTheDoor key={joiner.personId} joiner={joiner} />
        ))}
      </ul>
      {more > 0 && onShowAll && (
        <button type="button" className="link room-door-banner-more" aria-haspopup="dialog" onClick={onShowAll}>
          {words.andMoreWaiting(more)}
        </button>
      )}
    </section>
  );
}

/** What a room shows before anyone writes in it: the agents you can give a task, each a tag to put in the composer, and for its owner, a way to invite people. */
function EmptyRoom({ tagsAgents, agentsToTag, onTag, onInvite }: { tagsAgents: boolean; agentsToTag: RoomAgentToTag[]; onTag: (agent: RoomAgentShown) => void; onInvite: (() => void) | null }) {
  const tagToStartId = useId();
  return (
    <section className="room-empty" aria-label={words.emptyTitle}>
      <h3>{words.emptyTitle}</h3>
      {agentsToTag.length > 0 && (
        <>
          <p id={tagToStartId}>{words.tagToStart}</p>
          <ul className="room-empty-agents" aria-labelledby={tagToStartId}>
            {agentsToTag.map((agent) => (
              <li key={agent.profileId}>
                <button type="button" className="room-empty-agent" onClick={() => onTag(agent)}>
                  <RoomAgentAvatar ownerPersonId={agent.brought?.personId ?? null} harness={agent.harness} />
                  @{agent.name}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>{tagsAgents ? words.agentsHint : words.emptyForGuest}</p>
      {onInvite && (
        <button type="button" className="room-empty-invite" onClick={onInvite}>
          {words.invitePeople}
        </button>
      )}
    </section>
  );
}

/** A person of the room as its people list shows them; one reading in a browser only reads, and keeps their role. */
function PersonListed({ roomId, personId, role, inBrowser, isHere, owns }: { roomId: string; personId: string; role: RoleShown; inBrowser: boolean; isHere: boolean; owns: boolean }) {
  const name = usePersonName(personId);
  const editableRole = owns && !inBrowser && isRoomRole(role) ? role : null;
  return (
    <li>
      <PersonAvatar personId={personId} />
      <PersonName personId={personId} />
      {inBrowser ? (
        <span className="hint room-person-in-browser">{t.shares.inBrowser}</span>
      ) : editableRole ? (
        <RoleSelect
          className="room-role-select"
          label={words.roleOf(name)}
          role={editableRole}
          onChange={(next) => connection.send({ type: "room.set-person-role", roomId, personId, role: next })}
        />
      ) : (
        role && <span className="room-role-label">{words.authorRoles[role]}</span>
      )}
      {isHere && <span className="room-here-mark" role="img" aria-label={words.isHere} data-hint={words.isHere} />}
      {owns && isRoomRole(role) && <RemovePerson roomId={roomId} personId={personId} name={name} />}
    </li>
  );
}

/**
 * "3 here" in the room's bar, which opens who is in the room, whose roles the owner changes and whom they remove there,
 * who of them is here now, and which agents work, on which model for the owner, who changes it there; the room's door
 * banner opens it too.
 */
function RoomPeople({
  room,
  agents,
  here,
  joiners,
  ownerId,
  owns,
  shown,
  onShownChange,
  onOwnProfile,
}: {
  room: Room;
  agents: RoomAgentShown[];
  here: string[];
  joiners: RoomJoiner[];
  ownerId: string | null;
  owns: boolean;
  shown: boolean;
  onShownChange: (shown: boolean) => void;
  onOwnProfile?: () => void;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => setPlacement(shown && opener.current ? placedBelowOnItsSide(opener.current) : null), [shown]);
  useClosing(placement !== null, [opener, popover], () => onShownChange(false));
  useKeptInWindow(popover, placement);
  const hereNow = new Set(here);
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="room-here-count"
        data-hint={words.peopleOfRoom}
        aria-haspopup="dialog"
        aria-expanded={placement !== null}
        onClick={() => onShownChange(!shown)}
      >
        {words.hereCount(here.length)}
        {owns && joiners.length > 0 && (
          <>
            {" "}
            <span className="room-door-waiting">{words.waitingCount(joiners.length)}</span>
          </>
        )}
      </button>
      {placement && (
        <div ref={popover} className="room-people" role="dialog" aria-label={words.peopleOfRoom} style={placement}>
          <h3>{words.people}</h3>
          <ul aria-label={words.people}>
            {peopleOfRoom(room, ownerId, here).map(({ personId, role, inBrowser }) => (
              <PersonListed key={personId} roomId={room.id} personId={personId} role={role} inBrowser={inBrowser === true} isHere={hereNow.has(personId)} owns={owns} />
            ))}
          </ul>
          {onOwnProfile && (
            <button
              type="button"
              className="link"
              onClick={() => {
                onShownChange(false);
                onOwnProfile();
              }}
            >
              {t.settings.ownProfile.title}
            </button>
          )}
          {owns && <WaitingToJoin joiners={joiners} />}
          {agents.length > 0 && (
            <>
              <h3>{words.agents}</h3>
              <ul aria-label={words.agents}>
                {agents.map(({ profileId, name, harness, brought, profile, conversation, answering, background }) => (
                  <li key={profileId} className="room-people-agent">
                    <div className="room-people-agent-line">
                      <RoomAgentAvatar ownerPersonId={brought?.personId ?? null} harness={harness} />
                      <span className="room-people-agent-name">{name}</span>
                      {brought && <BroughtMark brought={brought} />}
                      {answering !== null ? (
                        <span className="room-agent-working">{words.agentWorking}</span>
                      ) : background !== undefined ? (
                        <span className="room-agent-working is-background">{words.agentWaiting}</span>
                      ) : null}
                    </div>
                    {brought && (
                      <div className="room-people-agent-workspace" data-workspace-scope={broughtWorkspaceScope(brought)}>
                        <LineIcon shape={broughtWorkspaceScope(brought) === "own" ? "laptop" : "home"} />
                        <span>{broughtWorkspaceOf(brought)}</span>
                      </div>
                    )}
                    {owns && !brought && (
                      <div className="room-people-agent-choices">
                        <RoomAgentModelChoice room={room} profileId={profileId} agentName={name} profile={profile} conversation={conversation} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Keeps the reader's place in the room as the conversation shown above its messages comes in, or its earlier parts do.
 * They come from the host, with no handler to hold the place in before they are drawn, so it is held as they are.
 */
function usePlaceKeptAsStartedFromChanges(startedFromRevision: string, holdPlace: () => void) {
  const drawn = useRef(startedFromRevision);
  if (drawn.current === startedFromRevision) return;
  drawn.current = startedFromRevision;
  holdPlace();
}

export function RoomView({
  room,
  timeline,
  profiles,
  roomConversations,
  threadConversations,
  people,
  ownerId,
  ownerPicture,
  approvals,
  tasks,
  workspaceWaiting,
  heldChanges,
  holdsTooMany,
  sandboxSetup,
  imageFile,
  networkQuestions,
  homeDir,
  presence,
  joiners,
  muted,
  offersMute = true,
  gifSearch = DEFAULT_GIF_SEARCH_SETTING,
  you,
  onOwnProfile,
  onOpenGifSettings,
  startedFrom,
  status,
  onOpenStartedFrom,
  dispatch,
  onOpenOnCanvas,
  voteToShow = null,
  messageToShow = null,
  readsOnly = false,
}: {
  room: Room;
  timeline: RoomTimelineWithCanvas | null;
  profiles: Profile[];
  roomConversations: Conversation[];
  threadConversations: OpenConversation[];
  people: Person[];
  ownerId: string | null;
  ownerPicture: string | null;
  /** The requests the room's agents wait on, oldest first. */
  approvals: RoomApproval[];
  /** The tasks of people other than the owner that wait for an approver, oldest first. */
  tasks: RoomTaskApproval[];
  /** What agents people brought wait on for an approver, to work in the room's workspace. */
  workspaceWaiting: RoomWorkspaceApproval[];
  /** The room's agent config file changes held for the owner, oldest first. */
  heldChanges: HeldChange[];
  /** Whether its sandbox stopped as it holds as many changes as a room may. */
  holdsTooMany: boolean;
  /** How far the room's sandbox is set up, which an agent waiting for it shows. */
  sandboxSetup: SandboxSetup;
  /** The workspace's mirador-sandbox.json, while the room's sandbox is on and the workspace has one. */
  imageFile: ImageFileOfSandbox | null;
  /** The owner's questions about places the room's agents' connections wait on in its sandbox, or were refused at for now. */
  networkQuestions: NetworkQuestion[];
  homeDir: string;
  /** Who is in the room now and who of them writes, once the host said. */
  presence: RoomPresence | null;
  /** Who waits at the room's door for its owner to let them in; only the owner is told. */
  joiners: RoomJoiner[];
  /** Whether the room notifies you. */
  muted: boolean;
  offersMute?: boolean;
  gifSearch?: GifSearchSetting;
  you: string | null;
  /** Opens your own name and colour, offered with the room's people where the page has no other place for it. */
  onOwnProfile?: () => void;
  onOpenGifSettings?: () => void;
  /** The conversation the room began as, as the host last sent it, for a room that shows it above its messages. */
  startedFrom: StartedFromOpen | null;
  status: ConnectionStatus;
  /** Opens the conversation the room began as, which a person who read the share it was may still read. */
  onOpenStartedFrom?: () => void;
  dispatch: Dispatch<AppAction>;
  onOpenOnCanvas: (itemId: string) => void;
  /** The waiting question the user jumped to from the canvas, scrolled into view once per click. */
  voteToShow?: { itemId: string } | null;
  /** The room message opened from a room plugin tab, scrolled into view and highlighted once per click. */
  messageToShow?: { messageId: string } | null;
  /** Read in a browser let in to read the share the room was: no writing, reacting or replying anywhere in it. */
  readsOnly?: boolean;
}) {
  const [sidePanel, setSidePanel] = useState<
    { kind: "thread"; threadId: string } | { kind: "new-thread"; messageId: string } | { kind: "workspace" } | { kind: "threads" } | null
  >(null);
  const [peopleShown, setPeopleShown] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<{ messageId: string; location: "room" | "thread"; threadId?: string; nonce: number } | null>(null);
  const openThread = (id: string) => {
    setJumpTarget(null);
    setSidePanel({ kind: "thread", threadId: id });
  };
  const startThreadOn = (messageId: string) => {
    setJumpTarget(null);
    setSidePanel({ kind: "new-thread", messageId });
  };
  const closeSidePanel = () => {
    setJumpTarget(null);
    setSidePanel(null);
  };
  const agents = room.agents.map(({ profileId, conversationId, answering, background, model, effort, brought }): RoomAgentShown => {
    const conversation = roomConversations.find(({ id }) => id === conversationId);
    if (brought) {
      const bringer = personGoesBy(people.find(({ id }) => id === brought.personId), words.nameless);
      return { profileId, name: broughtAgentName(bringer, brought.name), harness: brought.harness, brought: { ...brought, bringer }, profile: undefined, conversation, answering, ...(background && { background }), model: { model, effort } };
    }
    const profile = profiles.find(({ id }) => id === profileId);
    return { profileId, name: profile?.name ?? words.agentGone, harness: profile?.harness, brought: undefined, profile, conversation, answering, ...(background && { background }), model: { model, effort } };
  });
  const owns = you !== null && you === ownerId;
  const openSettings = (tab?: RoomSettingsTab) => dispatch({ type: "open-overlay", overlay: { kind: "room", roomId: room.id, tab } });
  const invite = () => dispatch({ type: "open-overlay", overlay: { kind: "room-invite", roomId: room.id } });
  const activeAgentsById = new Map(agents.map((agent) => [agent.profileId, agent]));
  const savedConversationsByProfile = useMemo(() => {
    const map = new Map<string, Conversation[]>();
    for (const conversation of roomConversations) {
      if (conversation.roomId !== room.id || conversation.profileId === null) continue;
      const list = map.get(conversation.profileId) ?? [];
      list.push(conversation);
      map.set(conversation.profileId, list);
    }
    return map;
  }, [roomConversations, room.id]);
  const agentsById = useMemo(() => {
    const map = new Map<string, RoomAgentShown>();
    for (const agent of activeAgentsById.values()) {
      const saved = savedConversationsByProfile.get(agent.profileId) ?? [];
      const conversations = agent.conversation && !saved.some(({ id }) => id === agent.conversation!.id) ? [...saved, agent.conversation] : saved;
      map.set(agent.profileId, conversations.length > 0 ? { ...agent, conversations } : agent);
    }
    const rememberRemoved = (profileId: string, eventName?: string, eventHarness?: HarnessId) => {
      if (map.has(profileId)) return;
      const profile = profiles.find(({ id }) => id === profileId);
      const savedList = savedConversationsByProfile.get(profileId) ?? [];
      const saved = savedList.at(-1);
      const name = profile?.name ?? eventName;
      if (!name && !saved) return;
      map.set(profileId, {
        profileId,
        name: name ?? words.agentGone,
        harness: profile?.harness ?? eventHarness ?? saved?.harness,
        brought: undefined,
        profile,
        conversation: saved,
        ...(savedList.length > 0 && { conversations: savedList }),
        answering: null,
        model: { model: null, effort: null },
      });
    };
    const eventInfo = new Map<string, { name: string; harness?: HarnessId }>();
    if (timeline) {
      for (const message of timeline.messages) {
        if (message.agentEvent) eventInfo.set(message.agentEvent.agentId, { name: message.agentEvent.agentName, harness: message.agentEvent.harness });
        if (message.workspaceEvent && !eventInfo.has(message.workspaceEvent.agentId)) {
          eventInfo.set(message.workspaceEvent.agentId, { name: message.workspaceEvent.agentName });
        }
      }
      for (const [agentId, info] of eventInfo) rememberRemoved(agentId, info.name, info.harness);
      for (const message of timeline.messages) {
        if (writtenByAgent(message.author)) rememberRemoved(message.author.profileId);
      }
      for (const each of timeline.threads) {
        if (each.profileId !== null) rememberRemoved(each.profileId);
      }
    }
    for (const profileId of savedConversationsByProfile.keys()) rememberRemoved(profileId);
    return map;
  }, [room.agents, roomConversations, profiles, people, timeline, savedConversationsByProfile]);
  const tagsAgents = !isGuestIn(room, you);
  const agentsToTag = tagsAgents ? agents.filter(isTaggable) : [];
  const composer = useRef<RoomComposerHandle>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  useEffect(() => setEditingMessageId(null), [room.id]);
  const peopleToTag = taggablePeople(room, ownerId, people, you);
  const waitingForYou = approvals.filter(({ approvers }) => you !== null && approvers.includes(you));
  const tasksWaitingForYou = tasks.filter(({ approvers }) => you !== null && approvers.includes(you));
  const workspaceWaitingForYou = workspaceWaiting.filter(({ approvers }) => you !== null && approvers.includes(you));
  const waitedIn = threadsWaiting(approvals, workspaceWaiting);
  const networkAsked = owns ? networkQuestions.map((question) => ({ question, agentName: networkAskerName(question, room, agentsById), setting: room.sandbox })) : [];
  const humanThreadByMessage = new Map(
    (timeline?.threads ?? []).flatMap((each) => (isHumanThread(each) ? ([[each.messageId, each]] as const) : [])),
  );
  const thread =
    sidePanel?.kind === "thread"
      ? (timeline?.threads.find(({ id }) => id === sidePanel.threadId) ?? null)
      : sidePanel?.kind === "new-thread"
        ? (humanThreadByMessage.get(sidePanel.messageId) ?? null)
        : null;
  const threadId = thread?.id ?? null;
  const threadAgent = thread && thread.profileId !== null ? activeAgentsById.get(thread.profileId) : undefined;
  const threadConversationId = threadAgent?.conversation?.id ?? null;
  const keptThreadConversationIds = useMemo(() => {
    if (!thread || !timeline) return [];
    const ids = new Set<string>();
    const addForProfile = (profileId: string) => {
      const activeCid = activeAgentsById.get(profileId)?.conversation?.id;
      if (activeCid) ids.add(activeCid);
      for (const saved of savedConversationsByProfile.get(profileId) ?? []) ids.add(saved.id);
    };
    if (threadConversationId) ids.add(threadConversationId);
    if (thread.profileId !== null) addForProfile(thread.profileId);
    for (const message of messagesOfThread(timeline, thread)) {
      if (message.id === thread.messageId && thread.profileId !== null) continue;
      if (writtenByAgent(message.author)) addForProfile(message.author.profileId);
      if (message.id !== thread.messageId) {
        for (const profileId of message.tags) addForProfile(profileId);
      }
    }
    return [...ids];
  }, [thread, timeline, threadConversationId, agentsById, savedConversationsByProfile]);
  const keptThreadKey = keptThreadConversationIds.join(" ");
  useEffect(() => dispatch({ type: "keep-thread-conversations", conversationIds: keptThreadConversationIds }), [keptThreadKey]);
  const messageWriters = useMemo(() => ({ people, ownerId, ownerPicture, you }), [people, ownerId, ownerPicture, you]);
  const messagesById = new Map(timeline?.messages.map((message) => [message.id, message]));
  const shown = timeline?.messages.filter(shownInRoom) ?? [];
  const editLastInRoom = () => {
    const last = shown.findLast((message) => editableBy(message, you));
    if (!last) return false;
    setEditingMessageId(last.id);
    return true;
  };
  const finishRoomEdit = () => {
    setEditingMessageId(null);
    requestAnimationFrame(() => composer.current?.focus());
  };
  const canvasOfAnswers = useMemo(
    () =>
      timeline
        ? canvasItemsOfAnswers(timeline.messages, timeline.canvas, (profileId) => {
            const agent = room.agents.find((each) => each.profileId === profileId);
            const savedIds = (savedConversationsByProfile.get(profileId) ?? []).map(({ id }) => id);
            const activeId = agent?.brought ? agentStandIn(room.id, profileId) : agent?.conversationId;
            if (savedIds.length === 0) return activeId ?? agentStandIn(room.id, profileId);
            return activeId && !savedIds.includes(activeId) ? [...savedIds, activeId] : savedIds;
          })
        : new Map<string, CanvasItem[]>(),
    [timeline, room.id, room.agents, savedConversationsByProfile],
  );
  const authorOf = useMemo(() => roomCanvasAuthorOf(room, profiles, people, words.nameless), [room, profiles, people]);
  const votesOf = new Map(timeline?.votes.map((votes): [string, RoomQuestionVotes] => [votes.itemId, votes]));
  const [highlightedVoteId, setHighlightedVoteId] = useState<string | null>(null);
  const voteOn = (item: AskItem) => (
    <RoomVote
      key={item.id}
      roomId={room.id}
      item={item}
      votes={votesOf.get(item.id)}
      you={you}
      takesOwnWords={owns || approvesIn(room, you) || !room.peoplesTasksWait}
      asker={authorOf(item) ?? undefined}
      onShowOnCanvas={item.status === "waiting" ? () => onOpenOnCanvas(item.id) : undefined}
      highlighted={highlightedVoteId === item.id}
    />
  );
  const canOpenBroughtWork = (profileId: string) => {
    const agent = activeAgentsById.get(profileId);
    return shownInAnotherMirador() && agent?.brought !== undefined && you !== null && agent.brought.personId === you;
  };
  const pending = timeline ? workPending(timeline, room.agents) : [];
  const underWay = workUnderWay(pending, activeAgentsById, waitedIn, timeline?.workspaceCalls ?? [], timeline?.broughtSteps ?? [], timeline?.broughtActivities ?? [], sandboxSetup);
  const underWayByThread = new Map<string, WorkUnderWayItem>();
  for (const item of underWay) {
    if (!underWayByThread.has(item.thread.id)) underWayByThread.set(item.thread.id, item);
  }
  const latestShownInThread = new Map<string, string>();
  for (const message of shown) {
    if (message.threadId !== null) latestShownInThread.set(message.threadId, message.id);
  }
  const lastShown = shown.at(-1);
  const inlineActiveByMessage = new Map<string, WorkUnderWayItem[]>();
  const inlineThreadsAdded = new Set<string>();
  for (const item of underWay) {
    if (inlineThreadsAdded.has(item.thread.id)) continue;
    const anchorId = item.message.threadId === null ? item.message.id : (latestShownInThread.get(item.thread.id) ?? item.thread.messageId);
    if (anchorId === lastShown?.id) continue;
    inlineThreadsAdded.add(item.thread.id);
    const list = inlineActiveByMessage.get(anchorId) ?? [];
    list.push(item);
    inlineActiveByMessage.set(anchorId, list);
  }
  const threadSummaries = timeline ? roomThreadsSummary(timeline, pending) : [];
  const messageCountByThread = new Map(threadSummaries.map(({ thread: each, messageCount }) => [each.id, messageCount]));
  const activeThreadsCount = threadSummaries.filter(({ pending: each }) => each !== undefined).length;
  const referenceIndex = useMemo(() => (timeline ? buildRoomReferenceIndex(timeline) : null), [timeline]);
  const peopleById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const agentNameById = useMemo(() => new Map([...agentsById.values()].map((agent) => [agent.profileId, agent.name])), [agentsById]);
  const authorNameOf = (author: RoomAuthor) =>
    writtenByAgent(author)
      ? (agentNameById.get(author.profileId) ?? words.agentGone)
      : personGoesBy(peopleById.get(author.personId), words.nameless);
  const referenceCandidates = useMemo<RoomReferenceSuggestion[]>(() => {
    if (!timeline || !referenceIndex) return [];
    const threadItems: RoomReferenceSuggestion[] = [];
    for (const summary of threadSummaries) {
      const seq = referenceIndex.canonicalSeqByThreadId.get(summary.thread.id) ?? summary.root?.seq;
      if (seq === undefined) continue;
      const human = isHumanThread(summary.thread);
      const label = human
        ? (summary.root ? authorNameOf(summary.root.author) : words.humanThread)
        : (agentNameById.get(summary.thread.profileId!) ?? words.agentGone);
      const snippet = summary.root ? threadPromptSnippet(summary.root, human ? undefined : label, 70) : "";
      threadItems.push({
        kind: "thread",
        seq,
        token: `thread #${seq}`,
        label,
        snippet,
        threadId: summary.thread.id,
        messageCount: summary.messageCount,
      });
    }
    const messageItems: RoomReferenceSuggestion[] = [];
    for (let i = timeline.messages.length - 1; i >= 0; i--) {
      const message = timeline.messages[i]!;
      if (isRoomSystemEvent(message)) continue;
      const inThreadSeq =
        message.threadId !== null && !shownInRoom(message)
          ? referenceIndex.canonicalSeqByThreadId.get(message.threadId)
          : undefined;
      messageItems.push({
        kind: "message",
        seq: message.seq,
        token: `#${message.seq}`,
        label: authorNameOf(message.author),
        snippet: cutWithEllipsis(oneLine(roomMessageTextOrGif(message)), 70),
        ...(inThreadSeq !== undefined && { inThreadSeq }),
      });
    }
    return [...threadItems, ...messageItems];
  }, [timeline, referenceIndex, peopleById, agentNameById]);
  const [highlighted, setHighlighted] = useState<{ messageId: string; nonce: number } | null>(null);
  const highlightedMessageId = highlighted?.messageId ?? null;
  const jumpNonce = useRef(0);
  const flashHighlightedMessage = (messageId: string, nonce: number) => {
    setHighlighted({ messageId, nonce });
  };
  const clearJumpTarget = (nonce: number) => {
    setJumpTarget((current) => (current?.nonce === nonce ? null : current));
  };
  useEffect(() => {
    if (!highlighted) return;
    const timer = window.setTimeout(() => setHighlighted((current) => (current?.nonce === highlighted.nonce ? null : current)), 1800);
    return () => window.clearTimeout(timer);
  }, [highlighted]);
  const jumpToReference = (ref: RoomReference) => {
    if (!referenceIndex) return;
    const resolved = resolveRoomReference(ref, referenceIndex);
    if (!resolved) return;
    const nonce = ++jumpNonce.current;
    if (resolved.kind === "thread" && resolved.thread) {
      openThread(resolved.thread.id);
      setJumpTarget({ messageId: resolved.message.id, location: "thread", threadId: resolved.thread.id, nonce });
      flashHighlightedMessage(resolved.message.id, nonce);
      return;
    }
    if (shownInRoom(resolved.message)) {
      setJumpTarget({ messageId: resolved.message.id, location: "room", nonce });
      flashHighlightedMessage(resolved.message.id, nonce);
      return;
    }
    if (resolved.thread) {
      openThread(resolved.thread.id);
      setJumpTarget({ messageId: resolved.message.id, location: "thread", threadId: resolved.thread.id, nonce });
      flashHighlightedMessage(resolved.message.id, nonce);
    }
  };
  const jumpToMessage = (message: RoomMessage) => jumpToReference({ kind: "message", seq: message.seq, text: `#${message.seq}` });
  const jumpToReferenceRef = useRef(jumpToReference);
  jumpToReferenceRef.current = jumpToReference;
  const referenceIndexRef = useRef(referenceIndex);
  referenceIndexRef.current = referenceIndex;
  const openThreadRef = useRef(openThread);
  openThreadRef.current = openThread;
  useEffect(
    () =>
      onParentRoomJump((request) => {
        if (request.roomId !== room.id) return;
        const index = referenceIndexRef.current;
        if (request.threadSeq !== undefined && request.threadSeq !== null && index) {
          const resolvedThread = resolveRoomReference({ kind: "thread", seq: request.threadSeq }, index);
          if (resolvedThread?.thread) {
            const targetMessage = request.messageSeq != null ? index.messagesBySeq.get(request.messageSeq) : undefined;
            const messageId = targetMessage && (targetMessage.id === resolvedThread.thread.messageId || targetMessage.threadId === resolvedThread.thread.id) ? targetMessage.id : resolvedThread.message.id;
            const nonce = ++jumpNonce.current;
            openThreadRef.current(resolvedThread.thread.id);
            setJumpTarget({ messageId, location: "thread", threadId: resolvedThread.thread.id, nonce });
            flashHighlightedMessage(messageId, nonce);
            return;
          }
        }
        if (request.messageSeq !== undefined && request.messageSeq !== null) {
          jumpToReferenceRef.current({ kind: "message", seq: request.messageSeq, text: `#${request.messageSeq}` });
        }
      }),
    [room.id],
  );
  const insertRoomReference = (token: string) => composer.current?.insertReference(token);
  const roomReferences = useMemo<RoomReferencesProvided | null>(() => {
    if (!referenceIndex) return null;
    return {
      hasMessage: (seq) => referenceIndex.messagesBySeq.has(seq),
      hasThread: (seq) => threadForSeq(seq, referenceIndex) !== undefined,
      describe: (ref) => {
        const resolved = resolveRoomReference(ref, referenceIndex);
        if (!resolved) return null;
        if (resolved.kind === "thread" && resolved.thread) {
          const root = referenceIndex.messagesById.get(resolved.thread.messageId) ?? resolved.message;
          const human = isHumanThread(resolved.thread);
          const label = human
            ? authorNameOf(root.author)
            : (agentNameById.get(resolved.thread.profileId!) ?? words.agentGone);
          const snippet = threadPromptSnippet(root, human ? undefined : label, 80);
          return {
            label: words.jumpToThread(ref.seq),
            hint: words.threadReferencePreview(ref.seq, label, snippet),
          };
        }
        const author = authorNameOf(resolved.message.author);
        const snippet = cutWithEllipsis(oneLine(roomMessageTextOrGif(resolved.message)), 80);
        return {
          label: words.jumpToMessage(ref.seq),
          hint: words.referencePreview(ref.seq, author, snippet),
        };
      },
      onJump: (ref) => jumpToReferenceRef.current(ref),
    };
  }, [referenceIndex, peopleById, agentNameById]);
  const writing = presence?.writing ?? [];
  const { ref: roomTimeline, onScroll, holdPlace: holdRoomPlace, rememberPlace: rememberRoomPlace, unpin: unpinRoom, awayFromLatest, jumpToLatest } = useScrollAnchor();
  const threadTimelineHandle = useRef<ThreadTimelineHandle>({ threadId: null, element: null, rememberPlace: () => {} });
  const [threadTimelineVersion, bumpThreadTimeline] = useReducer((count: number) => count + 1, 0);
  const registerThreadTimeline = useCallback((handle: ThreadTimelineHandle | null) => {
    threadTimelineHandle.current = handle ?? { threadId: null, element: null, rememberPlace: () => {} };
    bumpThreadTimeline();
  }, []);
  const threadConversationsRevision = threadConversations.map(({ conversationId, loaded, events }) => `${conversationId}:${loaded ? 1 : 0}:${events.length}`).join("|");
  const startedFromShown = room.startedFrom?.inRoom && startedFrom?.roomId === room.id ? startedFrom.opened : null;
  const startedFromRevision = startedFromShown ? `${startedFromShown.loaded ? 1 : 0}:${startedFromShown.events.length}` : "";
  usePlaceKeptAsStartedFromChanges(startedFromRevision, holdRoomPlace);
  const find = useRoomFind({
    timeline,
    roomTimelineRef: roomTimeline,
    rememberRoomPlace,
    openThreadId: threadId,
    openThread,
    threadTimelineHandle,
    threadTimelineVersion,
    threadConversationsRevision,
    startedFromRevision,
    endingOf: answerEnding,
  });
  useEffect(() => {
    if (!jumpTarget || jumpTarget.location !== "room") return;
    const { messageId, nonce } = jumpTarget;
    const frame = requestAnimationFrame(() => {
      const container = roomTimeline.current;
      const entry = container?.querySelector(`[data-room-message="${CSS.escape(messageId)}"]`);
      if (container && entry instanceof HTMLElement) scrollToRoomNode(container, entry, unpinRoom);
      clearJumpTarget(nonce);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTarget?.nonce, jumpTarget?.location, jumpTarget?.messageId]);
  useEffect(() => {
    if (!voteToShow) return;
    const frame = requestAnimationFrame(() => {
      const container = roomTimeline.current;
      const card = container?.querySelector(`[data-item-id="${CSS.escape(voteToShow.itemId)}"]`);
      if (container && card instanceof HTMLElement) scrollToRoomNode(container, card, unpinRoom);
    });
    setHighlightedVoteId(voteToShow.itemId);
    const timer = window.setTimeout(() => setHighlightedVoteId((current) => (current === voteToShow.itemId ? null : current)), 1600);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [voteToShow]);
  useEffect(() => {
    if (!messageToShow) return;
    const nonce = ++jumpNonce.current;
    setJumpTarget({ messageId: messageToShow.messageId, location: "room", nonce });
    flashHighlightedMessage(messageToShow.messageId, nonce);
  }, [messageToShow]);
  const { stopFor, stopForWork } = useRoomAgentStops(room, agents, agentsById, owns, you);
  const main = (
    <>
      <header className="chat-header room-header" data-pane-bar>
        <LayoutToggles />
        <h2 className="room-title"># {room.name}</h2>
        {agents.length > 0 && (
          <ul className="room-agents" aria-label={words.agents}>
            {agents.map((agent) => (
              <AgentChip
                key={agent.profileId}
                room={room}
                agent={agent}
                showsModel={owns && !agent.brought}
                owns={owns}
                answersWorkspace={owns || approvesIn(room, you)}
                stop={stopFor(agent)}
                onOpenWork={canOpenBroughtWork(agent.profileId) ? () => askParentToOpenBroughtWork({ roomId: room.id, agentId: agent.profileId }) : undefined}
              />
            ))}
          </ul>
        )}
        <div className="room-header-actions">
          {timeline && timeline.workspaceCalls.length > 0 && (
            <button
              type="button"
              className="room-workspace-activity-button"
              aria-pressed={sidePanel?.kind === "workspace"}
              onClick={() => setSidePanel((current) => (current?.kind === "workspace" ? null : { kind: "workspace" }))}
            >
              {words.workspaceActivityCount(timeline.workspaceCalls.length)}
            </button>
          )}
          {threadSummaries.length > 0 && (
            <button
              type="button"
              className={`room-threads-button${activeThreadsCount > 0 ? " has-active" : ""}`}
              aria-pressed={sidePanel?.kind === "threads"}
              onClick={() => setSidePanel((current) => (current?.kind === "threads" ? null : { kind: "threads" }))}
            >
              {activeThreadsCount > 0 && <span className="room-working-dot" aria-hidden="true" />}
              {words.threadsCount(threadSummaries.length, activeThreadsCount)}
            </button>
          )}
          {owns && room.sandbox.on && (
            <button type="button" className="room-sandboxed" data-hint={words.sandboxedHint} onClick={() => openSettings("sandbox")}>
              <LineIcon shape="shield" />
              {words.sandboxed}
            </button>
          )}
          {presence && (
            <RoomPeople room={room} agents={agents} here={presence.here} joiners={joiners} ownerId={ownerId} owns={owns} shown={peopleShown} onShownChange={setPeopleShown} onOwnProfile={onOwnProfile} />
          )}
          <button
            type="button"
            className="icon room-find-button find-trigger"
            aria-label={t.chat.header.find}
            data-hint={hints.findInRoom}
            data-shortcut={shortcutKeys().find}
            onClick={find.open}
          >
            <LineIcon shape="find" />
          </button>
          {offersMute && <MuteToggle roomId={room.id} muted={muted} />}
          {owns && (
            <button type="button" className="room-invite-button" onClick={invite}>
              {words.inviteSomeone}
            </button>
          )}
          {owns && (
            <button type="button" className="icon room-settings-button" aria-label={words.editRoom} data-hint={words.editRoom} onClick={() => openSettings()}>
              <LineIcon shape="sliders" />
            </button>
          )}
        </div>
      </header>
      {find.query !== null && <FindBar find={find} placeholder={words.findPlaceholder} />}
      {owns && <DoorBanner joiners={joiners} onShowAll={presence ? () => setPeopleShown(true) : null} />}
      {room.startedFrom && !room.startedFrom.inRoom && onOpenStartedFrom && (
        <p className="room-started-from" data-hint={t.shares.startedFromHint}>
          {t.shares.startedFrom}{" "}
          <button type="button" className="link" onClick={onOpenStartedFrom}>
            {room.startedFrom.title || t.shares.untitled}
          </button>
        </p>
      )}
      <div className="timeline room-timeline" ref={roomTimeline} onScroll={onScroll}>
        {room.startedFrom?.inRoom && <StartedFromInRoom room={room} startedFrom={startedFrom} status={status} onOpen={onOpenStartedFrom} />}
        {!timeline && <div className="notice-line">{words.loading}</div>}
        {timeline && shown.length === 0 && <EmptyRoom tagsAgents={tagsAgents} agentsToTag={agentsToTag} onTag={(agent) => composer.current?.tag(agent)} onInvite={owns ? invite : null} />}
        {shown.map((message, index) => {
          if (message.workspaceEvent) return <WorkspaceDecisionEntry key={message.id} message={message} agentsById={agentsById} highlighted={highlightedMessageId === message.id} />;
          if (message.agentEvent) return <AgentEventEntry key={message.id} message={message} highlighted={highlightedMessageId === message.id} />;
          const madeOnCanvas = shownCanvasItemsOfAnswer(canvasOfAnswers.get(message.id) ?? []);
          const answered = message.answers === undefined ? undefined : messagesById.get(message.answers);
          const quoted = quotedInRoom(message, shown[index - 1], messagesById);
          const answeringAgentId = writtenByAgent(message.author) ? message.author.profileId : null;
          const callsForAnswer = timeline ? workspaceCallsOfAnswer(timeline, message) : [];
          const inlineActive = inlineActiveByMessage.get(message.id) ?? [];
          const inlineActiveThreadIds = new Set(inlineActive.map(({ thread: activeThread }) => activeThread.id));
          const humanThread = message.threadId === null ? humanThreadByMessage.get(message.id) : undefined;
          const threadsOnMessage = message.threadId === null && timeline ? timeline.threads.filter((each) => each.messageId === message.id) : [];
          const unsharedThreadAnswers =
            timeline && threadsOnMessage.length > 0
              ? threadsOnMessage.flatMap((each) =>
                  messagesOfThread(timeline, each).filter((entry) => entry.id !== each.messageId && entry.answers !== undefined && !entry.sharedInRoom),
                )
              : [];
          const threadCanvasItems = unsharedThreadAnswers.flatMap((entry) => shownCanvasItemsOfAnswer(canvasOfAnswers.get(entry.id) ?? []));
          const allCanvasItems = [...madeOnCanvas, ...threadCanvasItems];
          const unsharedThreadCalls = timeline ? unsharedThreadAnswers.flatMap((entry) => workspaceCallsOfAnswer(timeline, entry)) : [];
          const openWork =
            answeringAgentId !== null && canOpenBroughtWork(answeringAgentId)
              ? () => askParentToOpenBroughtWork({ roomId: room.id, agentId: answeringAgentId, ...(answered && { messageSeq: answered.seq }) })
              : undefined;
          const sharedFromThreadSeq =
            message.threadId !== null && message.sharedInRoom
              ? (referenceIndex?.canonicalSeqByThreadId.get(message.threadId) ?? undefined)
              : undefined;
          return (
            <RoomEntry
              key={message.id}
              message={message}
              answered={answered}
              quoted={quoted}
              agentsById={agentsById}
              highlighted={highlightedMessageId === message.id}
              editing={editingMessageId === message.id}
              onInsertReference={insertRoomReference}
              onJumpToMessage={jumpToMessage}
              onReplyInThread={message.threadId === null && !humanThread ? () => startThreadOn(message.id) : undefined}
              onStartEdit={editableBy(message, you) ? () => setEditingMessageId(message.id) : undefined}
              onSaveEdit={(next) => {
                editMessageIn(room.id, message.id, next);
                finishRoomEdit();
              }}
              onCancelEdit={finishRoomEdit}
              sharedFromThreadSeq={sharedFromThreadSeq}
              onOpenSharedThread={message.threadId !== null && message.sharedInRoom ? () => openThread(message.threadId!) : undefined}
            >
              {callsForAnswer.length > 0 && message.threadId && <WorkspaceActivityLine calls={callsForAnswer} onOpenThread={() => openThread(message.threadId!)} />}
              {unsharedThreadCalls.length > 0 && threadsOnMessage[0] && (
                <WorkspaceActivityLine calls={unsharedThreadCalls} onOpenThread={() => openThread(threadsOnMessage[0]!.id)} />
              )}
              {allCanvasItems.length > 0 && <CanvasLine items={allCanvasItems} onOpen={onOpenOnCanvas} />}
              {allCanvasItems.filter(isAsk).map(voteOn)}
              {inlineActive.map((work) => (
                <InlineActiveThread
                  key={work.key}
                  work={work}
                  messageCount={messageCountByThread.get(work.thread.id)}
                  isOpen={threadId === work.thread.id}
                  onOpen={() => openThread(work.thread.id)}
                />
              ))}
              {timeline &&
                threadsOnMessage
                  .filter((each) => !inlineActiveThreadIds.has(each.id))
                  .map((each) => {
                    const entries = messagesOfThread(timeline, each);
                    const replies = entries.filter((entry) => entry.id !== each.messageId);
                    if (replies.length === 0 && !isHumanThread(each)) return null;
                    const latest = replies.findLast((entry) => !standsForNoTurn(entry)) ?? replies.at(-1);
                    const openThreadWork =
                      each.profileId !== null && canOpenBroughtWork(each.profileId)
                        ? () => askParentToOpenBroughtWork({ roomId: room.id, agentId: each.profileId!, messageSeq: message.seq })
                        : undefined;
                    return (
                      <RoomThreadSummaryCard
                        key={each.id}
                        thread={each}
                        latest={latest}
                        agentsById={agentsById}
                        messageCount={entries.length}
                        isOpen={threadId === each.id}
                        onOpen={() => openThread(each.id)}
                        onOpenWork={openThreadWork}
                      />
                    );
                  })}
              {message.threadId !== null && message.sharedInRoom && (
                <ThreadLink
                  messageCount={messageCountByThread.get(message.threadId)}
                  isOpen={threadId === message.threadId}
                  onOpen={() => openThread(message.threadId!)}
                  onOpenWork={openWork}
                />
              )}
            </RoomEntry>
          );
        })}
        {timeline && questionsOfNoAnswer(timeline.canvas, canvasOfAnswers).map(voteOn)}
        <WritingLine writing={writing} threadId={null} you={you} />
      </div>
      {awayFromLatest && <JumpToLatest onJump={jumpToLatest} />}
      {underWay.length > 0 && (
        <section className="room-active-dock" aria-label={words.activeWork}>
          <div className="room-active-dock-head">
            <span className="room-active-dock-title">{words.activeWorkCount(underWay.length)}</span>
            {threadSummaries.length > 0 && (
              <button
                type="button"
                className="link"
                aria-pressed={sidePanel?.kind === "threads"}
                onClick={() => setSidePanel((current) => (current?.kind === "threads" ? null : { kind: "threads" }))}
              >
                {words.threads}
              </button>
            )}
          </div>
          <div className="room-active-dock-list">
            {underWay.map((work) => {
              const openWork = canOpenBroughtWork(work.profileId)
                ? () => askParentToOpenBroughtWork({ roomId: room.id, agentId: work.profileId, messageSeq: work.message.seq })
                : undefined;
              const showTask = (work.background !== undefined || work.message.id !== lastShown?.id) && work.snippet !== "";
              const showProgress = work.progress && work.text !== work.baseText ? work.progress : null;
              return (
                <ThreadLink
                  key={work.key}
                  text={work.baseText}
                  active={work.active}
                  waiting={work.waiting}
                  waitingBackground={work.background !== undefined}
                  progress={showProgress}
                  startedAt={work.startedAt}
                  originSeq={work.message.seq}
                  onJumpToOrigin={() => jumpToMessage(work.message)}
                  taskSnippet={showTask ? work.snippet : undefined}
                  messageCount={messageCountByThread.get(work.thread.id)}
                  isOpen={threadId === work.thread.id}
                  onOpen={() => openThread(work.thread.id)}
                  onOpenWork={openWork}
                  stop={stopForWork(work)}
                />
              );
            })}
          </div>
        </section>
      )}
      {owns && <ImageFileChangedCard of={imageFile} />}
      {owns && <HeldChangeCard changes={heldChanges} holdsTooMany={holdsTooMany} agentName={(profileId) => agentsById.get(profileId)?.name ?? nameOf(profiles, profileId)} countOf={words.approvalPosition} homeDir={homeDir} />}
      <ApprovalStrip approvals={waitingForYou} tasks={tasksWaitingForYou} workspace={workspaceWaitingForYou} network={networkAsked} agentsById={agentsById} you={you} />
      {readsOnly ? (
        <ReadsOnlyLine />
      ) : (
        <RoomComposer
          key={roomDraftKey(room.id)}
          ref={composer}
          roomId={room.id}
          draftKey={roomDraftKey(room.id)}
          owns={owns}
          gifSearch={gifSearch}
          placeholder={tagsAgents ? words.placeholder(room.name) : words.guestPlaceholder(room.name)}
          agents={agentsToTag}
          people={peopleToTag}
          referenceCandidates={referenceCandidates}
          onSend={(text, tags, gif, imageIds) => {
            writeIn(room.id, text, tags, null, gif, undefined, imageIds);
            jumpToLatest();
          }}
          onEditLast={editLastInRoom}
          onOpenGifSettings={onOpenGifSettings}
          tellWriting={tellWritingIn(room.id, null)}
        />
      )}
    </>
  );
  const openThreadSeq = thread ? (referenceIndex?.canonicalSeqByThreadId.get(thread.id) ?? messagesById.get(thread.messageId)?.seq ?? null) : null;
  const threadJumpTarget =
    jumpTarget && jumpTarget.location === "thread" && thread && jumpTarget.threadId === thread.id
      ? jumpTarget
      : null;
  const side =
    sidePanel?.kind === "workspace" && timeline ? (
      <WorkspaceActivityPanel
        calls={timeline.workspaceCalls}
        agentNameOf={(agentId) => agentsById.get(agentId)?.name ?? words.agentGone}
        onOpenThread={openThread}
        onClose={closeSidePanel}
      />
    ) : sidePanel?.kind === "threads" && timeline ? (
      <ThreadsPanel
        summaries={threadSummaries}
        underWayByThread={underWayByThread}
        agentsById={agentsById}
        canonicalSeqByThreadId={referenceIndex?.canonicalSeqByThreadId ?? EMPTY_THREAD_SEQS}
        openThreadId={threadId}
        onOpenThread={openThread}
        onClose={closeSidePanel}
      />
    ) : timeline && ((thread && isHumanThread(thread)) || (sidePanel?.kind === "new-thread" && messagesById.has(sidePanel.messageId))) ? (
      <HumanThreadColumn
        key={thread ? thread.id : `new:${sidePanel?.kind === "new-thread" ? sidePanel.messageId : ""}`}
        roomId={room.id}
        thread={thread}
        threadSeq={openThreadSeq}
        root={thread ? messagesById.get(thread.messageId) : sidePanel?.kind === "new-thread" ? messagesById.get(sidePanel.messageId) : undefined}
        timeline={timeline}
        underWay={underWay}
        threadConversations={threadConversations}
        agentsById={agentsById}
        agentsToTag={agentsToTag}
        tagsAgents={tagsAgents}
        waitingForYou={waitingForYou}
        workspaceCalls={timeline.workspaceCalls}
        broughtSteps={timeline.broughtSteps}
        workspaceWaitingForYou={workspaceWaitingForYou}
        you={you}
        owns={owns}
        gifSearch={gifSearch}
        onOpenGifSettings={onOpenGifSettings}
        onlyReads={!owns}
        peopleToTag={peopleToTag}
        referenceCandidates={referenceCandidates}
        writing={writing}
        inSandbox={owns && room.sandbox.on}
        jumpMessageTarget={threadJumpTarget}
        onJumpHandled={clearJumpTarget}
        highlightedMessageId={highlightedMessageId}
        onInsertRoomReference={insertRoomReference}
        onJumpToMessage={jumpToMessage}
        stopForWork={stopForWork}
        onRegisterTimeline={registerThreadTimeline}
        onClose={closeSidePanel}
      />
    ) : thread && timeline ? (
      <ThreadColumn
        key={thread.id}
        thread={thread}
        threadSeq={openThreadSeq}
        timeline={timeline}
        pending={pending}
        agent={threadAgent ?? null}
        threadConversations={threadConversations}
        agentsById={agentsById}
        agentsToTag={agentsToTag}
        waitedIn={waitedIn}
        waitingForYou={waitingForYou}
        workspaceCalls={timeline.workspaceCalls}
        sandboxSetup={sandboxSetup}
        broughtSteps={timeline.broughtSteps}
        broughtActivities={timeline.broughtActivities}
        workspaceWaitingForYou={workspaceWaitingForYou}
        answersWorkspace={owns || approvesIn(room, you)}
        you={you}
        owns={owns}
        gifSearch={gifSearch}
        onOpenGifSettings={onOpenGifSettings}
        followsUp={tagsAgents}
        onlyReads={!owns}
        peopleToTag={peopleToTag}
        referenceCandidates={referenceCandidates}
        writing={writing}
        inSandbox={owns && room.sandbox.on}
        sandbox={
          owns && room.sandbox.on && threadAgent && !threadAgent.brought
            ? { owner: roomSandbox(room.id), setting: room.sandbox, questions: networkQuestions.filter(({ conversationId }) => conversationId === threadConversationId) }
            : null
        }
        jumpMessageTarget={threadJumpTarget}
        onJumpHandled={clearJumpTarget}
        highlightedMessageId={highlightedMessageId}
        onInsertRoomReference={insertRoomReference}
        onJumpToMessage={jumpToMessage}
        stopForWork={stopForWork}
        onRegisterTimeline={registerThreadTimeline}
        onClose={closeSidePanel}
      />
    ) : null;
  const roomCustomEmojis = useMemo<RoomCustomEmojisProvided>(() => {
    const list = room.customEmojis ?? [];
    return {
      roomId: room.id,
      list,
      byName: new Map(list.map((emoji) => [emoji.name, emoji])),
      owns,
    };
  }, [room.id, room.customEmojis, owns]);
  return (
    <MessageWriters.Provider value={messageWriters}>
      <RoomCustomEmojisContext.Provider value={roomCustomEmojis}>
        <RoomReferencesContext.Provider value={roomReferences}>
          <RoomReadsOnly.Provider value={readsOnly}>
            <MatchesFind.Provider value={find.matches}>
              <ConversationWithSide main={main} side={side} />
            </MatchesFind.Provider>
          </RoomReadsOnly.Provider>
        </RoomReferencesContext.Provider>
      </RoomCustomEmojisContext.Provider>
    </MessageWriters.Provider>
  );
}

/** The room's canvas: its agents' pages, plugin items, open apps and questions, newest in front, which everyone in the room reads there and votes on in the room. */
export function RoomCanvas({
  room,
  profiles,
  people,
  items,
  shown,
  assetsOrigin,
  homeDir,
  canvasViews,
  openApps,
  installedApps,
  appDocuments,
  roomTabs = NO_WORKSPACE_TABS,
  itemToShow,
  shownFile,
  onCloseFile,
  readOnly,
  canActOnPlugins = true,
  canRunAppTasks = true,
  canActOnRoomTabs = true,
  onOpenRoomMessage,
  onShowInRoom,
  onHide,
  onPopOut,
  onDock,
}: {
  room: Room;
  profiles: Profile[];
  people: Person[];
  items: CanvasItem[];
  shown: boolean;
  assetsOrigin: string;
  homeDir: string;
  canvasViews: Record<string, string>;
  openApps: OpenApp[];
  installedApps: InstalledApp[];
  appDocuments: Record<string, AppDocumentState>;
  roomTabs?: WorkspacePluginTab[];
  itemToShow: { itemId: string } | null;
  shownFile?: ShownFile;
  onCloseFile?: (canvasId: string) => void;
  readOnly: boolean;
  canActOnPlugins?: boolean;
  canRunAppTasks?: boolean;
  canActOnRoomTabs?: boolean;
  onOpenRoomMessage?: (messageId: string) => void;
  onShowInRoom?: (itemId: string) => void;
  onHide?: () => void;
  onPopOut?: () => void;
  onDock?: () => void;
}) {
  const authorOf = useMemo(() => roomCanvasAuthorOf(room, profiles, people, words.nameless), [room, profiles, people]);
  const apps = useMemo<WorkspaceApps>(
    () => ({ open: roomOpenApps(room, openApps), elsewhere: [], installed: installedApps, documents: appDocuments }),
    [room, openApps, installedApps, appDocuments],
  );
  const promptForPluginItem = (item: PluginCanvasItem, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) throw new Error("The message is empty.");
    const agent = room.agents.find(({ profileId, conversationId }) => conversationId === item.conversationId || agentStandIn(room.id, profileId) === item.conversationId);
    if (!agent) throw new Error("That agent is no longer in the room.");
    if (!connection.send({ type: "room.write", roomId: room.id, text: trimmed, tags: [agent.profileId], threadId: null })) {
      throw new Error("Mirador is not connected.");
    }
  };
  const promptForApp = (openApp: OpenApp, text: string, images: unknown) => {
    if (Array.isArray(images) && images.length > 0) throw new Error("Sending images from an app isn't supported in a room.");
    const trimmed = text.trim();
    if (!trimmed) throw new Error("The message is empty.");
    const agent = room.agents.find(({ profileId, conversationId }) => conversationId === openApp.conversationId || agentStandIn(room.id, profileId) === openApp.conversationId);
    if (!agent) throw new Error("That agent is no longer in the room.");
    if (!connection.send({ type: "room.write", roomId: room.id, text: appPromptText(openApp, trimmed), tags: [agent.profileId], threadId: null })) {
      throw new Error("Mirador is not connected.");
    }
  };
  return (
    <div className="kept-canvas" style={{ display: shown ? "contents" : "none" }}>
      <CanvasShown.Provider value={shown}>
        <CanvasPanel
          conversationId={room.id}
          items={items}
          plan={null}
          edits={NO_EDITS}
          assetsOrigin={assetsOrigin}
          homeDir={homeDir}
          changesRefreshPoint={0}
          apps={apps}
          workspaceTabs={roomTabs}
          workspaceId={undefined}
          canvasViews={canvasViews}
          onHide={onHide}
          onPopOut={onPopOut}
          onDock={onDock}
          inRoom
          readOnly={readOnly}
          canActOnPlugins={canActOnPlugins}
          canRunAppTasks={canRunAppTasks}
          canActOnRoomTabs={canActOnRoomTabs}
          onOpenRoomMessage={onOpenRoomMessage}
          onPluginPrompt={promptForPluginItem}
          onAppPrompt={promptForApp}
          itemToShow={itemToShow}
          shownFile={shownFile}
          onCloseFile={onCloseFile}
          authorOf={authorOf}
          onShowInRoom={onShowInRoom}
        />
      </CanvasShown.Provider>
    </div>
  );
}

const NO_EDITS: EditRequest[] = [];
const NO_WORKSPACE_TABS: WorkspacePluginTab[] = [];
const EMPTY_THREAD_SEQS: ReadonlyMap<string, number> = new Map();
