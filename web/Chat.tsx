import type { ToolCallContent } from "@agentclientprotocol/sdk/unstable";
import { flushSync } from "react-dom";
import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction, type ToggleEvent } from "react";
import { modelLabel } from "../shared/claude-models.ts";
import { hasBegun } from "../shared/conversation-begun.ts";
import { textsOf } from "../shared/find.ts";
import { allInputTokens, formatTokens, type SubagentUsage } from "../shared/subagent-usage.ts";
import {
  harnessLabels,
  harnessRewinds,
  type AsyncTask,
  type AsyncTaskState,
  type Conversation,
  type DelegatedReply,
  type HarnessId,
  type JobWait,
  type PendingPermissionRequest,
  type Person,
  type PlanUsageAlert,
  type Profile,
  type PromptTemplate,
  type QueuedMessage,
  type StoredEvent,
  type UsageLimitWait,
} from "../shared/model.ts";
import { markInitials } from "../shared/marks.ts";
import { personGoesBy } from "../shared/people.ts";
import { pastelVariables } from "./pastels.ts";
import { titlesOfPlugins, toolTitlesOfPlugins, usePluginsOff } from "./plugin-settings.ts";
import { readableToolTitle as readableToolTitleOf } from "../shared/tool-title.ts";
import { panelCommandLine, refusedPanelCommand } from "../shared/panel-commands.ts";
import { adjacentPlaceholder, placeholdersIn, type TextRange } from "../shared/prompt-templates.ts";
import { commandShownClosed, outputStartsOpen } from "../shared/shell-output.ts";
import type { ShareCounts } from "../shared/shares.ts";
import { replyReadingOf } from "../shared/spoken-replies.ts";
import { awaitingDelivery, outputOf, type UserCommand } from "../shared/user-commands.ts";
import { speaksReplies, type VoiceSettings } from "../shared/voice.ts";
import type { VoiceEngineStatus } from "../shared/voice-engine.ts";
import type { ClientMessage } from "../shared/protocol.ts";
import { parseAnsi, plainTextOf } from "./ansi.ts";
import { ESC_AGAIN_MS, escapeAction, useEscStops, type EscStops } from "./esc-stop.ts";
import { harnessSteers, useEnterWhileBusy, type EnterWhileBusy } from "./busy-sending.ts";
import { connection } from "./connection.ts";
import { setAgentUpdateNotices, useAgentsWithoutUpdateNotices } from "./agent-update-notices.ts";
import { isUpdatableHarness } from "../shared/agent-updates.ts";
import type { BroughtTaskWaiting } from "../shared/brought-agents.ts";
import { MessageImages, PastedImages, useComposerImages } from "./ComposerImages.tsx";
import { goesInAsImage, useDroppedFiles } from "./dropped-files.ts";
import { DictateButton, DictationLines, useDictation } from "./Dictation.tsx";
import { ComposerGrip } from "./ComposerGrip.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { useComposerHeightIn } from "./composer-height.ts";
import { ConversationTitle } from "./ConversationTitle.tsx";
import { linesCutShort, useCutShort } from "./cut-short.tsx";
import { FavouriteStar } from "./FavouriteStar.tsx";
import { lineDiff } from "./diff.ts";
import { CodeText } from "./CodeText.tsx";
import { rowWordChanges } from "./word-diff.ts";
import { answerPermission, EditCounts, PermissionOptions } from "./EditApproval.tsx";
import { useEditsInCanvas } from "./edits-in-canvas.ts";
import { isRawOutputOnHost } from "../shared/low-data.ts";
import { FindBar, MatchesFind, useFind } from "./FindBar.tsx";
import { useDragToReorder } from "./drag-to-reorder.ts";
import { useEarlierHistory, type EarlierHistory } from "./earlier-history.ts";
import { openFile } from "./open-file.ts";
import { EditInEditorButton } from "./EditInEditor.tsx";
import { useOwnMessageSteps } from "./own-messages.ts";
import { changeDraftText, joinDrafts, useDraft } from "./drafts.ts";
import { onWordsForComposer } from "./tab-handoffs.ts";
import { useStoppedMessageEdit } from "./edit-stopped.ts";
import { isLoginCommand, requestLogin, requestSandboxSignIn } from "./login-request.ts";
import { requestProgram } from "./program-request.ts";
import { usePluginCommands } from "./plugin-commands.tsx";
import { AskToRevert, UndoButton } from "./Revert.tsx";
import { HighlightedText, MarkdownText, SlackMessageText } from "./Markdown.tsx";
import { enterSends, FormattedBox } from "./FormattedBox.tsx";
import { useMessageBox } from "./message-box.ts";
import { FormatBarToggle } from "./FormatBar.tsx";
import { ReadAloud, ReadsRepliesAloud } from "./ReadAloud.tsx";
import { CopyReply, TimelineNow } from "./CopyReply.tsx";
import { replyEnds, type ReplyEnd } from "../shared/replies.ts";
import { workspaceSandbox } from "../shared/sandbox.ts";
import { turnEnds, turnStarts } from "../shared/timeline-turns.ts";
import { askedInBroughtTask, BROUGHT_AGENT_ROLE, parseRoomCatchUp, roomMessageSeqInBroughtTask } from "../shared/rooms.ts";
import { awaitSpokenReply, forgetSpokenReply, readWhenSpokenTurnEnds, stopReading, stopReadingIn } from "./reply-player.ts";
import { canFork } from "./actions.ts";
import { hints, statusHints } from "./hints.ts";
import { formatNumber, locale, t } from "./i18n/index.ts";
import { useMentionMenu } from "./MentionMenu.tsx";
import { useClosing } from "./BarMenu.tsx";
import { EmojiPicker } from "./EmojiPicker.tsx";
import { useEmojiShortcodeMenu } from "./EmojiShortcodeMenu.tsx";
import { LineIcon } from "./LineIcon.tsx";
import { usePromptHistory } from "./PromptHistory.ts";
import { revealPlainBoxText } from "./plain-box-reveal.ts";
import { TemplateFinder, TemplatePicker } from "./PromptTemplates.tsx";
import { useSlashCommandMenu } from "./SlashCommandMenu.tsx";
import { noSuggestions } from "./SuggestionList.tsx";
import { movedCaretToLineEdge } from "./line-edge-keys.ts";
import { findsTemplate, keyLabels, shortcutKeys } from "./shortcuts.ts";
import { commandLineOf, isShellCommand, shellCommandOf } from "./shell.ts";
import { useShellOutputStyle } from "./shell-output.ts";
import { endSpokenConversation, followSpokenConversation, spokenConversationIn } from "./spoken-conversation.ts";
import { Statusline } from "./Statusline.tsx";
import type { AppAction, OpenConversation } from "./state.ts";
import { isPending, reminderCommandIn, reminderFromCommand } from "../shared/reminders.ts";
import { openReminderPicker, reminderTimeText, setReminder } from "./reminders.ts";
import { sideChatQuestionIn } from "../shared/side-chats.ts";
import { SendToMainChat, SideChatHeader } from "./SideChat.tsx";
import { askInSideChat, setSideChatStartError, sideChatParentOf, startSideChat, toggleSideChat, useSideChatsShown } from "./side-chats.ts";
import { ReminderBanner } from "./ReminderViews.tsx";
import { useSubagentUsage } from "./subagent-usage.ts";
import {
  approvalsWaiting,
  authorOf,
  buildTimeline,
  contentText,
  runsInBackground,
  startsAuthorGroup,
  stepsAtWork,
  stepsRunning,
  subagentEndedAt,
  subagentInput,
  subagentAsking,
  subagentsAround,
  subagentsIn,
  subagentState,
  timelineWithStreamedText,
  toolCallsAwaitingPermission,
  writtenByAPerson,
  type AgentNoticeBlock,
  type Author,
  type PermissionBlock,
  type SubagentBlock,
  type SubagentState,
  type TimelineBlock,
  type ToolBlock,
} from "../shared/timeline.ts";
import type { NoticeAbout } from "../shared/notices.ts";
import { noticeText } from "./notice-text.ts";
import { errorText } from "./problem-text.ts";
import { statusDetailOf } from "./status-detail.ts";
import { formatClockTime, formatDuration, formatFullTime } from "./timestamps.ts";
import { useSpellCheck } from "./spell-check.ts";
import { useTypingAidAttributes } from "./typing-aids.ts";
import { FullscreenToggle, PaneGrip } from "./Workspace.tsx";
import { LayoutToggles } from "./LayoutToggles.tsx";
import { ConversationSettingsPopover, ConversationSettingsToggle, useConversationSettings } from "./ConversationSettings.tsx";
import { HeldChangeCard } from "./Sandbox.tsx";
import { ImageFileChangedCard } from "./SandboxImageFile.tsx";
import { SetupCard } from "./SandboxSetupSteps.tsx";
import { ConversationSandboxMenu, openWorkspaceSandbox, type ConversationSandbox } from "./WorkspaceSandbox.tsx";
import { TurnNetworkLine, TurnsReachedOfTimeline, useTurnsReached, type SandboxOfConversation } from "./TurnNetworkLine.tsx";
import type { ForkOrigin } from "./fork-origin.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.chat;

/** The settings of the sandbox the conversation's agent runs in: its room's, where it works for one, else its workspace's. */
const openSandboxOf = (dispatch: Dispatch<AppAction>, { roomId, workspaceId }: Conversation) =>
  roomId === undefined ? openWorkspaceSandbox(dispatch, workspaceId) : dispatch({ type: "open-overlay", overlay: { kind: "room", roomId, tab: "sandbox" } });

/** A command Claude Code opens a panel for only in its own terminal gets one there, on the conversation's profile. */
const requestPanelCommand = (conversationId: string, line: string) => requestProgram({ type: "terminal.open-panel-command", conversationId, line });

export const isBusy = (conversation: Conversation) => conversation.status === "running" || conversation.status === "starting";

/** How long a graceful stop is given before the button offers to kill the wedged agent process. */
const STOP_FORCE_GRACE_MS = 3000;

function HeaderIcon({ shape }: { shape: "find" | "fork" | "clock" | "chat" }) {
  const paths = {
    find: <path d="M7 2.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 0 1 0-9ZM10.3 10.3L13.5 13.5" />,
    fork: (
      <>
        <circle cx="5" cy="3.5" r="1.5" />
        <circle cx="11" cy="3.5" r="1.5" />
        <circle cx="5" cy="12.5" r="1.5" />
        <path d="M5 5v6M11 5v1.5a2.5 2.5 0 0 1-2.5 2.5H7a2 2 0 0 0-2 2" />
      </>
    ),
    clock: <path d="M8 2.25a5.75 5.75 0 1 1 0 11.5a5.75 5.75 0 0 1 0-11.5ZM8 5v3.25l2.25 1.5" />,
    chat: <path d="M3.25 3h9.5c.7 0 1.25.55 1.25 1.25v5.5c0 .7-.55 1.25-1.25 1.25H7.5L4.5 13.5V11H3.25C2.55 11 2 10.45 2 9.75v-5.5C2 3.55 2.55 3 3.25 3Z" />,
  };
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {paths[shape]}
    </svg>
  );
}

function ChatHeader({
  conversation,
  profiles,
  runningSubagents,
  onShowRunningSubagent,
  onFind,
  onFork,
  onRemind,
  onSideChat,
  sideChatShown,
  forkable,
  begun,
  sandbox,
  onOpenSandbox,
  shareBadge,
  onShare,
  forkOrigin,
  onOpenConversation,
}: {
  conversation: Conversation;
  profiles: Profile[];
  runningSubagents: number;
  onShowRunningSubagent: () => void;
  onFind: () => void;
  onFork: () => void;
  onRemind: () => void;
  shareBadge: ShareCounts | null;
  /** Missing for a conversation that can't be shared on its own, as one working for a room. */
  onShare?: () => void;
  /** Null for a side chat shown on its own, which has no column beside it. */
  onSideChat: (() => void) | null;
  sideChatShown: boolean;
  forkable: boolean;
  begun: boolean;
  sandbox: ConversationSandbox;
  onOpenSandbox: () => void;
  forkOrigin: ForkOrigin | null;
  onOpenConversation: (conversationId: string) => void;
}) {
  const statusDetail = statusDetailOf(conversation, sandbox.setup);
  const settings = useConversationSettings();
  return (
    <header className="chat-header" data-pane-bar>
      <div className="title-row">
        <div className="title-line">
          <LayoutToggles />
          <PaneGrip pane="conversation" />
          <h2>
            <ConversationTitle conversation={conversation} startEditingOn="click" className="conversation-name" />
          </h2>
          <FavouriteStar conversation={conversation} />
          <span className={`badge status-${conversation.status}`} data-hint={statusHints[conversation.status]}>
            {words.status[conversation.status]}
          </span>
          {runningSubagents > 0 && (
            <button type="button" className="subagents-running" data-hint={hints.subagentsRunning} onClick={onShowRunningSubagent}>
              ◐ {words.header.subagentsRunning(runningSubagents)}
            </button>
          )}
          {conversation.openInTerminal && (
            <span className={`badge terminal-${conversation.openInTerminal}`} data-hint={hints.inTerminal}>
              {words.header.inTerminal(words.terminalActivity[conversation.openInTerminal])}
            </span>
          )}
          {onShare && shareBadge !== null && (
            <button type="button" className={`shared-badge${shareBadge.waiting > 0 ? " has-waiting" : ""}`} data-hint={t.shares.sharedHint} onClick={onShare}>
              {t.shares.sharedBadge(shareBadge.readers)}
              {shareBadge.waiting > 0 && ` · ${t.rooms.waitingCount(shareBadge.waiting)}`}
            </button>
          )}
          <span className="header-actions">
            {(sandbox.sandboxed || sandbox.outside) && <ConversationSandboxMenu conversation={conversation} sandboxed={sandbox.sandboxed} setting={sandbox.setting} onOpenSettings={onOpenSandbox} />}
            <ConversationSettingsToggle conversation={conversation} profiles={profiles} settings={settings} />
            {conversation.bypassPermissions && (
              <span className="yolo-on" data-hint={hints.yoloOn}>
                YOLO
              </span>
            )}
            <button type="button" className="icon header-icon find-trigger" aria-label={words.header.find} data-hint={hints.find} data-shortcut={shortcutKeys().find} onClick={onFind}>
              <HeaderIcon shape="find" />
            </button>
            {onSideChat && (
              <button
                type="button"
                className={`icon header-icon side-chat-toggle ${sideChatShown ? "set" : ""}`}
                aria-label={t.sideChat.headerButton}
                aria-pressed={sideChatShown}
                data-hint={hints.sideChatToggle}
                data-shortcut={shortcutKeys().sideChat}
                onClick={onSideChat}
              >
                <HeaderIcon shape="chat" />
              </button>
            )}
            <button type="button" className="icon header-icon fork-conversation" aria-label={words.header.fork} data-hint={hints.fork} disabled={!forkable} onClick={() => onFork()}>
              <HeaderIcon shape="fork" />
            </button>
            <button
              type="button"
              className={`icon header-icon remind-conversation ${isPending(conversation.reminder) ? "set" : ""}`}
              aria-label={t.reminders.headerButton}
              data-hint={t.reminders.headerHint}
              data-shortcut={shortcutKeys().remind}
              onClick={onRemind}
            >
              <HeaderIcon shape="clock" />
            </button>
            <FullscreenToggle pane="conversation" />
          </span>
        </div>
      </div>
      {forkOrigin && <ForkOriginLine origin={forkOrigin} onOpenConversation={onOpenConversation} />}
      {statusDetail && <div className={conversation.busyWith ? "status-detail busy" : "status-detail"}>{statusDetail}</div>}
      <ConversationSettingsPopover conversation={conversation} profiles={profiles} begun={begun} settings={settings} sandboxAllowed={sandbox.sandboxed ? sandbox.sandboxPlugins : null} workspacePlugins={sandbox.sandboxed ? null : (sandbox.workspacePlugins ?? null)} sandbox={sandbox} />
    </header>
  );
}

function ForkOriginLine({ origin: { title, conversationId }, onOpenConversation }: { origin: ForkOrigin; onOpenConversation: (conversationId: string) => void }) {
  return (
    <p className="fork-origin" data-hint={conversationId ? hints.forkOrigin : hints.forkOriginDeleted}>
      {words.header.forkedFrom}{" "}
      {conversationId ? (
        <button type="button" className="link" onClick={() => onOpenConversation(conversationId)}>
          {title}
        </button>
      ) : (
        <span>{title}</span>
      )}
    </p>
  );
}

export function DiffView({ path, oldText, newText }: { path: string; oldText?: string | null; newText: string }) {
  const lines = useMemo(() => lineDiff(oldText, newText), [oldText, newText]);
  const wordChanges = useMemo(() => rowWordChanges(lines), [lines]);
  return (
    <div className="diff">
      <div className="diff-path">{path}</div>
      <pre>
        {lines.map((line, index) => (
          <div key={index} className={`diff-${line.kind}`}>
            {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
            {wordChanges[index] ? <CodeText text={line.text} spans={undefined} changes={wordChanges[index]} /> : line.text}
          </div>
        ))}
      </pre>
    </div>
  );
}

function ToolContent({ content }: { content: ToolCallContent }) {
  switch (content.type) {
    case "content": {
      const text = contentText(content.content);
      const unwrapped = text.match(/^<subagent[^>]*>\n?([\s\S]*?)\n?<\/subagent>$/)?.[1] ?? text;
      return <pre className="tool-output">{unwrapped}</pre>;
    }
    case "diff":
      return <DiffView path={content.path} oldText={content.oldText} newText={content.newText} />;
    case "terminal":
      return <pre className="tool-output">{words.tool.terminal(content.terminalId)}</pre>;
  }
}

const rawJsonText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** No value at all, or an empty one, as `{}` for a tool that takes no parameters. */
const holdsNothing = (value: unknown) => value === undefined || value === null || value === "" || (typeof value === "object" && Object.keys(value).length === 0);

function RawJson({ label, value }: { label: string; value: unknown }) {
  if (holdsNothing(value)) return null;
  return (
    <details className="raw">
      <summary>{label}</summary>
      <pre>{rawJsonText(value)}</pre>
    </details>
  );
}

/** A tool call's raw output repeats what the call shows, often at length, so the page asks the host for it when shown. */
function RawOutput({ block, conversationId }: { block: ToolBlock; conversationId: string }) {
  const [shown, setShown] = useState(false);
  const [fetched, setFetched] = useState<{ of: unknown; rawOutput: unknown } | null>(null);
  const onHost = isRawOutputOnHost(block.rawOutput);
  const current = fetched?.of === block.rawOutput ? fetched : null;
  useEffect(() => {
    if (!onHost || !shown || current) return;
    const requestId = randomId();
    const asked = block.rawOutput;
    const stopListening = connection.onMessage((message) => {
      if (message.type === "tool-raw-output.got" && message.requestId === requestId) setFetched({ of: asked, rawOutput: message.rawOutput });
    });
    connection.send({ type: "tool-raw-output.get", requestId, conversationId, toolCallId: block.toolCallId });
    return stopListening;
  }, [onHost, shown, current !== null, block.rawOutput]);
  if (!onHost) return <RawJson label={words.tool.output} value={block.rawOutput} />;
  return (
    <details className="raw" data-fetched={current ? "" : undefined} onToggle={(event) => setShown(event.currentTarget.open)}>
      <summary>{words.tool.output}</summary>
      <pre>{current ? rawJsonText(current.rawOutput) : words.tool.loading}</pre>
    </details>
  );
}

const readableToolTitle = (block: ToolBlock) => readableToolTitleOf(block.title, toolTitlesOfPlugins(), block.rawInput);

export const statusIcons: Record<string, string> = { pending: "○", in_progress: "◐", completed: "●", failed: "✕" };

const StepsAtWork = createContext<ReadonlySet<string>>(new Set());

function useShownStatus(block: ToolBlock) {
  const atWork = useContext(StepsAtWork).has(block.toolCallId);
  return atWork ? "in_progress" : (block.status ?? "pending");
}

const PREVIEW_LINES = 8;

const ToolCallsAwaitingPermission = createContext<ReadonlySet<string>>(new Set());

/** Whether the canvas, in view, shows the diffs of edits waiting for permission, so their chat cards can stay small. */
const CanvasShowsEdits = createContext(false);

/** Whether the agent is at work in the conversation, so a failed turn cannot be tried again yet. */
const ConversationBusy = createContext(false);

/** Read by someone other than the machine's owner: nothing in the timeline then acts on the conversation or opens files on the owner's machine. */
const OnlyReadsTimeline = createContext(false);
const SandboxSignInContext = createContext({ inSandbox: false, profileSandboxSignedIn: false });
/** Who writes the messages, who reads them, and the picture the owner set, or null: their initials or the person icon stand in. */
export const MessageWriters = createContext<{ people: Person[]; ownerId: string | null; ownerPicture: string | null; you: string | null }>({ people: [], ownerId: null, ownerPicture: null, you: null });

function usePerson(personId: string | null) {
  const { people } = useContext(MessageWriters);
  return people.find(({ id }) => id === personId);
}

const lastPathSegment = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

export function CommandLine({ command, directory }: { command: string; directory?: string | null }) {
  return (
    <div className="shell-command">
      <span className="shell-prompt" data-hint={directory ?? undefined}>
        {directory ? `${lastPathSegment(directory)} $` : "$"}
      </span>
      <span className="shell-typed highlighted-code">
        <HighlightedText code={command} language="bash" />
      </span>
    </div>
  );
}

export function TerminalOutput({ output, finished, awaitingPermission }: { output: string; finished: boolean; awaitingPermission: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const lines = output ? output.split("\n") : [];
  const matchesFind = useContext(MatchesFind);
  const foldedLinesMatch = matchesFind?.(lines.slice(PREVIEW_LINES).join("\n")) ?? false;
  const hiddenCount = expanded || foldedLinesMatch ? 0 : Math.max(0, lines.length - PREVIEW_LINES);
  if (lines.length === 0) {
    const quiet = finished ? words.tool.noOutput : awaitingPermission ? words.tool.waitingForApproval : words.tool.running;
    return <div className="shell-quiet">{quiet}</div>;
  }
  return (
    <>
      <pre className="shell-output">{lines.slice(0, lines.length - hiddenCount).join("\n")}</pre>
      {hiddenCount > 0 && (
        <button type="button" className="shell-more" onClick={() => setExpanded(true)}>
          {words.tool.showMoreLines(hiddenCount)}
        </button>
      )}
      {expanded && lines.length > PREVIEW_LINES && (
        <button type="button" className="shell-more" onClick={() => setExpanded(false)}>
          {words.tool.showLess}
        </button>
      )}
    </>
  );
}

function ShellCard({ block }: { block: ToolBlock }) {
  const { command, description, output, exitCode, directory } = shellCommandOf(block);
  const style = useShellOutputStyle();
  const status = useShownStatus(block);
  const failed = status === "failed" || (exitCode !== null && exitCode !== 0);
  const finished = status === "completed" || status === "failed";
  const awaitingPermission = useContext(ToolCallsAwaitingPermission).has(block.toolCallId);
  const commandLine = <CommandLine command={command} directory={directory} />;
  return (
    <details className={`shell tool-${status}`} open={outputStartsOpen(style, failed)}>
      <summary>
        <div className="shell-header">
          <span className="tool-status">{statusIcons[status]}</span>
          <span className="shell-description">{description ?? words.tool.shellCommand}</span>
          {failed && <span className="shell-exit">{exitCode !== null ? words.tool.exit(exitCode) : words.tool.failed}</span>}
        </div>
        {commandShownClosed(style) && <div className="shell-body">{commandLine}</div>}
      </summary>
      <div className={`shell-body ${commandShownClosed(style) ? "below-command" : ""}`}>
        {!commandShownClosed(style) && commandLine}
        {(status !== "pending" || awaitingPermission) && <TerminalOutput output={output} finished={finished} awaitingPermission={awaitingPermission} />}
      </div>
    </details>
  );
}

function commandDelivery({ delivery, ended }: UserCommand) {
  if (delivery === "sent") return words.commandDelivery.sent;
  if (delivery === "dropped") return words.commandDelivery.dropped;
  return ended ? words.commandDelivery.withNextMessage : words.commandDelivery.withNextMessageOnceFinished;
}

/** A command the user ran with `!` in the message box. */
function CommandCard({ command, conversationId }: { command: UserCommand; conversationId: string }) {
  const status = !command.ended ? "in_progress" : command.exitCode === 0 ? "completed" : "failed";
  const output = useMemo(() => plainTextOf(parseAnsi(outputOf(command))).trimEnd(), [command]);
  const stop = () => connection.send({ type: "conversation.stop-command", conversationId, commandId: command.commandId });
  const onlyReads = useContext(OnlyReadsTimeline);
  return (
    <div className={`shell user-command tool-${status}`}>
      <div className="shell-header">
        <span className="tool-status">{statusIcons[status]}</span>
        <span className="shell-description" data-hint={hints.commandDelivery}>
          {commandDelivery(command)}
        </span>
        {status === "failed" && <span className="shell-exit">{command.exitCode === null ? words.tool.stopped : words.tool.exit(command.exitCode)}</span>}
        {!command.ended && !onlyReads && (
          <button type="button" className="link stop-command" onClick={stop}>
            {words.tool.stop}
          </button>
        )}
      </div>
      <div className="shell-body">
        <CommandLine command={command.command} />
        <TerminalOutput output={output} finished={command.ended} awaitingPermission={false} />
      </div>
    </div>
  );
}

function ToolLocation({ path, line, conversationId }: { path: string; line: number | null | undefined; conversationId: string }) {
  const onlyReads = useContext(OnlyReadsTimeline);
  const shown = `${path}${line ? `:${line}` : ""}`;
  if (onlyReads) return <span className="location">{shown}</span>;
  return (
    <span className="file-link-edit">
      <button type="button" className="location" data-hint={hints.openFile} onClick={() => openFile(conversationId, path)}>
        {shown}
      </button>
      <EditInEditorButton conversationId={conversationId} file={path} />
    </span>
  );
}

function ToolCard({ block, conversationId }: { block: ToolBlock; conversationId: string }) {
  const status = useShownStatus(block);
  const { drawsWork, drawWork, drawOnceOpened } = useDrawnWork(block);
  if (isShellCommand(block)) return <ShellCard block={block} />;
  return (
    <details className={`tool tool-${status}`} onToggle={drawOnceOpened}>
      <summary onClick={drawWork}>
        <span className="tool-status">{statusIcons[status]}</span>
        <span className="tool-title">{readableToolTitle(block)}</span>
      </summary>
      {block.locations.length > 0 && (
        <div className="locations">
          {block.locations.map((location, index) => (
            <Fragment key={index}>
              {index > 0 && ", "}
              <ToolLocation path={location.path} line={location.line} conversationId={conversationId} />
            </Fragment>
          ))}
        </div>
      )}
      {drawsWork && (
        <>
          {block.content.map((content, index) => (
            <ToolContent key={index} content={content} />
          ))}
          <RawJson label={words.tool.input} value={block.rawInput} />
          <RawOutput block={block} conversationId={conversationId} />
        </>
      )}
    </details>
  );
}

const SubagentStates = createContext<ReadonlyMap<string, SubagentState>>(new Map());

const subagentIcons: Record<SubagentState, string> = { running: "◐", done: "●", failed: "✕", stopped: "■" };

function useClock(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** Whether the element stands taller than the conversation's view, so that its top is out of sight while its end is in it. */
function useTallerThanTimeline(ref: RefObject<HTMLElement | null>) {
  const [taller, setTaller] = useState(false);
  useEffect(() => {
    const element = ref.current;
    const timeline = element?.closest(".timeline");
    if (!element || !timeline) return;
    const observer = new ResizeObserver(() => setTaller(element.offsetHeight > timeline.clientHeight));
    observer.observe(element);
    observer.observe(timeline);
    return () => observer.disconnect();
  }, [ref]);
  return taller;
}

/** The subagent the user asked to see, after those it works within, outermost first: their cards open, at its latest work. */
const SubagentToShow = createContext<readonly string[] | null>(null);

/**
 * A tool call's card, a subagent's too, draws its work from the first time it opens, and while find has a match in it:
 * the cards nobody opened would hold hundreds of thousands of elements, as a subagent followed for hours or edits that
 * carry whole files do, which slow the whole page. The click that opens a card draws it first: drawn once open, it
 * would pass for new content and pull a reader at the bottom down.
 */
function useDrawnWork(block: ToolBlock) {
  const [everOpened, setEverOpened] = useState(false);
  const askedFor = useContext(SubagentToShow)?.includes(block.toolCallId) ?? false;
  if (askedFor && !everOpened) setEverOpened(true);
  const matchesFind = useContext(MatchesFind);
  const drawsWork = everOpened || (matchesFind !== null && textsOf(block).some(matchesFind));
  const drawWork = () => setEverOpened(true);
  const drawOnceOpened = (event: ToggleEvent<HTMLDetailsElement>) => event.currentTarget.open && drawWork();
  return { drawsWork, drawWork, drawOnceOpened };
}

function SubagentCard({ block, conversationId, harness }: { block: SubagentBlock; conversationId: string; harness: HarnessId }) {
  const card = useRef<HTMLDetailsElement>(null);
  const { drawsWork, drawWork, drawOnceOpened } = useDrawnWork(block);
  const closesAtItsEnd = useTallerThanTimeline(card);
  const close = () => {
    card.current!.open = false;
    card.current!.scrollIntoView({ block: "nearest" });
  };
  const state = useContext(SubagentStates).get(block.toolCallId) ?? "done";
  const now = useClock(state === "running");
  const { subagent_type, model, prompt } = subagentInput(block);
  const calls = block.subagent.blocks.filter((child) => child.kind === "tool");
  const latestCall = calls.at(-1);
  const awaitingPermission = useContext(ToolCallsAwaitingPermission);
  const atWork = useMemo(() => (state === "running" ? stepsAtWork(block.subagent.blocks, awaitingPermission) : new Set<string>()), [state, block.subagent.blocks, awaitingPermission]);
  const facts = [
    typeof subagent_type === "string" && subagent_type,
    typeof model === "string" && model,
    words.subagent.calls(calls.length),
    formatDuration((state === "running" ? now : subagentEndedAt(block)) - block.at),
    runsInBackground(block) && words.subagent.inBackground,
  ].filter(Boolean);
  return (
    <details ref={card} className={`tool subagent subagent-${state}`} data-tool-call-id={block.toolCallId} onToggle={drawOnceOpened}>
      <summary onClick={drawWork}>
        <span className="tool-status" aria-label={words.subagent.state[state]}>
          {subagentIcons[state]}
        </span>
        <span className="subagent-label">{words.subagent.label}</span>
        <span className="subagent-task">{subagentTask(block)}</span>
        <span className="subagent-facts">{facts.join(" · ")}</span>
        {state === "running" && latestCall && <span className="subagent-now">{words.subagent.now(readableToolTitle(latestCall))}</span>}
      </summary>
      {drawsWork && (
        <>
          {typeof prompt === "string" && (
            <details className="raw subagent-prompt">
              <summary>{words.tool.prompt}</summary>
              <pre>{prompt}</pre>
            </details>
          )}
          <StepsAtWork.Provider value={atWork}>
            <div className="subagent-work">
              {block.subagent.blocks.map((child) => (
                <TimelineEntry key={child.key} block={child} conversationId={conversationId} harness={harness} canRewind={false} />
              ))}
            </div>
          </StepsAtWork.Provider>
          {block.content.map((content, index) => (
            <ToolContent key={index} content={content} />
          ))}
          <RawJson label={words.tool.input} value={block.rawInput} />
          <RawOutput block={block} conversationId={conversationId} />
        </>
      )}
      {closesAtItsEnd && (
        <button type="button" className="link subagent-close" onClick={close}>
          {words.subagent.close}
        </button>
      )}
    </details>
  );
}

/** Where a subagent's work has got to: its latest entry, or its card while it has done nothing yet. */
const latestWorkIn = (card: HTMLDetailsElement) => card.querySelector(":scope > .subagent-work > :last-child") ?? card;

const subagentTask = (block: SubagentBlock) => {
  const { description, prompt } = subagentInput(block);
  if (typeof description === "string" && description) return description;
  if (typeof prompt === "string" && prompt) return prompt.split("\n")[0]!.slice(0, 80);
  return readableToolTitle(block);
};

const tokensHint = ({ cacheReadTokens, cacheWriteTokens, inputTokens }: SubagentUsage) =>
  hints.subagentTokens(formatTokens(cacheReadTokens), formatTokens(cacheWriteTokens), formatTokens(inputTokens));

/** Pinned under the conversation while subagents work, however far the timeline has moved on since they started. */
function RunningSubagents({ conversationId, subagents, onShow }: { conversationId: string; subagents: SubagentBlock[]; onShow: (block: SubagentBlock) => void }) {
  const now = useClock(true);
  const spentBySubagent = useSubagentUsage(
    conversationId,
    subagents.map(({ toolCallId }) => toolCallId),
  );
  return (
    <div className="running-subagents" role="status" aria-label={words.subagent.atWork}>
      {subagents.map((block) => {
        const { subagent_type, model: requestedModel } = subagentInput(block);
        const spent = spentBySubagent[block.toolCallId];
        const model = spent?.model ?? (typeof requestedModel === "string" ? requestedModel : null);
        const facts = [typeof subagent_type === "string" && subagent_type, model && modelLabel(model), spent && words.subagent.tokens(formatTokens(allInputTokens(spent)), formatTokens(spent.outputTokens)), formatDuration(now - block.at)];
        const latestCall = block.subagent.blocks.filter((child) => child.kind === "tool").at(-1);
        return (
          <button key={block.toolCallId} type="button" className="running-subagent" data-hint={hints.runningSubagent} onClick={() => onShow(block)}>
            <span className="subagent-pulse" />
            <span className="subagent-task">{subagentTask(block)}</span>
            <span className="subagent-facts" data-hint={spent ? tokensHint(spent) : undefined}>
              {facts.filter(Boolean).join(" · ")}
            </span>
            {latestCall && <span className="subagent-now">{words.subagent.now(readableToolTitle(latestCall))}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** The approvals the conversation waits for whose cards are out of the timeline's view: scrolled away, or not loaded. */
function useApprovalsOutOfView(timelineRef: RefObject<HTMLDivElement | null>, waiting: PermissionBlock[], firstLoaded: number) {
  const [inView, setInView] = useState<ReadonlySet<string>>(new Set());
  const waitingIds = waiting.map(({ permissionId }) => permissionId).join(" ");
  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline || !waitingIds) return;
    const cards = timeline.querySelectorAll<HTMLElement>(".permission.pending[data-permission-id]");
    const visible = new Set<string>();
    if (cards.length === 0) setInView(visible);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const { permissionId } = (target as HTMLElement).dataset;
          if (!permissionId) continue;
          if (isIntersecting) visible.add(permissionId);
          else visible.delete(permissionId);
        }
        setInView(new Set(visible));
      },
      { root: timeline },
    );
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [timelineRef, waitingIds, firstLoaded]);
  return waiting.filter(({ permissionId }) => !inView.has(permissionId));
}

function ApprovalsWaiting({ approvals, timeline, onShow }: { approvals: PermissionBlock[]; timeline: TimelineBlock[]; onShow: (approval: PermissionBlock) => void }) {
  const now = useClock(true);
  return (
    <div className="approvals-waiting" role="status" aria-label={words.permission.approvalsWaiting}>
      {approvals.map((approval) => {
        const asker = subagentAsking(timeline, approval);
        const facts = [asker && words.permission.askedBy(subagentTask(asker)), words.permission.waiting(formatDuration(now - approval.at))];
        return (
          <button key={approval.permissionId} type="button" className="approval-waiting" data-hint={hints.approvalWaiting} onClick={() => onShow(approval)}>
            <span className="approval-subject">{words.permission.needed(permissionSubject(approval.toolCall))}</span>
            <span className="approval-facts">{facts.filter(Boolean).join(" · ")}</span>
          </button>
        );
      })}
    </div>
  );
}

function permissionSubject(toolCall: PermissionBlock["toolCall"]) {
  if (toolCall.kind !== "execute") return toolCall.title ?? words.permission.toolCall;
  const input = toolCall.rawInput as { description?: unknown; toolSummary?: unknown } | null | undefined;
  const description = input?.description ?? input?.toolSummary;
  return typeof description === "string" ? description : words.permission.runShellCommand;
}

/** A waiting request's title as its conversation shows it. */
export const pendingPermissionNeeded = ({ toolKind, title, description }: PendingPermissionRequest) =>
  words.permission.needed(toolKind === "execute" ? (description ?? words.permission.runShellCommand) : title);

function InfoLine({ text }: { text: string }) {
  return (
    <div className="info-line">
      <MarkdownText text={text} />
    </div>
  );
}

/**
 * A newer release of the agent, with a button that runs its updater as a `!` command would, so the update shows below,
 * and one that stops such notices for that agent, which also takes this one away.
 */
function UpdateAvailableLine({ about, conversationId }: { about: Extract<NoticeAbout, { kind: "update-available" }>; conversationId: string }) {
  const withoutNotices = useAgentsWithoutUpdateNotices();
  const { harness } = about;
  if (!isUpdatableHarness(harness) || withoutNotices.includes(harness)) return null;
  const agent = harnessLabels[harness];
  return (
    <div className="notice-line update-available-line">
      <span>{noticeText(about)}</span>
      <button type="button" data-hint={hints.updateAgent(about.command)} onClick={() => connection.send({ type: "conversation.update-agent", conversationId, harness })}>
        {words.notice.updateAgent(agent)}
      </button>
      <button type="button" data-hint={hints.dontCareAboutUpdates(agent)} onClick={() => setAgentUpdateNotices(harness, false)}>
        {words.notice.dontCare}
      </button>
    </div>
  );
}

/** What an agent's notice update said: one line, and when it brought detail, a line that folds the detail away and keeps its line breaks. */
function AgentNoticeLine({ block }: { block: AgentNoticeBlock }) {
  const loudness = block.severity === "warning" || block.severity === "error" ? block.severity : "info";
  const lines = block.description ? block.description.split("\n") : [];
  const spoken = block.severity === "error" ? words.notice.error : block.severity === "warning" ? words.notice.warning : null;
  const severityForScreenReaders = spoken && <span className="visually-hidden">{spoken}: </span>;
  if (lines.length < 2)
    return (
      <div className={`agent-notice ${loudness}`}>
        {severityForScreenReaders}
        {block.title}
        {block.description ? `: ${block.description}` : ""}
      </div>
    );
  return (
    <details className={`agent-notice ${loudness}`}>
      <summary>
        {severityForScreenReaders}
        {block.title} · {words.notice.lines(lines.length)}
      </summary>
      <div className="notice-lines">{block.description}</div>
    </details>
  );
}

function PermissionCard({ block, conversationId }: { block: PermissionBlock; conversationId: string }) {
  const onlyReads = useContext(OnlyReadsTimeline);
  const editsInCanvas = useContext(CanvasShowsEdits) && block.edits?.length ? block.edits : null;
  const chosen = block.options.find(({ optionId }) => optionId === block.chosenOptionId);
  return (
    <div className={`permission ${block.resolved ? "resolved" : "pending"}`} data-permission-id={block.permissionId}>
      <div className="permission-title">
        {(block.resolved ? words.permission.resolved : words.permission.needed)(permissionSubject(block.toolCall))}
      </div>
      {block.toolCall.kind === "execute" ? (
        <div className="shell-body">
          <CommandLine command={commandLineOf(block.toolCall.rawInput, block.toolCall.title ?? "")} />
        </div>
      ) : editsInCanvas ? (
        <div className="permission-edit-summary">
          <EditCounts edits={editsInCanvas} />
          {!block.resolved && <span className="shown-in-canvas"> · {words.permission.shownInCanvas}</span>}
        </div>
      ) : (
        <>
          {block.toolCall.content?.map((content, index) => <ToolContent key={index} content={content} />)}
          <RawJson label={words.tool.input} value={block.toolCall.rawInput} />
        </>
      )}
      {block.resolved ? (
        <div className="permission-outcome">{chosen ? chosen.name : words.permission.cancelled}</div>
      ) : onlyReads ? null : (
        <PermissionOptions options={block.options} onChoose={(optionId) => answerPermission(conversationId, block.permissionId, optionId)} />
      )}
    </div>
  );
}

/**
 * A task someone gave an agent you brought into a room of someone else's machine, waiting for your OK: who gave it, in
 * what role, where in the room it came from, the exact triggering message, and the rest of the catch-up on demand.
 */
export function BroughtTaskCard({
  task,
  onJumpToRoom,
}: {
  task: BroughtTaskWaiting;
  onJumpToRoom?: (target: { messageSeq?: number | null; threadSeq?: number | null }) => void;
}) {
  const roomWords = t.rooms;
  const { byName, byRole, roomName, machineName } = task;
  const title = byRole === BROUGHT_AGENT_ROLE ? roomWords.broughtTaskOfMembersAgent(byName, roomName, machineName) : roomWords.broughtTask(byName, roomWords.authorRoles[byRole], roomName, machineName);
  const parsed = parseRoomCatchUp(task.text);
  const canJump = onJumpToRoom !== undefined && (parsed.threadSeq !== null || parsed.messageSeq !== null);
  const locationLabel = parsed.threadSeq !== null ? roomWords.broughtTaskInThread(parsed.threadSeq) : parsed.messageSeq !== null ? `#${parsed.messageSeq}` : null;
  return (
    <div className="permission pending brought-task" data-brought-task={task.id} role="group" aria-label={title}>
      <div className="brought-task-head">
        <div className="permission-title">{title}</div>
        {locationLabel && (
          canJump ? (
            <button
              type="button"
              className="link brought-task-jump"
              onClick={() => onJumpToRoom({ messageSeq: parsed.messageSeq, threadSeq: parsed.threadSeq })}
            >
              {parsed.threadSeq !== null ? roomWords.openInRoomThread(parsed.threadSeq) : roomWords.showInRoomMessage(parsed.messageSeq!)}
            </button>
          ) : (
            <span className="brought-task-where">{locationLabel}</span>
          )
        )}
      </div>
      <div className="brought-task-text">{parsed.asked}</div>
      {parsed.hasWholeText && (
        <details className="brought-task-whole">
          <summary>{parsed.earlierCount > 0 ? roomWords.broughtTaskEarlierMessages(parsed.earlierCount) : roomWords.broughtTaskShowFull}</summary>
          <pre className="brought-task-raw">{task.text}</pre>
          <div className="hint">{roomWords.broughtTaskHint}</div>
        </details>
      )}
      {!parsed.hasWholeText && <div className="hint">{roomWords.broughtTaskHint}</div>}
      <div className="permission-options">
        <button type="button" className="option-allow_once" onClick={() => connection.send({ type: "brought-task.answer", taskId: task.id, answer: "allow" })}>
          {roomWords.allow}
        </button>
        <button type="button" onClick={() => connection.send({ type: "brought-task.answer", taskId: task.id, answer: "deny" })}>
          {roomWords.deny}
        </button>
      </div>
    </div>
  );
}

/** A task a room of another machine sent an agent you brought, in short: the words of the room's message it answers, and all it was sent on asking. */
function BroughtTaskSent({ text, conversationId }: { text: string; conversationId: string | undefined }) {
  const roomWords = t.rooms;
  const roomMessageSeq = roomMessageSeqInBroughtTask(text);
  return (
    <div className="message user brought-task-sent" data-room-message-seq={roomMessageSeq ?? undefined}>
      <div className="brought-task-sent-asked">
        <span className="hint">{roomWords.taskFromRoom}</span>
        <SlackMessageText text={askedInBroughtTask(text)} conversationId={conversationId} />
      </div>
      <details className="brought-task-sent-whole">
        <summary>{roomWords.allItWasSent}</summary>
        <SlackMessageText text={text} conversationId={conversationId} />
      </details>
    </div>
  );
}

/** What the agent of a conversation waits for you to allow, as the conversation's timeline asks it, for showing apart from it. */
export function PendingApprovals({ conversationId, events }: { conversationId: string; events: StoredEvent[] }) {
  const timeline = useTimeline(events);
  const waiting = useMemo(() => approvalsWaiting(timeline), [timeline]);
  return waiting.map((block) => <PermissionCard key={block.permissionId} block={block} conversationId={conversationId} />);
}

const agentNames: Record<HarnessId, string> = { claude: "Claude", opencode: "opencode", pi: "pi", codex: "Codex", copilot: "Copilot", antigravity: "Antigravity", vibe: "Vibe", deepseek: "DeepSeek" };
export const agentMarks: Record<HarnessId, string> = { claude: "✳", opencode: "◆", pi: "π", codex: "◎", copilot: "◈", antigravity: "▲", vibe: "◐", deepseek: "✦" };

function PersonIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="5.2" r="3" fill="currentColor" />
      <path d="M2.4 14.6c.7-3.1 2.9-4.6 5.6-4.6s4.9 1.5 5.6 4.6z" fill="currentColor" />
    </svg>
  );
}

function ScriptIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.5 12.2h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function MiradorIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d="M8 7V2.5" />
        <path d="M9.6 7.4l1.8-3.1M6.4 7.4L4.6 4.3" />
        <path d="M10.8 8.6l2-1.2M5.2 8.6l-2-1.2" />
      </g>
      <circle cx="8" cy="12" r="1.9" fill="currentColor" />
    </svg>
  );
}

function PluginIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6 2.5h1.2a1.3 1.3 0 0 1 2.6 0H11a.5.5 0 0 1 .5.5v2.2a1.3 1.3 0 0 1 0 2.6V10a.5.5 0 0 1-.5.5H9.8a1.3 1.3 0 0 0-2.6 0H6a.5.5 0 0 1-.5-.5V7.8a1.3 1.3 0 0 0 0-2.6V3a.5.5 0 0 1 .5-.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        transform="translate(-0.5 1.5)"
      />
    </svg>
  );
}

/** The person's picture where they set one; else the initials of their name on their colour, or the person icon while they have no name. */
export function PersonAvatar({ personId }: { personId: string | null }) {
  const { ownerId, ownerPicture } = useContext(MessageWriters);
  const person = usePerson(personId);
  const picture = person?.avatar ?? (personId === null || personId === ownerId ? ownerPicture : null);
  const color = person?.color ?? null;
  return (
    <span className={`avatar user ${color ? "colored" : ""}`} style={color ? pastelVariables(color) : undefined} data-color={color ?? undefined} aria-hidden="true">
      {picture ? <img src={picture} alt="" /> : person?.name ? markInitials(person.name) : <PersonIcon />}
    </span>
  );
}

/**
 * An agent's avatar in a room: its owner's (or bringer's) picture, initials or person icon, with the harness mark
 * in the bottom-right corner so everyone sees both whose agent it is and which harness it runs on.
 */
export function RoomAgentAvatar({ ownerPersonId, harness }: { ownerPersonId: string | null; harness: HarnessId | undefined }) {
  const { ownerId, ownerPicture } = useContext(MessageWriters);
  const personId = ownerPersonId ?? ownerId;
  const person = usePerson(personId);
  const picture = person?.avatar ?? (personId === null || personId === ownerId ? ownerPicture : null);
  const color = person?.color ?? null;
  return (
    <span
      className={`avatar user room-agent-avatar ${color ? "colored" : ""}`}
      style={color ? pastelVariables(color) : undefined}
      data-color={color ?? undefined}
      aria-hidden="true"
    >
      <em className="room-agent-avatar-base">
        {picture ? <img src={picture} alt="" /> : person?.name ? markInitials(person.name) : <PersonIcon />}
      </em>
      <em className={`room-agent-avatar-badge agent-${harness ?? "gone"}`}>
        {harness ? agentMarks[harness] : "?"}
      </em>
    </span>
  );
}

/** A person who gave no name is You to themselves, and the owner or someone without a name to the others. */
function nameOf({ people, ownerId, you }: { people: Person[]; ownerId: string | null; you: string | null }, personId: string | null) {
  const person = people.find(({ id }) => id === personId);
  if (person?.name) return person.name;
  if (personId === null || personId === you) return words.author.you;
  return personId === ownerId ? words.author.owner : personGoesBy(person, t.rooms.nameless);
}

export function usePersonName(personId: string | null) {
  return nameOf(useContext(MessageWriters), personId);
}

export function usePersonNames(personIds: string[]) {
  const writers = useContext(MessageWriters);
  return personIds.map((personId) => nameOf(writers, personId));
}

export function PersonName({ personId }: { personId: string | null }) {
  return <span className="person-name">{usePersonName(personId)}</span>;
}

function Avatar({ author, harness }: { author: Author; harness: HarnessId }) {
  if (writtenByAPerson(author)) return <PersonAvatar personId={author.personId} />;
  if (typeof author === "object") {
    return (
      <span className="avatar plugin" aria-hidden="true">
        <PluginIcon />
      </span>
    );
  }
  if (author === "mirador") {
    return (
      <span className="avatar mirador" aria-hidden="true">
        <MiradorIcon />
      </span>
    );
  }
  if (author === "script") {
    return (
      <span className="avatar script" aria-hidden="true">
        <ScriptIcon />
      </span>
    );
  }
  return (
    <span className={`avatar agent-${harness}`} aria-hidden="true">
      {agentMarks[harness]}
    </span>
  );
}

export function Timestamp({ at }: { at: number }) {
  return (
    <time className="timestamp" dateTime={new Date(at).toISOString()} title={formatFullTime(at)}>
      {formatClockTime(at)}
    </time>
  );
}

function authorName(author: Author, agentName: string) {
  if (writtenByAPerson(author)) return <PersonName personId={author.personId} />;
  if (typeof author === "object") return <span data-hint={hints.pluginMessage}>{words.author.fromPlugin(author.plugin)}</span>;
  if (author === "mirador") return <span data-hint={hints.miradorMessage}>{words.author.fromMirador}</span>;
  if (author === "script") return <span data-hint={hints.scriptMessage}>{words.author.fromScript}</span>;
  return agentName;
}

/** The events' timeline; while a reply streams in, only its last block changes, so the other entries are not rendered again. */
function useTimeline(events: StoredEvent[]) {
  const previous = useRef<{ events: StoredEvent[]; timeline: TimelineBlock[] }>({ events: [], timeline: [] });
  return useMemo(() => {
    const timeline = timelineWithStreamedText(previous.current, events) ?? buildTimeline(events);
    previous.current = { events, timeline };
    return timeline;
  }, [events]);
}

/** Long conversations have hundreds of entries; one that did not change is not rendered again. */
const TimestampedEntry = memo(function TimestampedEntry({
  block,
  startsGroup,
  harness,
  agentName,
  conversationId,
  endsReply,
  endsTurnBegunAt,
  roomAnswerId,
  roomPendingTurn,
}: {
  block: TimelineBlock;
  startsGroup: boolean;
  harness: HarnessId;
  /** What the agent's replies are headed with. */
  agentName: string;
  conversationId: string;
  /** Set on the turn's last text, under which the reply can be copied. */
  endsReply: ReplyEnd | undefined;
  /** When the turn began, on its last block, under which what it reached through its sandbox is shown. */
  endsTurnBegunAt: number | undefined;
  roomAnswerId?: string;
  roomPendingTurn?: string;
}) {
  const author = authorOf(block);
  return (
    <div
      className={`timeline-entry ${startsGroup ? "group-start" : ""} ${author ? "" : "notice-entry"}`}
      data-room-answer={roomAnswerId}
      data-room-pending-turn={roomPendingTurn}
    >
      <div className="gutter">{startsGroup && author ? <Avatar author={author} harness={harness} /> : <Timestamp at={block.at} />}</div>
      <div className="entry-body">
        {startsGroup && author && (
          <div className="author">
            {authorName(author, agentName)}
            <Timestamp at={block.at} />
          </div>
        )}
        <TimelineEntry block={block} conversationId={conversationId} harness={harness} canRewind={harnessRewinds[harness]} endsReply={endsReply} />
        {endsTurnBegunAt !== undefined && <TurnNetworkLine turnStart={endsTurnBegunAt} />}
      </div>
    </div>
  );
});

const tellsOfMode = (block: TimelineBlock) => block.kind === "notice" && block.about.kind === "mode";

/** What each turn of the timeline reached through the conversation's sandbox, with the last block of each turn and when it began. */
function useTurnsOf(timeline: TimelineBlock[], sandbox: SandboxOfConversation | null, conversationId: string) {
  const endsOfTurns = useMemo(() => turnEnds(timeline), [timeline]);
  const starts = useMemo(() => turnStarts(timeline), [timeline]);
  return { endsOfTurns, reached: useTurnsReached(sandbox, conversationId, starts) };
}

/**
 * What each of a conversation's turns reached through its sandbox, for timelines drawn of parts of its events to show
 * under their turns, as a room's thread draws one for each message: by all its turns, so each connection and question
 * is the turn's it came in.
 */
export function useTurnsReachedOfEvents(events: StoredEvent[], sandbox: SandboxOfConversation | null, conversationId: string) {
  const timeline = useTimeline(events);
  const starts = useMemo(() => turnStarts(timeline), [timeline]);
  return useTurnsReached(sandbox, conversationId, starts);
}

/**
 * Events of a conversation drawn as its timeline draws them, with its approvals, but without its bars or message box: a
 * room's thread shows its agent's work so, its replies headed with the agent's name in the room, and not the mode it
 * works in, which the room sets. Its turns cannot be undone from there. What its turns reached is shown where a
 * TurnsReachedOfTimeline around it gives it, the first under the turn begun before its events where that is given.
 */
export function TimelineOfEvents({
  conversation,
  events,
  agentName,
  onlyReads,
  turnBegunBefore,
  inSandbox = false,
  profileSandboxSignedIn = false,
  roomAnswerId,
  roomPendingTurn,
}: {
  conversation: Conversation;
  events: StoredEvent[];
  agentName: string;
  onlyReads: boolean;
  /** When the turn its first events are of began, where the message that began it is drawn above them, as in a room's thread. */
  turnBegunBefore?: number;
  inSandbox?: boolean;
  profileSandboxSignedIn?: boolean;
  roomAnswerId?: string;
  roomPendingTurn?: string;
}) {
  const built = useTimeline(events);
  const timeline = useMemo(() => built.filter((block) => !tellsOfMode(block)).map((block) => (block.kind === "user" ? { ...block, turnSeq: undefined } : block)), [built]);
  const timelineNow = useRef(timeline);
  timelineNow.current = timeline;
  const awaitingPermission = useMemo(() => toolCallsAwaitingPermission(timeline), [timeline]);
  const busy = isBusy(conversation);
  const subagentStates = useMemo(() => new Map(subagentsIn(timeline).map((block) => [block.toolCallId, subagentState(block, busy)])), [timeline, busy]);
  const runningSteps = useMemo(() => (busy ? stepsRunning(timeline) : new Set<string>()), [timeline, busy]);
  const endsOfReplies = useMemo(() => replyEnds(timeline), [timeline]);
  const endsOfTurns = useMemo(() => turnEnds(timeline, turnBegunBefore), [timeline, turnBegunBefore]);
  const sandboxSignIn = useMemo(() => ({ inSandbox, profileSandboxSignedIn }), [inSandbox, profileSandboxSignedIn]);
  return (
    <OnlyReadsTimeline.Provider value={onlyReads}>
      <SandboxSignInContext.Provider value={sandboxSignIn}>
        <ToolCallsAwaitingPermission.Provider value={awaitingPermission}>
          <SubagentStates.Provider value={subagentStates}>
            <StepsAtWork.Provider value={runningSteps}>
              <ConversationBusy.Provider value={busy}>
                <TimelineNow.Provider value={timelineNow}>
                  {timeline.map((block, index) => (
                    <TimestampedEntry
                      key={block.key}
                      block={block}
                      startsGroup={index === 0 || startsAuthorGroup(timeline, index)}
                      harness={conversation.harness}
                      agentName={agentName}
                      conversationId={conversation.id}
                      endsReply={endsOfReplies.get(block.key)}
                      endsTurnBegunAt={endsOfTurns.get(block.key)}
                      roomAnswerId={roomAnswerId}
                      roomPendingTurn={roomPendingTurn}
                    />
                  ))}
                </TimelineNow.Provider>
              </ConversationBusy.Provider>
            </StepsAtWork.Provider>
          </SubagentStates.Provider>
        </ToolCallsAwaitingPermission.Provider>
      </SandboxSignInContext.Provider>
    </OnlyReadsTimeline.Provider>
  );
}

/** The entries of a long timeline are memoized, so the fork reaches each message as context; null until there is a session to fork. */
const ForkThroughTurn = createContext<((throughTurnSeq: number) => void) | null>(null);

function ForkThroughTurnButton({ turnSeq }: { turnSeq: number }) {
  const forkThrough = useContext(ForkThroughTurn);
  if (!forkThrough) return null;
  return (
    <button type="button" className="link fork-through-turn" data-hint={hints.forkThroughTurn} onClick={() => forkThrough(turnSeq)}>
      {words.forkFromHere}
    </button>
  );
}

function TimelineEntry({ block, conversationId, harness, canRewind, endsReply }: { block: TimelineBlock; conversationId: string; harness: HarnessId; canRewind: boolean; endsReply?: ReplyEnd }) {
  const askToRevert = useContext(AskToRevert);
  const onlyReads = useContext(OnlyReadsTimeline);
  const { inSandbox, profileSandboxSignedIn } = useContext(SandboxSignInContext);
  const filesOpenIn = onlyReads ? undefined : conversationId;
  switch (block.kind) {
    case "user":
      return (
        <>
          {block.broughtTaskId ? (
            <BroughtTaskSent text={block.text} conversationId={filesOpenIn} />
          ) : (
            <div className="message user">
              <SlackMessageText text={block.text} conversationId={filesOpenIn} />
              <MessageImages conversationId={conversationId} imageIds={onlyReads ? undefined : block.imageIds} carried={block.images} />
            </div>
          )}
          {block.turnSeq !== undefined && (block.filesKept || canRewind) && (
            <div className="turn-actions">
              <UndoButton turn={{ seq: block.turnSeq, text: block.text }} rewind={canRewind} ask={askToRevert} />
              {canRewind && <ForkThroughTurnButton turnSeq={block.turnSeq} />}
            </div>
          )}
        </>
      );
    case "agent": {
      const refused = harness === "claude" && !onlyReads ? refusedPanelCommand(block.text) : null;
      return (
        <>
          <div className="message agent">
            <MarkdownText text={block.text} conversationId={filesOpenIn} />
            <MessageImages conversationId={conversationId} carried={block.images} />
            {refused && (
              <div className="terminal-command">
                <button type="button" data-hint={hints.terminalCommand} onClick={() => requestPanelCommand(conversationId, `/${refused}`)}>
                  {words.entry.openTerminalTab}
                </button>
              </div>
            )}
          </div>
          <div className="reply-actions">
            {endsReply && <CopyReply replyKey={block.key} end={endsReply} />}
            <ReadAloud conversationId={conversationId} replyKey={block.key} reply={block.text} />
          </div>
        </>
      );
    }
    case "thought":
      return (
        <details className="thought">
          <summary>{words.entry.thinking}</summary>
          <MarkdownText text={block.text} conversationId={filesOpenIn} />
        </details>
      );
    case "tool":
      return block.subagent ? (
        <SubagentCard block={block as SubagentBlock} conversationId={conversationId} harness={harness} />
      ) : (
        <ToolCard block={block} conversationId={conversationId} />
      );
    case "command":
      return <CommandCard command={block.command} conversationId={conversationId} />;
    case "plan":
      return (
        <div className="plan">
          <div className="plan-title">{words.entry.plan}</div>
          <ul>
            {block.entries.map((entry, index) => (
              <li key={index} className={`plan-${entry.status}`}>
                {statusIcons[entry.status]} {entry.content}
              </li>
            ))}
          </ul>
        </div>
      );
    case "permission":
      return <PermissionCard block={block} conversationId={conversationId} />;
    case "notice":
      if (block.about.kind === "update-available" && !onlyReads) return <UpdateAvailableLine about={block.about} conversationId={conversationId} />;
      return <div className="notice-line">{noticeText(block.about)}</div>;
    case "info":
      return <InfoLine text={block.text} />;
    case "agent-notice":
      return <AgentNoticeLine block={block} />;
    case "error":
      if (block.authRequired && !block.signedInSince && !onlyReads) {
        if (inSandbox) {
          if (harness === "claude" && !block.sandboxSignedInSince) {
            return (
              <div className="error-line sign-in-line sandbox-sign-in-line">
                <span>{errorText(block, t.problems)}</span>
                <button type="button" data-hint={hints.signInForSandbox} onClick={() => requestSandboxSignIn(conversationId)}>
                  {words.entry.signInForSandbox}
                </button>
              </div>
            );
          }
          return <div className="error-line">{errorText(block, t.problems)}</div>;
        }
        return (
          <div className="error-line sign-in-line">
            <span>{errorText(block, t.problems)}</span>
            <button type="button" data-hint={hints.logIn} onClick={() => requestLogin(conversationId)}>
              {words.entry.logIn}
            </button>
          </div>
        );
      }
      if (block.wantsSandboxSignIn && !block.sandboxSignedInSince && !profileSandboxSignedIn && !onlyReads) {
        return (
          <div className="error-line sign-in-line sandbox-sign-in-line">
            <span>{errorText(block, t.problems)}</span>
            <button type="button" data-hint={hints.signInForSandbox} onClick={() => requestSandboxSignIn(conversationId)}>
              {words.entry.signInForSandbox}
            </button>
          </div>
        );
      }
      if (block.tryAgainSeq !== undefined) return <FailedTurnLine message={errorText(block, t.problems)} conversationId={conversationId} errorSeq={block.tryAgainSeq} />;
      return <div className={block.usageLimit ? "usage-limit-line" : "error-line"}>{errorText(block, t.problems)}</div>;
  }
}

function FailedTurnLine({ message, conversationId, errorSeq }: { message: string; conversationId: string; errorSeq: number }) {
  const busy = useContext(ConversationBusy);
  const onlyReads = useContext(OnlyReadsTimeline);
  return (
    <div className="error-line try-again-line">
      <span>{message}</span>
      {!busy && !onlyReads && (
        <button type="button" data-hint={hints.tryAgain} onClick={() => connection.send({ type: "conversation.try-again", conversationId, errorSeq })}>
          {words.entry.tryAgain}
        </button>
      )}
    </div>
  );
}

interface ScrollAnchor {
  element: Element;
  /** Fraction down the element when the viewport top crosses inside it; pixel offset when the element starts below the viewport top. */
  fraction?: number;
  offset?: number;
}

function firstEndingBelow(children: Element[], line: number) {
  let low = 0;
  let high = children.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (children[middle]!.getBoundingClientRect().bottom > line) high = middle;
    else low = middle + 1;
  }
  return children[low];
}

/** The innermost element crossing the top edge of the view, and how far down it the edge is. */
function anchorAtTop(timeline: HTMLElement): ScrollAnchor | null {
  const top = timeline.getBoundingClientRect().top;
  let element: Element | undefined = timeline;
  let crossing: Element | null = null;
  while ((element = firstEndingBelow([...element.children], top))) crossing = element;
  if (!crossing) return null;
  const rect = crossing.getBoundingClientRect();
  return { element: crossing, fraction: rect.height ? (top - rect.top) / rect.height : 0 };
}

/** The first entry not yet scrolled past, keeping its exact pixel offset when it starts below the top edge (e.g. under "Show earlier entries"). */
function entryAtTop(timeline: HTMLElement): ScrollAnchor | null {
  const top = timeline.getBoundingClientRect().top;
  const entry = firstEndingBelow([...timeline.querySelectorAll(":scope > .timeline-entry")], top);
  if (!entry) return null;
  const rect = entry.getBoundingClientRect();
  return rect.top >= top ? { element: entry, offset: rect.top - top } : { element: entry, fraction: rect.height ? (top - rect.top) / rect.height : 0 };
}

function scrollBackTo(timeline: HTMLElement, { element, fraction, offset }: ScrollAnchor) {
  if (!element.isConnected) return;
  const rect = element.getBoundingClientRect();
  const timelineTop = timeline.getBoundingClientRect().top;
  timeline.scrollTop += offset !== undefined ? rect.top - timelineTop - offset : rect.top + (fraction ?? 0) * rect.height - timelineTop;
}

/**
 * Keeps the reader's place when the timeline's content or the pane's size changes: at the bottom if they were there,
 * otherwise on the line at the top of the view, however the text rewraps. Content can change long after the event that
 * brought it, as when a streamed reply's text shows a moment after its last chunk or an image loads, so the bottom is
 * kept on every change to the page, before the browser paints it or reports the scroll. Scroll events caused by the
 * resize itself (the browser clamping or reflowing) are ignored, so they don't overwrite the place remembered before it.
 */
export function useScrollAnchor() {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<ScrollAnchor | null>(null);
  const followed = useRef<(() => Element | null) | null>(null);
  const ignoringScrollUntil = useRef(0);
  const size = useRef({ width: 0, height: 0 });
  const held = useRef<ScrollAnchor | "bottom" | null>(null);
  const [awayFromLatest, setAwayFromLatest] = useState(false);

  const resizedSinceLastLook = (timeline: HTMLElement) => timeline.clientWidth !== size.current.width || timeline.clientHeight !== size.current.height;
  const clearFollow = () => {
    followed.current = null;
    ignoringScrollUntil.current = 0;
  };

  useLayoutEffect(() => {
    const timeline = ref.current!;
    let heightSeen = 0;
    /** Only growth moves the view, so a clock ticking in an entry doesn't pull back a reader a few pixels up. */
    const followGrowth = () => {
      if (pinned.current && timeline.scrollHeight > heightSeen) timeline.scrollTop = timeline.scrollHeight;
      heightSeen = timeline.scrollHeight;
    };
    followGrowth();
    size.current = { width: timeline.clientWidth, height: timeline.clientHeight };
    const resizes = new ResizeObserver(() => {
      const target = followed.current?.() ?? null;
      if (target) {
        ignoringScrollUntil.current = Date.now() + 100;
        target.scrollIntoView({ block: "end" });
        if (timeline.clientHeight) rememberPlaceIn(timeline);
      } else {
        followed.current = null;
        if (pinned.current) timeline.scrollTop = timeline.scrollHeight;
        else if (anchor.current) scrollBackTo(timeline, anchor.current);
      }
      size.current = { width: timeline.clientWidth, height: timeline.clientHeight };
      heightSeen = timeline.scrollHeight;
    });
    resizes.observe(timeline);
    /**
     * A section the reader opens or closes, or whose text arrives once it opens, leaves the view where it is, and
     * whether they are at the bottom is taken anew.
     */
    const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);
    const fromOpen = (record: MutationRecord) =>
      record.type === "attributes" || Boolean(elementOf(record.target)?.closest("details.raw[data-fetched]"));
    const changes = new MutationObserver((records) => {
      if (!records.every(fromOpen)) return followGrowth();
      if (timeline.clientHeight) rememberPlaceIn(timeline);
      heightSeen = timeline.scrollHeight;
    });
    changes.observe(timeline, { childList: true, subtree: true, characterData: true, attributeFilter: ["open"] });
    const stopFollowOnUserScroll = () => clearFollow();
    const finishProgrammaticScroll = () => {
      ignoringScrollUntil.current = 0;
    };
    timeline.addEventListener("load", followGrowth, true);
    timeline.addEventListener("wheel", stopFollowOnUserScroll, { passive: true });
    timeline.addEventListener("touchstart", stopFollowOnUserScroll, { passive: true });
    timeline.addEventListener("pointerdown", stopFollowOnUserScroll, { passive: true });
    timeline.addEventListener("scrollend", finishProgrammaticScroll);
    return () => {
      resizes.disconnect();
      changes.disconnect();
      timeline.removeEventListener("load", followGrowth, true);
      timeline.removeEventListener("wheel", stopFollowOnUserScroll);
      timeline.removeEventListener("touchstart", stopFollowOnUserScroll);
      timeline.removeEventListener("pointerdown", stopFollowOnUserScroll);
      timeline.removeEventListener("scrollend", finishProgrammaticScroll);
    };
  }, []);

  useLayoutEffect(() => {
    const place = held.current;
    if (!place) return;
    held.current = null;
    if (place === "bottom") ref.current!.scrollTop = ref.current!.scrollHeight;
    else scrollBackTo(ref.current!, place);
  });

  const rememberPlaceIn = (timeline: HTMLElement) => {
    pinned.current = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 40;
    anchor.current = pinned.current ? null : anchorAtTop(timeline);
    setAwayFromLatest(!pinned.current);
  };
  const jumpToLatest = () => {
    const timeline = ref.current;
    if (!timeline) return;
    clearFollow();
    pinned.current = true;
    anchor.current = null;
    setAwayFromLatest(false);
    timeline.scrollTop = timeline.scrollHeight;
    if (held.current) holdPlace();
  };
  const followTarget = (target: () => Element | null) => {
    const node = target();
    if (!node) return;
    followed.current = target;
    ignoringScrollUntil.current = Date.now() + 1000;
    node.scrollIntoView({ block: "end", behavior: "smooth" });
  };
  const onScroll = () => {
    const timeline = ref.current;
    if (!timeline || resizedSinceLastLook(timeline)) return;
    if (Date.now() >= ignoringScrollUntil.current) followed.current = null;
    rememberPlaceIn(timeline);
  };
  /**
   * Where the view was moved on purpose, as to a match, is the reader's place, also while the pane changes size, and
   * through a render already on its way, which would otherwise put the view back where it was held before the move.
   */
  const rememberPlace = () => {
    if (!ref.current) return;
    clearFollow();
    rememberPlaceIn(ref.current);
    if (held.current) holdPlace();
  };
  /** Keeps the reader's place through the next render, which adds or removes entries above the view. */
  const holdPlace = () => {
    if (ref.current) held.current = pinned.current ? "bottom" : entryAtTop(ref.current);
  };
  const unpin = () => {
    clearFollow();
    pinned.current = false;
    anchor.current = null;
  };
  const isPinned = () => pinned.current;
  return { ref, onScroll, holdPlace, isPinned, rememberPlace, unpin, awayFromLatest, jumpToLatest, followTarget };
}

export function JumpToLatest({ onJump }: { onJump: () => void }) {
  return (
    <div className="jump-to-latest-anchor">
      <button type="button" className="jump-to-latest" aria-label={words.timeline.jumpToLatest} data-hint={hints.jumpToLatest} onClick={onJump}>
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 3v10M3.5 8.5L8 13l4.5-4.5" />
        </svg>
      </button>
    </div>
  );
}

const ENTRIES_PER_LOAD = 200;

/**
 * A long conversation keeps only its newest entries in the page: WebKit repaints every entry whenever any pane changes
 * size, which made dragging a divider lag in conversations with thousands of entries. Earlier entries load as the
 * reader scrolls up to them, from the host once the page has drawn all it holds; while the reader stays at the bottom,
 * the oldest drawn ones are let go again. The first drawn entry is kept by its key, as earlier history comes in above it.
 */
function useLoadedEntries(
  timeline: TimelineBlock[],
  historyLoaded: boolean,
  scroll: { holdPlace: () => void; isPinned: () => boolean },
  earlier: EarlierHistory,
) {
  const [firstKey, setFirstKey] = useState<string | null>(null);
  const drawMoreOnceLoaded = useRef(false);
  const newest = Math.max(0, timeline.length - ENTRIES_PER_LOAD);
  const keyedIndex = firstKey === null ? -1 : timeline.findIndex(({ key }) => key === firstKey);
  const firstLoaded = keyedIndex === -1 ? newest : keyedIndex;
  const drawFrom = (index: number) => setFirstKey(timeline[index]?.key ?? null);
  useEffect(() => {
    if (historyLoaded && firstKey === null) drawFrom(newest);
  }, [historyLoaded]);
  useEffect(() => {
    if (keyedIndex !== -1 && scroll.isPinned() && timeline.length - keyedIndex > 2 * ENTRIES_PER_LOAD) drawFrom(newest);
    if (drawMoreOnceLoaded.current && firstLoaded > 0) {
      drawMoreOnceLoaded.current = false;
      loadFrom(firstLoaded - ENTRIES_PER_LOAD);
    }
  }, [timeline.length]);
  const loadFrom = (index: number) => {
    const target = Math.max(0, index);
    if (target >= firstLoaded) return;
    scroll.holdPlace();
    drawFrom(target);
  };
  const loadEarlier = () => {
    if (firstLoaded > 0) return loadFrom(firstLoaded - ENTRIES_PER_LOAD);
    if (earlier.load()) drawMoreOnceLoaded.current = true;
  };
  return { firstLoaded, loadFrom, loadEarlier };
}

function earlierEntriesLabel(firstLoaded: number, earlier: EarlierHistory) {
  if (firstLoaded > 0) return words.timeline.showEarlierCount(`${formatNumber(firstLoaded)}${earlier.available ? "+" : ""}`);
  return earlier.loading ? words.timeline.loadingEarlier : words.timeline.showEarlier;
}

const queuedMessagesGoOut: Record<HarnessId, string> = {
  claude: words.queue.goOutWithSteering,
  opencode: words.queue.goOutAfterTurn,
  pi: words.queue.goOutWithSteering,
  codex: words.queue.goOutWithSteering,
  copilot: words.queue.goOutAfterTurn,
  antigravity: words.queue.goOutAfterTurn,
  vibe: words.queue.goOutAfterTurn,
  deepseek: words.queue.goOutAfterTurn,
};

function DeliveryTag({ conversationId, message }: { conversationId: string; message: QueuedMessage }) {
  const switchDelivery = () =>
    connection.send({ type: "conversation.queue.set-after-turn", conversationId, messageId: message.id, afterTurn: !message.afterTurn });
  return (
    <button type="button" className={`queued-delivery ${message.afterTurn ? "after-turn" : "joins-turn"}`} data-hint={hints.queuedDelivery} onClick={switchDelivery}>
      {message.afterTurn ? words.queue.afterTheTurn : words.queue.joinsTheTurn}
    </button>
  );
}

export function QueuedMessages({
  conversationId,
  harness,
  messages,
  onEdit,
  onRemove,
}: {
  conversationId: string;
  harness: HarnessId;
  messages: QueuedMessage[];
  /** Where there is no message box to take one back into, there is no editing it. */
  onEdit?: (message: QueuedMessage) => void;
  onRemove: (message: QueuedMessage) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const drag = useDragToReorder((messageId, beforeMessageId) => connection.send({ type: "conversation.queue.move", conversationId, messageId, beforeMessageId }));
  const reorderable = messages.length > 1;
  return (
    <section className="queue" aria-label={words.queue.label}>
      <header data-hint={hints.queue}>{words.queue.header(queuedMessagesGoOut[harness])}</header>
      <ol ref={list}>
        {messages.map((message, index) => (
          <li key={message.id} data-reorder-id={message.id} className={["queued", ...drag.classesOf(message.id, index === messages.length - 1)].join(" ")}>
            {reorderable && (
              <span className="queued-grip" data-hint={hints.queuedGrip} onPointerDown={(event) => drag.startDrag(message.id, list.current, event)}>
                ⋮⋮
              </span>
            )}
            {message.fromMirador ? (
              <span className="queued-source" data-hint={hints.miradorMessage}>
                Mirador
              </span>
            ) : (
              message.fromScript && (
                <span className="queued-source" data-hint={hints.scriptMessage}>
                  {words.queue.script}
                </span>
              )
            )}
            {message.fromPlugin && (
              <span className="queued-source" data-hint={hints.pluginMessage}>
                {message.fromPlugin}
              </span>
            )}
            {harnessSteers[harness] && <DeliveryTag conversationId={conversationId} message={message} />}
            <span className="queued-text">{message.text}</span>
            <MessageImages conversationId={conversationId} imageIds={message.imageIds} />
            {onEdit && (
              <button type="button" className="link" onClick={() => onEdit(message)}>
                {words.queue.edit}
              </button>
            )}
            <button type="button" className="link" onClick={() => onRemove(message)}>
              {words.queue.remove}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" });
const resetTime = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? formatClockTime(at) : `${weekday.format(at)} ${formatClockTime(at)}`);

function usageLimitStatus({ resetsAt, continuesAt }: UsageLimitWait) {
  if (continuesAt !== null) return words.usageLimit.continuesAt(resetTime(continuesAt));
  if (resetsAt !== null) return words.usageLimit.resetsAt(resetTime(resetsAt));
  return words.usageLimit.reached;
}

const whoHears = (wait: JobWait) => (wait.resume ? words.jobs.agentGets : words.jobs.youAreTold);

function describeJob({ job, sshHost }: Pick<JobWait, "job" | "sshHost">) {
  const described = job.kind === "process" ? words.jobs.process(job.pid) : words.jobs.container(job.name);
  return sshHost ? words.jobs.onHost(described, sshHost) : described;
}

/** A long message shows its first lines; a click shows all of it, and another its first lines again. */
function JobWaitMessage({ text }: { text: string }) {
  const [element, cutShort] = useCutShort<HTMLDivElement>(linesCutShort, text);
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((wasOpen) => !wasOpen);
  const opensOnClick = open || cutShort;
  return (
    <div
      ref={element}
      className={`job-wait-message ${open ? "open" : ""}`}
      {...(opensOnClick && {
        role: "button",
        tabIndex: 0,
        "aria-expanded": open,
        onClick: toggle,
        onKeyDown: (event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle();
        },
      })}
    >
      {text}
    </div>
  );
}

function JobWaits({ conversationId, waits }: { conversationId: string; waits: JobWait[] }) {
  return (
    <section className="job-waits" aria-label={words.jobs.label}>
      <ul>
        {waits.map((wait) => (
          <li key={wait.id}>
            <div className="job-wait-text">
              <span className="job-wait-status" data-hint={hints.jobWait}>
                {words.jobs.waitingForBefore}{" "}
                <button
                  type="button"
                  className="link job-wait-follow"
                  data-hint={hints.followJob}
                  onClick={() => requestProgram({ type: "terminal.follow-job", conversationId, waitId: wait.id })}
                >
                  {describeJob(wait)}
                </button>{" "}
                {words.jobs.waitingForAfter(formatClockTime(wait.since))}
              </span>
              <JobWaitMessage text={`${whoHears(wait)}${wait.message}`} />
            </div>
            <button
              type="button"
              className="link"
              data-hint={hints.stopWaitingForJob}
              onClick={() => connection.send({ type: "conversation.job-wait.stop", conversationId, waitId: wait.id })}
            >
              {words.jobs.stopWaiting}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const planLimitWords = words.planAlerts;

function PlanUsageAlerts({ conversationId, alerts }: { conversationId: string; alerts: PlanUsageAlert[] }) {
  return (
    <section className="job-waits" aria-label={planLimitWords.label}>
      <ul>
        {alerts.map((alert) => (
          <li key={alert.id}>
            <div className="job-wait-text">
              <span className="job-wait-status" data-hint={hints.planUsageAlert}>
                {alert.held ? planLimitWords.held(alert.window, alert.held.usedPercent) : planLimitWords.armed(alert.window, alert.percent)}
              </span>
              {alert.message && <JobWaitMessage text={`${words.jobs.agentGets}${alert.message}`} />}
            </div>
            <button
              type="button"
              className="link"
              data-hint={hints.stopPlanUsageAlert}
              onClick={() => connection.send({ type: "conversation.plan-usage-alert.stop", conversationId, alertId: alert.id })}
            >
              {planLimitWords.stop}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const asyncTaskStateLabels: Record<AsyncTaskState, string> = words.tasks.state;

const isFinishedTask = (task: AsyncTask) => task.state === "completed" || task.state === "failed" || task.state === "stopped" || !task.canStop;

const showsClearFinished = (tasks: AsyncTask[]) => tasks.length >= 2 && tasks.some(isFinishedTask);

const commandCutShort = (description: HTMLButtonElement) => description.textContent!.includes("\n") || description.scrollWidth > description.clientWidth;

function BackgroundTasks({ conversationId, tasks }: { conversationId: string; tasks: AsyncTask[] }) {
  return (
    <section className="async-tasks" aria-label={words.tasks.label}>
      <ul>
        {tasks.map((task) => (
          <li key={task.id}>
            <AsyncTaskRow conversationId={conversationId} task={task} />
          </li>
        ))}
      </ul>
      {showsClearFinished(tasks) && (
        <footer className="async-tasks-footer">
          <button
            type="button"
            className="link"
            data-hint={hints.clearFinishedAsyncTasks}
            onClick={() => connection.send({ type: "conversation.async-task.clear-finished", conversationId })}
          >
            {words.tasks.clearFinished}
          </button>
        </footer>
      )}
    </section>
  );
}

function AsyncTaskRow({ conversationId, task }: { conversationId: string; task: AsyncTask }) {
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const ticking = task.state === "running" || task.state === "paused";
  const now = useClock(ticking);
  const [description, commandIsCutShort] = useCutShort<HTMLButtonElement>(commandCutShort, task.description);
  useEffect(() => {
    if (!open) return;
    let stale = false;
    const load = () =>
      connection
        .sendAndAwait(
          (requestId) => ({ type: "async-task.output.get", requestId, conversationId, asyncTaskId: task.id }),
          (message, requestId) => (message.type === "async-task.output.got" && message.requestId === requestId ? message.text : undefined),
        )
        .then((text) => !stale && setOutput(text))
        .catch(() => {});
    load();
    if (!ticking) return () => { stale = true; };
    const timer = setInterval(load, 2000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [open, ticking, conversationId, task.id]);
  return (
    <>
      <div className="async-task-text">
        <span className="async-task-status" data-hint={hints.asyncTask}>
          <span>{asyncTaskStateLabels[task.state]}:</span>
          <button
            type="button"
            ref={description}
            className="link async-task-description"
            data-hint={hints.asyncTaskOutput}
            aria-expanded={open}
            onClick={() => setOpen((wasOpen) => !wasOpen)}
          >
            {task.description}
          </button>
          <span>{words.tasks.forDuration(formatDuration(now - task.since))}</span>
        </span>
        {task.summary && task.summary !== task.description && (
          <span className={`async-task-summary ${open ? "open" : ""}`} tabIndex={open ? 0 : undefined}>
            {task.summary}
          </span>
        )}
        {open && commandIsCutShort && (
          <pre className="async-task-command" tabIndex={0}>
            {task.description}
          </pre>
        )}
        {open && <pre className="async-task-output" tabIndex={0}>{output ?? words.tasks.noOutputYet}</pre>}
      </div>
      {task.canStop && (
        <button
          type="button"
          className="link async-task-action"
          data-hint={hints.stopAsyncTask}
          onClick={() => connection.send({ type: "conversation.async-task.stop", conversationId, asyncTaskId: task.id })}
        >
          {words.tasks.stop}
        </button>
      )}
      {isFinishedTask(task) && (
        <button
          type="button"
          className="link async-task-action"
          data-hint={hints.dismissAsyncTask}
          onClick={() => connection.send({ type: "conversation.async-task.dismiss", conversationId, asyncTaskId: task.id })}
        >
          {words.tasks.dismiss}
        </button>
      )}
    </>
  );
}

const delegatedEndLabels: Record<DelegatedReply["ended"], string> = words.delegated.ended;

const isFinishedDelegation = (task: Conversation) => Boolean(task.startedBy?.reply);

const pluginDisplayName = (plugin: string) => {
  const titles = titlesOfPlugins();
  if (titles[plugin]) return titles[plugin];
  const toolTitles = toolTitlesOfPlugins();
  if (toolTitles[plugin]) return toolTitles[plugin];
  return plugin ? plugin.charAt(0).toUpperCase() + plugin.slice(1) : "";
};

const profileNameOf = (task: Conversation, profiles: Profile[]) =>
  profiles.find(({ id }) => id === task.profileId)?.name ?? harnessLabels[task.harness];

/** The conversations this one's plugin tools started, such as delegated tasks, until the user dismisses them. */
function DelegatedTasks({ conversationId, tasks, profiles }: { conversationId: string; tasks: Conversation[]; profiles: Profile[] }) {
  const finishedTasks = tasks.filter(isFinishedDelegation);
  const groups = useMemo(() => {
    const map = new Map<string, Conversation[]>();
    for (const task of tasks) {
      const plugin = task.startedBy?.plugin ?? "";
      const list = map.get(plugin);
      if (list) list.push(task);
      else map.set(plugin, [task]);
    }
    return Array.from(map.entries()).map(([plugin, groupTasks]) => ({
      plugin,
      tasks: groupTasks,
    }));
  }, [tasks]);

  return (
    <section className="delegated-tasks" aria-label={words.delegated.label}>
      {finishedTasks.length >= 2 && (
        <header className="delegated-tasks-header">
          <button
            type="button"
            className="link"
            data-hint={hints.clearFinishedDelegatedTasks}
            onClick={() => connection.send({ type: "conversation.delegation.clear-finished", conversationId })}
          >
            {words.tasks.clearFinished}
          </button>
        </header>
      )}
      <ul>
        {groups.map((group) => {
          if (group.tasks.length === 1 || !group.plugin) {
            return group.tasks.map((task) => (
              <li key={task.id}>
                <DelegatedTaskRow task={task} profile={profileNameOf(task, profiles)} />
              </li>
            ));
          }
          return (
            <DelegatedGroupRow
              key={group.plugin}
              conversationId={conversationId}
              plugin={group.plugin}
              tasks={group.tasks}
              profiles={profiles}
            />
          );
        })}
      </ul>
    </section>
  );
}

function DelegatedGroupRow({
  conversationId,
  plugin,
  tasks,
  profiles,
}: {
  conversationId: string;
  plugin: string;
  tasks: Conversation[];
  profiles: Profile[];
}) {
  const [open, setOpen] = useState(false);
  const name = pluginDisplayName(plugin);
  const workingCount = tasks.filter((task) => !task.startedBy?.reply).length;
  const finishedCount = tasks.filter((task) => Boolean(task.startedBy?.reply)).length;

  return (
    <li className="delegated-group">
      <div className="delegated-group-header">
        <button
          type="button"
          className="delegated-group-toggle"
          aria-expanded={open}
          title={open ? words.delegated.fold(name) : words.delegated.unfold(name)}
          onClick={() => setOpen((wasOpen) => !wasOpen)}
        >
          <span className="delegated-group-arrow" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <span className="delegated-group-name">{name}</span>
          <span className="delegated-group-count">{words.delegated.tasksCount(tasks.length)}</span>
          {workingCount > 0 && <span className="delegated-group-working">{words.delegated.workingCount(workingCount)}</span>}
          {finishedCount > 0 && <span className="delegated-group-finished">{words.delegated.finishedCount(finishedCount)}</span>}
        </button>
        {finishedCount > 0 && (
          <button
            type="button"
            className="link delegated-group-clear"
            data-hint={hints.clearFinishedDelegatedTasks}
            onClick={() => connection.send({ type: "conversation.delegation.clear-finished", conversationId, plugin })}
          >
            {words.tasks.clearFinished}
          </button>
        )}
      </div>
      {open && (
        <ul className="delegated-group-items">
          {tasks.map((task) => (
            <li key={task.id}>
              <DelegatedTaskRow task={task} profile={profileNameOf(task, profiles)} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const withoutBlankLines = (text: string) => text.replace(/\n\s*\n/g, "\n");

function DelegatedTaskRow({ task, profile }: { task: Conversation; profile: string }) {
  const reply = task.startedBy?.reply ?? null;
  const now = useClock(reply === null);
  const detail = reply ? reply.opening && withoutBlankLines(reply.opening) : task.activity?.title;
  return (
    <>
      <div className="delegated-task-text">
        <span data-hint={hints.delegatedTask}>
          {reply ? delegatedEndLabels[reply.ended] : words.delegated.working}:{" "}
          <button type="button" className="link" data-hint={hints.openDelegatedTask} onClick={() => (location.hash = `#/c/${task.id}`)}>
            {task.title}
          </button>{" "}
          {words.delegated.onProfile(profile)}
          {!reply && words.delegated.forDuration(formatDuration(now - task.createdAt))}
        </span>
        {(detail || !reply) && <span className="delegated-task-detail">{detail}</span>}
      </div>
      {!reply && isBusy(task) && (
        <button type="button" className="link" data-hint={hints.stopDelegatedTask} onClick={() => connection.send({ type: "conversation.cancel", conversationId: task.id })}>
          {words.tasks.stop}
        </button>
      )}
      {reply && (
        <button
          type="button"
          className="link"
          data-hint={hints.dismissDelegatedTask}
          onClick={() => connection.send({ type: "conversation.delegation.dismiss", conversationId: task.id })}
        >
          {words.tasks.dismiss}
        </button>
      )}
    </>
  );
}

function UsageLimitNotice({ conversationId, wait }: { conversationId: string; wait: UsageLimitWait }) {
  return (
    <section className="usage-limit" aria-label={words.usageLimit.label}>
      <span data-hint={hints.usageLimit}>{usageLimitStatus(wait)}</span>
      <button type="button" data-hint={hints.continueAfterUsageLimit} onClick={() => connection.send({ type: "conversation.usage-limit.continue", conversationId })}>
        {words.usageLimit.continueNow}
      </button>
      <button
        type="button"
        className="link"
        data-hint={hints.stopWaitingForUsageLimit}
        onClick={() => connection.send({ type: "conversation.usage-limit.stop-waiting", conversationId })}
      >
        {words.usageLimit.stopWaiting}
      </button>
    </section>
  );
}

/** `!git status` in the message box runs `git status` instead of messaging the agent. */
const commandIn = (text: string) => (text.trimStart().startsWith("!") ? text.trimStart().slice(1).trim() : null);

function CommandOutputsAttached({ commands, conversationId }: { commands: UserCommand[]; conversationId: string }) {
  if (commands.length === 0) return null;
  const drop = () => connection.send({ type: "conversation.drop-command-outputs", conversationId, commandIds: commands.map(({ commandId }) => commandId) });
  return (
    <div className="command-outputs-attached" data-hint={hints.commandOutputsAttached}>
      <span>{words.composer.commandOutputs(commands.length)}</span>
      <button type="button" className="icon" aria-label={words.composer.dropCommandOutputs} onClick={drop}>
        ✕
      </button>
    </div>
  );
}

const busyPlaceholders: Record<EnterWhileBusy, string> = {
  steer: words.composer.busySteer,
  "after-turn": words.composer.busyAfterTurn,
};

function busyPlaceholder(canSteer: boolean, enterWhileBusy: EnterWhileBusy, escStops: EscStops) {
  const escDoes = escStops === "never" ? null : words.composer.escStopsIt[escStops];
  if (!canSteer) return words.composer.busyNoSteer(escDoes);
  const other = enterWhileBusy === "steer" ? "after-turn" : "steer";
  return words.composer.busy(busyPlaceholders[enterWhileBusy], keyLabels().option, busyPlaceholders[other], escDoes);
}

/** While the agent works: one button per way of sending, the one Enter does first. */
function BusySendButtons({ canSteer, enterWhileBusy, onSend }: { canSteer: boolean; enterWhileBusy: EnterWhileBusy; onSend: (afterTurn: boolean) => void }) {
  const keys = shortcutKeys();
  if (!canSteer) {
    return (
      <button className="queue-message" data-shortcut={keys.send} onClick={() => onSend(true)}>
        {words.composer.queue}
      </button>
    );
  }
  const steer = (
    <button
      key="steer"
      className="queue-message"
      data-hint={hints.steerMessage}
      data-shortcut={enterWhileBusy === "steer" ? keys.send : keys.sendTheOtherWay}
      onClick={() => onSend(false)}
    >
      {words.composer.steer}
    </button>
  );
  const afterTurn = (
    <button
      key="after-turn"
      className="queue-message"
      data-hint={hints.afterTurnMessage}
      data-shortcut={enterWhileBusy === "after-turn" ? keys.send : keys.sendTheOtherWay}
      onClick={() => onSend(true)}
    >
      {words.composer.afterTurn}
    </button>
  );
  return enterWhileBusy === "steer" ? [steer, afterTurn] : [afterTurn, steer];
}

/** While the message is /later or /remind with a time, when that is; the menu has gone by then. */
function ReminderCommandPreview({ text, morning }: { text: string; morning: number }) {
  const command = reminderCommandIn(text);
  if (!command?.writtenArguments.trim()) return null;
  const reminder = reminderFromCommand(command, new Date(), morning);
  return (
    <div className={`reminder-command-preview ${reminder ? "" : "invalid"}`} role="status">
      {reminder ? `⏰ ${t.reminders.modes[reminder.mode]} → ${reminderTimeText(reminder.at)}${reminder.note ? ` · “${reminder.note}”` : ""}` : t.reminders.notATimeOpensPicker}
    </div>
  );
}

function Composer({
  conversation,
  reminderMorning,
  dispatch,
  delegatedTasks,
  profiles,
  events,
  holdsEarliest,
  pendingCommands,
  promptTemplates,
  voiceSettings,
  voiceEngine,
  sandboxAllowed = null,
  workspacePlugins = null,
  onManageTemplates,
  onMessageSent,
}: {
  conversation: Conversation;
  reminderMorning: number;
  dispatch: Dispatch<AppAction>;
  delegatedTasks: Conversation[];
  profiles: Profile[];
  events: StoredEvent[];
  holdsEarliest: boolean;
  pendingCommands: UserCommand[];
  promptTemplates: PromptTemplate[];
  voiceSettings: VoiceSettings;
  voiceEngine: VoiceEngineStatus;
  sandboxAllowed?: readonly string[] | null;
  workspacePlugins?: Record<string, boolean> | null;
  onManageTemplates: () => void;
  onMessageSent: () => void;
}) {
  const [text, setText] = useDraft(conversation.id);
  const [pickingTemplate, setPickingTemplate] = useState(false);
  const [pickingEmoji, setPickingEmoji] = useState(false);
  const [findingTemplate, setFindingTemplate] = useState(false);
  const [fillingTemplate, setFillingTemplate] = useState(false);
  useEffect(() => {
    if (!text) setFillingTemplate(false);
  }, [text]);
  const templatesButton = useRef<HTMLButtonElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  useClosing(pickingEmoji, [emojiButton, emojiPickerRef], () => setPickingEmoji(false));
  const busy = isBusy(conversation);
  const [stopStage, setStopStage] = useState<"idle" | "stopping" | "force">("idle");
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setStopStage("idle");
    return () => clearTimeout(stopTimer.current);
  }, [conversation.id]);
  useEffect(() => {
    if (busy) return;
    clearTimeout(stopTimer.current);
    setStopStage("idle");
  }, [busy]);
  const queued = conversation.queuedMessages;
  const command = commandIn(text);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const messageBox = useMessageBox();
  const [placedByCode, setPlacedByCode] = useState(0);
  const revealPlainBox = () => {
    if (messageBox === "plain") setPlacedByCode((count) => count + 1);
  };
  useLayoutEffect(() => {
    if (!placedByCode || !textarea.current) return;
    revealPlainBoxText(textarea.current, document.activeElement === textarea.current);
  }, [placedByCode]);
  useWordsFromTabs(conversation.id, setText, textarea);
  const messageArea = useRef<HTMLDivElement>(null);
  const composerHeight = useComposerHeightIn(messageArea, textarea);
  const images = useComposerImages(conversation.id, text, setText, textarea);
  const droppedFiles = useDroppedFiles(conversation.id, setText, textarea);
  const attaching = images.uploading || droppedFiles.copying;
  const typingAidAttributes = useTypingAidAttributes();
  const { enabled: spellCheck } = useSpellCheck();
  const enterWhileBusy = useEnterWhileBusy();
  const canSteer = harnessSteers[conversation.harness];
  const commandsStopEnds = canSteer ? [] : (conversation.activity?.commands ?? []);
  const asksBeforeStopping = busy && stopStage === "idle" && commandsStopEnds.length > 0;
  const [stopConfirmRequest, setStopConfirmRequest] = useState<object | null>(null);
  const escStops = useEscStops();
  const [escArmed, setEscArmed] = useState(false);
  const escArmedUntil = useRef(0);
  const escDisarmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const disarmEsc = () => {
    clearTimeout(escDisarmTimer.current);
    escArmedUntil.current = 0;
    setEscArmed(false);
  };
  /** A hidden conversation keeps its state but loses its effects, so this also runs when it shows again. */
  useEffect(() => {
    disarmEsc();
    return () => clearTimeout(escDisarmTimer.current);
  }, []);
  useEffect(() => {
    if (!busy || escStops !== "twice") disarmEsc();
  }, [busy, escStops]);
  const stoppedEdit = useStoppedMessageEdit({ conversation, events, holdsEarliest, busy });
  const pluginCommands = usePluginCommands(conversation.id);
  useEffect(() => textarea.current?.focus(), []);

  const sendToConversation = (message: ClientMessage) => {
    const sent = connection.send(message);
    if (sent) onMessageSent();
    return sent;
  };
  const sendPrompt = (message: string, imageIds: string[], afterTurn: boolean) => {
    if (!sendToConversation({ type: "conversation.prompt", conversationId: conversation.id, text: message, imageIds, afterTurn })) return;
    stopReading();
    forgetSpokenReply(conversation.id);
    const dictated = dictation.takeDictated() && speaksReplies(voiceSettings);
    if (dictated && voiceSettings.keepTalking) spokenConversationIn(conversation.id).sentFromTheMessageBox(events);
    else if (dictated) awaitSpokenReply(conversation.id, events);
    else endSpokenConversation(conversation.id);
    setText("");
    images.clearAfterSending();
  };
  const send = (afterTurn = false, message = text) => {
    const command = commandIn(message);
    if (!message.trim() || command === "" || attaching || stoppedEdit.goingBack) return;
    if (isLoginCommand(message)) {
      requestLogin(conversation.id);
      setText("");
      return;
    }
    const sideChatQuestion = sideChatQuestionIn(message);
    if (sideChatQuestion !== null) {
      askBeside(conversation, sideChatQuestion);
      setText("");
      return;
    }
    const reminderCommand = reminderCommandIn(message);
    if (reminderCommand) {
      const reminder = reminderFromCommand(reminderCommand, new Date(), reminderMorning);
      if (reminder) setReminder(conversation, reminder, dispatch);
      else openReminderPicker(conversation.id, dispatch, { text: reminderCommand.writtenArguments, mode: reminderCommand.mode });
      setText("");
      return;
    }
    const panelLine = conversation.harness === "claude" ? panelCommandLine(message) : null;
    if (panelLine) {
      requestPanelCommand(conversation.id, panelLine);
      setText("");
      return;
    }
    if (pluginCommands.run(message, () => setText(""))) return;
    if (command !== null) {
      if (sendToConversation({ type: "conversation.run-command", conversationId: conversation.id, command })) setText("");
      return;
    }
    const imageIds = images.referenced.map(({ imageId }) => imageId);
    if (stoppedEdit.editing) void stoppedEdit.replace().then((replaced) => replaced && sendPrompt(message, imageIds, afterTurn));
    else sendPrompt(message, imageIds, afterTurn);
  };
  const dictation = useDictation({ conversationId: conversation.id, settings: voiceSettings, textarea, setText, sendNow: () => send(enterWhileBusy === "after-turn") });
  useEffect(() => {
    if (!text) dictation.clearOriginals();
  }, [text]);
  const closeTemplates = () => {
    setPickingTemplate(false);
    textarea.current?.focus();
  };
  const sendTemplate = (message: string) => {
    if (sendToConversation({ type: "conversation.prompt", conversationId: conversation.id, text: message, imageIds: [], afterTurn: enterWhileBusy === "after-turn" })) closeTemplates();
  };
  const insertTemplate = (message: string) => {
    setText((current) => joinDrafts(current, message));
    revealPlainBox();
    closeTemplates();
  };
  const select = (range: TextRange) => {
    textarea.current?.focus();
    textarea.current?.setSelectionRange(range.start, range.end);
  };
  const closeTemplateFinder = () => {
    const range = { start: textarea.current?.selectionStart ?? text.length, end: textarea.current?.selectionEnd ?? text.length };
    flushSync(() => setFindingTemplate(false));
    select(range);
  };
  /** Code-completion style: the template goes in at the caret with its first value to fill in selected, and Tab goes on to the next. */
  const insertTemplateAtCaret = (template: string) => {
    const start = textarea.current?.selectionStart ?? text.length;
    const end = textarea.current?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + template + text.slice(end);
    const caretAfter = { start: start + template.length, end: start + template.length };
    flushSync(() => {
      setText(next);
      setFindingTemplate(false);
      setFillingTemplate(true);
    });
    select(placeholdersIn(next).find((placeholder) => placeholder.start >= start) ?? caretAfter);
  };
  const goToPlaceholder = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey || !fillingTemplate) return false;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const placeholder = adjacentPlaceholder(text, { start: selectionStart, end: selectionEnd }, event.shiftKey ? -1 : 1);
    if (!placeholder) return false;
    event.preventDefault();
    event.currentTarget.setSelectionRange(placeholder.start, placeholder.end);
    return true;
  };
  const stop = () => {
    if (stopStage !== "idle") return;
    connection.send({ type: "conversation.cancel", conversationId: conversation.id });
    setStopStage("stopping");
    stopTimer.current = setTimeout(() => setStopStage("force"), STOP_FORCE_GRACE_MS);
  };
  const stopFromConfirmation = () => {
    stop();
    textarea.current?.focus();
  };
  const forceStop = () => {
    clearTimeout(stopTimer.current);
    connection.send({ type: "conversation.cancel", conversationId: conversation.id, force: true });
    setStopStage("force");
  };
  const remove = (message: QueuedMessage) =>
    connection.send({ type: "conversation.queue.remove", conversationId: conversation.id, messageId: message.id });
  const pullBack = (message: QueuedMessage) => {
    remove(message);
    const restoredText = images.restore(message.text, message.imageIds);
    setText((current) => joinDrafts(current, restoredText));
    revealPlainBox();
    textarea.current?.focus();
  };
  const afterTurnFor = (event: KeyboardEvent<HTMLTextAreaElement>) => !canSteer || (enterWhileBusy === "after-turn") !== event.altKey;
  const slashCommands = useSlashCommandMenu({
    conversationId: conversation.id,
    harness: conversation.harness,
    profileId: conversation.profileId,
    pluginsOff: usePluginsOff(profiles, conversation.profileId, sandboxAllowed, workspacePlugins),
    events,
    text,
    setText,
    run: (message, event) => send(afterTurnFor(event), message),
  });
  const [caret, setCaret] = useState(0);
  const mentions = useMentionMenu({ conversationId: conversation.id, text, caret, setText, setCaret, textarea });
  const history = usePromptHistory({
    conversationId: conversation.id,
    events,
    holdsEarliest,
    inTheBox: { text, attachments: images.attachments },
    put: (content, recalled) => {
      images.replace(content.attachments);
      setText(content.text);
      setCaret(content.text.length);
      revealPlainBox();
      stoppedEdit.recalled(recalled);
    },
  });
  const emojiMenu = useEmojiShortcodeMenu({ text, caret, setText, setCaret, textarea });
  const insertEmoji = (emoji: string) => {
    const start = textarea.current?.selectionStart ?? caret;
    const end = textarea.current?.selectionEnd ?? start;
    const nextText = text.slice(0, start) + emoji + text.slice(end);
    const nextCaret = start + emoji.length;
    flushSync(() => {
      setText(nextText);
      setCaret(nextCaret);
    });
    setPickingEmoji(false);
    textarea.current?.focus();
    textarea.current?.setSelectionRange(nextCaret, nextCaret);
  };
  const suggestions = history.showing ? noSuggestions : slashCommands.menu ? slashCommands : mentions.menu ? mentions : emojiMenu;
  const placeholder = busy
    ? stopStage === "force"
      ? words.composer.notResponding
      : busyPlaceholder(canSteer, enterWhileBusy, escStops)
    : words.composer.idle(harnessLabels[conversation.harness]);
  const typed = (value: string, caret: number) => {
    setText(value);
    setCaret(caret);
    if (!value) stoppedEdit.stopEditing();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (findsTemplate(event.nativeEvent)) {
      event.preventDefault();
      setPickingTemplate(false);
      setFindingTemplate(true);
      return;
    }
    if (suggestions.onKeyDown(event) || goToPlaceholder(event) || movedCaretToLineEdge(event.nativeEvent)) return;
    const lastQueued = queued.at(-1);
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && enterSends(event)) {
      event.preventDefault();
      send(afterTurnFor(event));
    } else if (event.key === "ArrowUp" && !text && lastQueued) {
      event.preventDefault();
      pullBack(lastQueued);
    } else if (event.key === "Escape" && busy && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const action = escapeAction(escStops, escArmedUntil.current, Date.now(), event.repeat);
      if (asksBeforeStopping) {
        if (action !== "ignore") setStopConfirmRequest({});
      } else if (action === "stop") {
        disarmEsc();
        stop();
      } else if (action === "arm") {
        setEscArmed(true);
        escArmedUntil.current = Date.now() + ESC_AGAIN_MS;
        clearTimeout(escDisarmTimer.current);
        escDisarmTimer.current = setTimeout(disarmEsc, ESC_AGAIN_MS);
      }
    } else if (event.key === "Escape" && stoppedEdit.editing) {
      event.preventDefault();
      stoppedEdit.stopEditing();
    } else history.onKeyDown(event);
  };

  return (
    <div ref={messageArea} className="composer-area">
      <ComposerGrip textarea={textarea} />
      {conversation.usageLimit && <UsageLimitNotice conversationId={conversation.id} wait={conversation.usageLimit} />}
      {conversation.asyncTasks.length > 0 && <BackgroundTasks conversationId={conversation.id} tasks={conversation.asyncTasks} />}
      {delegatedTasks.length > 0 && <DelegatedTasks conversationId={conversation.id} tasks={delegatedTasks} profiles={profiles} />}
      {conversation.jobWaits.length > 0 && <JobWaits conversationId={conversation.id} waits={conversation.jobWaits} />}
      {conversation.planUsageAlerts.length > 0 && <PlanUsageAlerts conversationId={conversation.id} alerts={conversation.planUsageAlerts} />}
      {queued.length > 0 && <QueuedMessages conversationId={conversation.id} harness={conversation.harness} messages={queued} onEdit={pullBack} onRemove={remove} />}
      <CommandOutputsAttached commands={pendingCommands} conversationId={conversation.id} />
      <PastedImages conversationId={conversation.id} attachments={images.referenced} uploadingNumbers={images.uploadingNumbers} onRemove={images.detach} />
      {images.problem && (
        <div className="composer-problem" role="alert">
          {images.problem}
        </div>
      )}
      <ReminderCommandPreview text={text} morning={reminderMorning} />
      {droppedFiles.problem && (
        <div className="composer-problem" role="alert">
          {droppedFiles.problem}
        </div>
      )}
      {dictation.problem && (
        <div className="composer-problem" role="alert">
          {dictation.problem}
        </div>
      )}
      {pluginCommands.shown}
      {stoppedEdit.editing && (
        <div className="editing-stopped" role="status">
          {words.composer.editingStopped}
        </div>
      )}
      {stoppedEdit.editing?.problem && (
        <div className="composer-problem" role="alert">
          {stoppedEdit.editing.problem}
        </div>
      )}
      <div
        className={command === null ? "composer" : "composer shell-mode"}
        onDragOver={images.onDragOver}
        onDrop={(event) => {
          images.onDrop(event);
          droppedFiles.onDrop(event);
        }}
      >
        {suggestions.menu}
        {messageBox === "formatted" ? (
          <FormattedBox
            text={text}
            facade={textarea}
            placeholder={placeholder}
            attributes={{ ...typingAidAttributes, spellCheck, ...suggestions.textareaAttributes }}
            style={composerHeight === null ? undefined : { minHeight: composerHeight }}
            onText={typed}
            onCaret={setCaret}
            onKeyDown={onKeyDown}
            onPaste={images.onPaste}
          />
        ) : (
          <textarea
            {...typingAidAttributes}
            spellCheck={spellCheck}
            {...suggestions.textareaAttributes}
            ref={textarea}
            value={text}
            rows={Math.min(10, Math.max(2, text.split("\n").length))}
            style={composerHeight === null ? undefined : { minHeight: composerHeight }}
            placeholder={placeholder}
            onChange={(event) => typed(event.target.value, event.target.selectionStart)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={images.onPaste}
          />
        )}
        {findingTemplate && <TemplateFinder templates={promptTemplates} opener={textarea} onInsert={insertTemplateAtCaret} onClose={closeTemplateFinder} />}
        {pickingTemplate && (
          <TemplatePicker
            templates={promptTemplates}
            opener={templatesButton}
            onSend={sendTemplate}
            onInsert={insertTemplate}
            onManage={() => {
              setPickingTemplate(false);
              onManageTemplates();
            }}
            onClose={closeTemplates}
          />
        )}
        {pickingEmoji && (
          <div ref={emojiPickerRef} className="emoji-picker-anchor">
            <EmojiPicker
              onPick={insertEmoji}
              onClose={() => {
                setPickingEmoji(false);
                textarea.current?.focus();
              }}
            />
          </div>
        )}
        <div className="composer-actions">
          {messageBox === "formatted" && <FormatBarToggle />}
          <DictateButton dictation={dictation} />
          {command === null && (
            <AttachButton
              onPicked={(files) => {
                images.onPicked(files.filter(goesInAsImage));
                droppedFiles.onPicked(files.filter((file) => !goesInAsImage(file)));
                textarea.current?.focus();
              }}
            />
          )}
          {command === null && (
            <button
              ref={emojiButton}
              type="button"
              className="icon emoji-button"
              aria-label={t.emojis.buttonLabel}
              aria-haspopup="dialog"
              aria-expanded={pickingEmoji}
              data-hint={hints.emojiPicker}
              onClick={() => {
                setPickingTemplate(false);
                setPickingEmoji((open) => !open);
              }}
            >
              <LineIcon shape="smile" />
            </button>
          )}
          {command === null && (
            <button
              ref={templatesButton}
              type="button"
              className="templates"
              aria-haspopup="dialog"
              aria-expanded={pickingTemplate}
              data-hint={hints.promptTemplates}
              data-shortcut={shortcutKeys().templates}
              onClick={() => {
                setPickingEmoji(false);
                setPickingTemplate((open) => !open);
              }}
            >
              {words.composer.templates}
            </button>
          )}
          {command !== null ? (
            <button className="run-command" data-hint={hints.runCommand} data-shortcut={shortcutKeys().send} onClick={() => send()} disabled={!command}>
              {words.composer.run}
            </button>
          ) : (
            busy && text.trim() && <BusySendButtons canSteer={canSteer} enterWhileBusy={enterWhileBusy} onSend={send} />
          )}
          {asksBeforeStopping ? (
            <ConfirmButton
              className="stop stop-idle"
              label={words.composer.stop}
              hint={hints.stopEndsCommands(commandsStopEnds)}
              armedText={words.composer.stopAndEndCommands(commandsStopEnds.length)}
              armedHint={hints.stopEndsCommandsArmed(commandsStopEnds)}
              armRequest={stopConfirmRequest}
              onArmedChange={(armed) => armed && setStopConfirmRequest(null)}
              shortcut={escStops === "never" ? undefined : shortcutKeys().stop}
              onConfirm={stopFromConfirmation}
            >
              {words.composer.stop}
            </ConfirmButton>
          ) : busy ? (
            <button
              className={escArmed && stopStage === "idle" ? "stop stop-idle stop-armed" : `stop stop-${stopStage}`}
              data-shortcut={escStops === "never" ? undefined : escStops === "twice" ? `${shortcutKeys().stop} ${shortcutKeys().stop}` : shortcutKeys().stop}
              data-hint={hints.stop}
              onClick={stopStage === "idle" ? stop : forceStop}
            >
              {stopStage === "idle" ? (escArmed ? words.composer.escAgainToStop : words.composer.stop) : stopStage === "stopping" ? words.composer.stopping : words.composer.forceStop}
            </button>
          ) : (
            command === null && (
              <button className="send" data-shortcut={shortcutKeys().send} data-hint={hints.sendMessage} onClick={() => send()} disabled={!text.trim() || attaching || stoppedEdit.goingBack}>
                {words.composer.send}
              </button>
            )
          )}
        </div>
      </div>
      <DictationLines dictation={dictation} settings={voiceSettings} engine={voiceEngine} />
    </div>
  );
}

/** Files picked from the system's file picker go in as dropped ones do. */
function AttachButton({ onPicked }: { onPicked: (files: File[]) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="icon attach-button" aria-label={words.composer.attachFiles} data-hint={hints.attachFiles} onClick={() => picker.current?.click()}>
        <LineIcon shape="paperclip" />
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          onPicked([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
    </>
  );
}

/** `/btw`: a side chat beside the conversation, or beside the one this side chat is about; asked straight away when there is a question. */
function askBeside(conversation: Conversation, question: string) {
  const parentId = sideChatParentOf(conversation);
  if (!question.trim()) return askInSideChat(parentId);
  void startSideChat(parentId, question).catch((caught: unknown) => {
    changeDraftText(`side-chat-${parentId}`, () => question);
    setSideChatStartError(parentId, caught instanceof Error ? caught.message : String(caught));
    askInSideChat(parentId);
  });
}

/** Words a plugin's workspace tab adds to this conversation's composer, after what the user already wrote, with the caret after them. */
function useWordsFromTabs(conversationId: string, setText: Dispatch<SetStateAction<string>>, textarea: RefObject<HTMLTextAreaElement | null>) {
  useEffect(
    () =>
      onWordsForComposer((words) => {
        if (words.conversationId !== conversationId) return false;
        flushSync(() => setText((current) => joinDrafts(current, words.text)));
        const box = textarea.current;
        box?.focus();
        box?.setSelectionRange(box.value.length, box.value.length);
        return true;
      }),
    [conversationId],
  );
}

export function ChatPanel({
  conversation,
  delegatedTasks,
  broughtTasks = [],
  profiles,
  promptTemplates,
  voiceSettings,
  voiceEngine,
  userPicture,
  people,
  ownerId,
  onManageTemplates,
  open,
  canvasVisible,
  onFork,
  reminderMorning,
  dispatch,
  side,
  sandbox,
  homeDir,
  shareBadge = null,
  onShare,
  forkOrigin = null,
}: {
  conversation: Conversation;
  /** The conversations this one's plugin tools started that the user hasn't dismissed. */
  delegatedTasks: Conversation[];
  /** Tasks for the agent you brought into a room, which work in this conversation, waiting for your OK. */
  broughtTasks?: BroughtTaskWaiting[];
  profiles: Profile[];
  promptTemplates: PromptTemplate[];
  voiceSettings: VoiceSettings;
  voiceEngine: VoiceEngineStatus;
  /** The user's profile picture next to their messages; null leaves the person icon. */
  userPicture: string | null;
  /** Who writes the messages, the owner first. */
  people: Person[];
  /** Whose picture `userPicture` is. */
  ownerId: string | null;
  onManageTemplates: () => void;
  open: OpenConversation;
  canvasVisible: boolean;
  onFork: (throughTurnSeq?: number) => void;
  reminderMorning: number;
  dispatch: Dispatch<AppAction>;
  /** For a side chat in the column beside its conversation. */
  side?: { parent: Conversation; onOpenAsConversation: () => void };
  sandbox: ConversationSandbox;
  homeDir: string;
  /** How many read it and wait at its door, while it is shared; null while it isn't. */
  shareBadge?: ShareCounts | null;
  /** Missing for a conversation that can't be shared on its own. */
  onShare?: () => void;
  forkOrigin?: ForkOrigin | null;
}) {
  const timeline = useTimeline(open.events);
  const sideChatShown = conversation.id in useSideChatsShown();
  const readingAs = replyReadingOf(voiceSettings);
  const messageWriters = useMemo(() => ({ people, ownerId, ownerPicture: userPicture, you: ownerId }), [people, ownerId, userPicture]);
  useEffect(() => readWhenSpokenTurnEnds(conversation.id, open.events, timeline, readingAs), [timeline]);
  useEffect(
    () => () => {
      stopReadingIn(conversation.id);
      endSpokenConversation(conversation.id);
    },
    [conversation.id],
  );
  const begun = useMemo(() => !open.loaded || hasBegun(open.events), [open.loaded, open.events]);
  const pendingCommands = useMemo(() => awaitingDelivery(timeline.flatMap((block) => (block.kind === "command" ? [block.command] : []))), [timeline]);
  const awaitingPermission = useMemo(() => toolCallsAwaitingPermission(timeline), [timeline]);
  useEffect(
    () => followSpokenConversation(conversation.id, { events: open.events, timeline, canvas: open.canvas, awaitingApproval: awaitingPermission.size > 0 }, readingAs),
    [timeline, open.canvas, awaitingPermission],
  );
  const endsOfReplies = useMemo(() => replyEnds(timeline), [timeline]);
  const sandboxSignIn = useMemo(
    () => ({ inSandbox: sandbox.sandboxed, profileSandboxSignedIn: Boolean(profiles.find(({ id }) => id === conversation.profileId)?.sandboxSignedIn) }),
    [sandbox.sandboxed, profiles, conversation.profileId],
  );
  const sandboxOfChat = sandbox.sandboxed ? { owner: workspaceSandbox(conversation.workspaceId), setting: sandbox.setting, questions: sandbox.networkQuestions } : null;
  const { endsOfTurns, reached } = useTurnsOf(timeline, sandboxOfChat, conversation.id);
  const timelineNow = useRef(timeline);
  useLayoutEffect(() => {
    timelineNow.current = timeline;
  }, [timeline]);
  const { ref, onScroll, holdPlace, isPinned, rememberPlace, awayFromLatest, jumpToLatest, followTarget } = useScrollAnchor();
  const earlier = useEarlierHistory(open);
  const { firstLoaded, loadFrom, loadEarlier } = useLoadedEntries(timeline, open.loaded, { holdPlace, isPinned }, earlier);
  const [subagentToShow, setSubagentToShow] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!subagentToShow) return;
    const cards = subagentToShow.flatMap((toolCallId) => ref.current?.querySelector<HTMLDetailsElement>(`[data-tool-call-id="${CSS.escape(toolCallId)}"]`) ?? []);
    cards.forEach((card) => (card.open = true));
    const innermostId = subagentToShow.at(-1);
    if (innermostId) {
      followTarget(() => {
        const card = ref.current?.querySelector<HTMLDetailsElement>(`[data-tool-call-id="${CSS.escape(innermostId)}"]`);
        return card?.open ? latestWorkIn(card) : null;
      });
    }
    setSubagentToShow(null);
  }, [subagentToShow]);
  const onTimelineScroll = () => {
    onScroll();
    const scroller = ref.current;
    if (scroller && scroller.scrollTop < scroller.clientHeight) loadEarlier();
  };
  const busy = isBusy(conversation);
  const subagents = useMemo(() => subagentsIn(timeline), [timeline]);
  const subagentStates = useMemo(() => new Map(subagents.map((block) => [block.toolCallId, subagentState(block, busy)])), [subagents, busy]);
  const runningSteps = useMemo(() => (busy ? stepsRunning(timeline) : new Set<string>()), [timeline, busy]);
  const runningSubagents = subagents.filter((block) => subagentStates.get(block.toolCallId) === "running");
  const showSubagent = (subagent: SubagentBlock) => {
    loadFrom(timeline.findIndex((block) => subagentsIn([block]).includes(subagent)));
    setSubagentToShow([...subagentsAround(timeline, subagent), subagent].map(({ toolCallId }) => toolCallId));
  };
  const showRunningSubagent = () => {
    if (runningSubagents[0]) showSubagent(runningSubagents[0]);
  };
  const waitingApprovals = useMemo(() => approvalsWaiting(timeline), [timeline]);
  const approvalsOutOfView = useApprovalsOutOfView(ref, waitingApprovals, firstLoaded);
  const [approvalToShow, setApprovalToShow] = useState<string | null>(null);
  useEffect(() => {
    if (!approvalToShow) return;
    ref.current?.querySelector(`[data-permission-id="${CSS.escape(approvalToShow)}"]`)?.scrollIntoView({ block: "center" });
    setApprovalToShow(null);
  }, [approvalToShow]);
  const showApproval = (approval: PermissionBlock) => {
    loadFrom(timeline.indexOf(approval));
    setApprovalToShow(approval.permissionId);
  };
  useOwnMessageSteps({ timeline, timelineRef: ref, firstLoaded, loadFrom, earlier, rememberPlace, jumpToLatest, takesSteps: !side });
  const find = useFind({ conversationId: conversation.id, historyLoaded: open.loaded, timeline, timelineRef: ref, firstLoaded, loadFrom, earlier, firstHeldSeq: open.events[0]?.seq, rememberPlace });
  const editsInCanvas = useEditsInCanvas();
  const canvasShowsEdits = canvasVisible && editsInCanvas;
  return (
    <ToolCallsAwaitingPermission.Provider value={awaitingPermission}>
      <SubagentStates.Provider value={subagentStates}>
        <StepsAtWork.Provider value={runningSteps}>
          <CanvasShowsEdits.Provider value={canvasShowsEdits}>
            <ConversationBusy.Provider value={busy}>
              <MessageWriters.Provider value={messageWriters}>
                <ReadsRepliesAloud.Provider value={readingAs}>
                  <TimelineNow.Provider value={timelineNow}>
                    {side ? (
                      <SideChatHeader sideChat={conversation} parent={side.parent} onOpenAsConversation={side.onOpenAsConversation} />
                    ) : (
                      <ChatHeader
                        conversation={conversation}
                        profiles={profiles}
                        runningSubagents={runningSubagents.length}
                        onShowRunningSubagent={showRunningSubagent}
                        onFind={find.open}
                        onFork={onFork}
                        onRemind={() => openReminderPicker(conversation.id, dispatch)}
                        onSideChat={conversation.sideChatOf ? null : () => toggleSideChat(conversation.id)}
                        sideChatShown={sideChatShown}
                        forkable={canFork(conversation, open)}
                        begun={begun}
                        sandbox={sandbox}
                        onOpenSandbox={() => openWorkspaceSandbox(dispatch, conversation.workspaceId)}
                        shareBadge={shareBadge}
                        onShare={onShare}
                        forkOrigin={forkOrigin}
                        onOpenConversation={(conversationId) => dispatch({ type: "select", conversationId })}
                      />
                    )}
                    {find.query !== null && <FindBar find={find} />}
                    <MatchesFind.Provider value={find.matches}>
                      <SubagentToShow.Provider value={subagentToShow}>
                        <ForkThroughTurn.Provider value={!side && canFork(conversation, open) ? onFork : null}>
                          <SandboxSignInContext.Provider value={sandboxSignIn}>
                          <TurnsReachedOfTimeline.Provider value={reached}>
                          <div className="timeline" ref={ref} onScroll={onTimelineScroll}>
                            {!open.loaded && <div className="notice-line">{words.timeline.loading}</div>}
                            {open.loaded && timeline.length === 0 && <div className="notice-line">{words.timeline.empty(harnessLabels[conversation.harness])}</div>}
                            {(firstLoaded > 0 || earlier.available) && (
                              <button type="button" className="notice-line load-earlier" onClick={loadEarlier}>
                                {earlierEntriesLabel(firstLoaded, earlier)}
                              </button>
                            )}
                            {timeline.slice(firstLoaded).map((block, offset) => (
                              <TimestampedEntry
                                key={block.key}
                                block={block}
                                startsGroup={offset === 0 || startsAuthorGroup(timeline, firstLoaded + offset)}
                                harness={conversation.harness}
                                agentName={agentNames[conversation.harness]}
                                conversationId={conversation.id}
                                endsReply={endsOfReplies.get(block.key)}
                                endsTurnBegunAt={endsOfTurns.get(block.key)}
                              />
                            ))}
                            {conversation.status === "running" && <div className="working">{words.timeline.working}</div>}
                            {side && <SendToMainChat parent={side.parent} timeline={timeline} busy={busy} />}
                          </div>
                          </TurnsReachedOfTimeline.Provider>
                          </SandboxSignInContext.Provider>
                        </ForkThroughTurn.Provider>
                      </SubagentToShow.Provider>
                    </MatchesFind.Provider>
                    {awayFromLatest && <JumpToLatest onJump={jumpToLatest} />}
                    {approvalsOutOfView.length > 0 && <ApprovalsWaiting approvals={approvalsOutOfView} timeline={timeline} onShow={showApproval} />}
                    {runningSubagents.length > 0 && <RunningSubagents conversationId={conversation.id} subagents={runningSubagents} onShow={showSubagent} />}
                    {conversation.openInTerminal && (
                      <div className="terminal-warning" role="status">
                        {words.timeline.openInTerminal(words.terminalActivity[conversation.openInTerminal])}
                      </div>
                    )}
                    {broughtTasks.map((task) => (
                      <BroughtTaskCard key={task.id} task={task} />
                    ))}
                    {conversation.busyWith === "preparing-sandbox" && <SetupCard setup={sandbox.setup} onOpen={() => openSandboxOf(dispatch, conversation)} />}
                    <ImageFileChangedCard of={sandbox.imageFile} />
                    <HeldChangeCard
                      changes={sandbox.heldChanges}
                      holdsTooMany={sandbox.holdsTooMany}
                      agentName={(profileId) => profiles.find(({ id }) => id === profileId)?.name ?? t.rooms.agentGone}
                      countOf={t.rooms.approvalPosition}
                      homeDir={homeDir}
                      unknownAgent={t.shell.workspaceSandbox.anAgentHere}
                    />
                    {!side && <ReminderBanner conversation={conversation} dispatch={dispatch} />}
                    <Composer
                      conversation={conversation}
                      reminderMorning={reminderMorning}
                      dispatch={dispatch}
                      delegatedTasks={delegatedTasks}
                      profiles={profiles}
                      events={open.events}
                      holdsEarliest={!open.hasEarlier}
                      pendingCommands={pendingCommands}
                      promptTemplates={promptTemplates}
                      voiceSettings={voiceSettings}
                      voiceEngine={voiceEngine}
                      sandboxAllowed={sandbox.sandboxed ? sandbox.sandboxPlugins : null}
                      workspacePlugins={sandbox.sandboxed ? null : (sandbox.workspacePlugins ?? null)}
                      onManageTemplates={onManageTemplates}
                      onMessageSent={jumpToLatest}
                    />
                    {!side && <Statusline conversation={conversation} profiles={profiles} sandboxAllowed={sandbox.sandboxed ? sandbox.sandboxPlugins : null} workspacePlugins={sandbox.sandboxed ? null : (sandbox.workspacePlugins ?? null)} />}
                  </TimelineNow.Provider>
                </ReadsRepliesAloud.Provider>
              </MessageWriters.Provider>
            </ConversationBusy.Provider>
          </CanvasShowsEdits.Provider>
        </StepsAtWork.Provider>
      </SubagentStates.Provider>
    </ToolCallsAwaitingPermission.Provider>
  );
}
