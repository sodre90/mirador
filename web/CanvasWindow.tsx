import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS, sameActiveCanvasTarget, type ActiveCanvasTarget, type CanvasWindowSyncMessage } from "../shared/canvas-window.ts";
import { workingCopyIdOf, worksForARoom } from "../shared/model.ts";
import { randomId } from "../shared/random-id.ts";
import { isShareRoom, readersOfSharedPages, type ShareCounts } from "../shared/shares.ts";
import { findInCanvasPage } from "./actions.ts";
import { HostBanner, inFixedOrder, useConnectionStatus, useKeptConversationsSubscribed, useRoomSubscribed, withSideChats } from "./App.tsx";
import { closeCanvasWindow, hasBrowserCanvasOwner, isBrowserCanvasOpenerClosed, onCanvasSync, openMainWindowForCanvas, sendCanvasSync } from "./canvas-window-sync.ts";
import { connection } from "./connection.ts";
import { inDesktopApp } from "./desktop-bridge.ts";
import { JoinMachine } from "./Devices.tsx";
import { FileToOpenPrompt } from "./FileToOpenPrompt.tsx";
import { applyFontScale, currentFontScale, setFontScale, stepFontScale } from "./font-scale.ts";
import { HintLayer } from "./Hint.tsx";
import { noticesThrough } from "./notices.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { followTitleInDesktopApp, showCanvasWindowTitle } from "./item-window.ts";
import { KeptCanvases } from "./KeptCanvases.tsx";
import { KnownConversations } from "./known-conversations.ts";
import { OpensIn } from "./opens-in.ts";
import { useEffectiveOpensIn, useRemoteOpenInEditor } from "./remote-open-in-editor.ts";
import { RoomCanvas } from "./Room.tsx";
import { shownTitle } from "./shown-title.ts";
import { SideChatCanvasSwitch } from "./SideChat.tsx";
import { useSideChatCanvas } from "./side-chat-canvas.ts";
import { initialStateFor, reducer, selectedOpen } from "./state.ts";
import { onConversationToOpen, onConversationToStart, onWordsForComposer, onWorkspaceToOpen } from "./tab-handoffs.ts";
import { applyTheme, storedTheme } from "./theme.ts";
import { useShortcuts } from "./useShortcuts.ts";
import { tabsOfRoom, useRoomTabsSubscribed, useWorkspaceTabsSubscribed } from "./workspace-tabs.ts";

const EMPTY_TARGET: ActiveCanvasTarget = { conversationId: null, sideChatId: null, roomId: null };
const COMPOSER_HANDOFF_TIMEOUT_MS = 5_000;

function routeForTarget(target: ActiveCanvasTarget): string {
  if (target.conversationId) return `#/c/${target.conversationId}`;
  if (target.roomId) return `#/r/${target.roomId}`;
  return "#/";
}

function routeForCanvasRequest(message: CanvasWindowSyncMessage, fallback: ActiveCanvasTarget): string {
  switch (message.kind) {
    case "open-conversation":
    case "share-page":
      return `#/c/${message.conversationId}`;
    case "open-room-message":
    case "show-in-room":
      return `#/r/${message.roomId}`;
    case "start-conversation":
    case "open-workspace":
      return "#/";
    default:
      return routeForTarget(fallback);
  }
}

/**
 * The canvas in a window of its own, following whichever conversation, side chat, or room the main window shows.
 * Keeps recently visited canvases live so switching back in the main window never reloads them.
 */
export function CanvasWindow() {
  const [state, dispatch] = useReducer(reducer, null, () => initialStateFor(null, null, null, false));
  noticesThrough(dispatch);
  const status = useConnectionStatus();
  const [target, setTarget] = useState<ActiveCanvasTarget>(EMPTY_TARGET);
  const latestTarget = useRef(target);
  latestTarget.current = target;
  const [roomItemToShow, setRoomItemToShow] = useState<{ roomId: string; itemId: string } | null>(null);
  const byeSent = useRef(false);
  const ownerAlive = useRef(hasBrowserCanvasOwner());
  const pendingForOwner = useRef<CanvasWindowSyncMessage[]>([]);
  const pendingComposerAdds = useRef(new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: number }>());
  const pendingWorkspaceOpens = useRef(new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: number }>());

  const isOrphaned = useCallback(() => !inDesktopApp() && (!ownerAlive.current || isBrowserCanvasOpenerClosed()), []);

  const rejectPendingComposerAdds = useCallback((message: string) => {
    for (const [id, pending] of pendingComposerAdds.current) {
      window.clearTimeout(pending.timer);
      pendingComposerAdds.current.delete(id);
      pending.reject(new Error(message));
    }
  }, []);

  const rejectPendingWorkspaceOpens = useCallback((message: string) => {
    for (const [id, pending] of pendingWorkspaceOpens.current) {
      window.clearTimeout(pending.timer);
      pendingWorkspaceOpens.current.delete(id);
      pending.reject(new Error(message));
    }
  }, []);

  const requestOfMainWindow = useCallback(
    (message: CanvasWindowSyncMessage) => {
      if (!isOrphaned()) {
        sendCanvasSync(message);
        return;
      }
      pendingForOwner.current.push(message);
      openMainWindowForCanvas(routeForCanvasRequest(message, latestTarget.current));
    },
    [isOrphaned],
  );

  const sendByeOnce = useCallback(() => {
    if (byeSent.current) return;
    byeSent.current = true;
    sendCanvasSync({ kind: "bye" });
  }, []);

  const dock = useCallback(() => {
    if (isOrphaned()) {
      location.hash = routeForTarget(latestTarget.current);
      location.reload();
      return;
    }
    byeSent.current = true;
    sendCanvasSync({ kind: "dock" });
    closeCanvasWindow(false);
  }, [isOrphaned]);

  useEffect(() => {
    followTitleInDesktopApp();
    showCanvasWindowTitle();
    const unsubscribe = connection.onMessage((message) => dispatch({ type: "server", message }));
    connection.connect();
    return unsubscribe;
  }, []);
  useRemoteOpenInEditor(dispatch);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "mirador-theme") applyTheme(storedTheme());
      if (event.key === "mirador-font-scale") applyFontScale(currentFontScale());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    let ownerGoneTimer: number | undefined;
    const ownerReconnected = () => {
      window.clearTimeout(ownerGoneTimer);
      ownerGoneTimer = undefined;
      ownerAlive.current = true;
      if (pendingForOwner.current.length === 0) return;
      const queued = pendingForOwner.current;
      pendingForOwner.current = [];
      queued.forEach((queuedMessage) => sendCanvasSync(queuedMessage));
    };
    const unsubscribe = onCanvasSync((message) => {
      switch (message.kind) {
        case "ping":
          sendCanvasSync({ kind: "hello" });
          ownerReconnected();
          break;
        case "active":
          ownerReconnected();
          setTarget((current) => (sameActiveCanvasTarget(current, message.target) ? current : message.target));
          if (message.target.conversationId) dispatch({ type: "select", conversationId: message.target.conversationId });
          else if (message.target.roomId) dispatch({ type: "select-room", roomId: message.target.roomId });
          else dispatch({ type: "clear-selection" });
          break;
        case "owner-bye":
          if (inDesktopApp()) break;
          window.clearTimeout(ownerGoneTimer);
          ownerGoneTimer = window.setTimeout(() => {
            ownerAlive.current = false;
            rejectPendingComposerAdds("The conversation's composer isn't open.");
            rejectPendingWorkspaceOpens("Mirador's main window isn't open.");
          }, CANVAS_WINDOW_RELOAD_GRACE_MILLISECONDS);
          break;
        case "dock":
          byeSent.current = true;
          closeCanvasWindow(false);
          break;
        case "open-room-item":
          setRoomItemToShow({ roomId: message.roomId, itemId: message.itemId });
          break;
        case "show-file":
          dispatch({ type: "show-file", canvasId: message.canvasId, file: message.file });
          break;
        case "add-to-composer-result": {
          const pending = pendingComposerAdds.current.get(message.requestId);
          if (!pending) break;
          window.clearTimeout(pending.timer);
          pendingComposerAdds.current.delete(message.requestId);
          if (message.ok) pending.resolve();
          else pending.reject(new Error(message.error ?? "The conversation's composer isn't open."));
          break;
        }
        case "open-workspace-result": {
          const pending = pendingWorkspaceOpens.current.get(message.requestId);
          if (!pending) break;
          window.clearTimeout(pending.timer);
          pendingWorkspaceOpens.current.delete(message.requestId);
          if (message.ok) pending.resolve();
          else pending.reject(new Error(message.error ?? "Could not open workspace."));
          break;
        }
      }
    });
    sendCanvasSync({ kind: "hello" });
    window.addEventListener("pagehide", sendByeOnce);
    window.addEventListener("beforeunload", sendByeOnce);
    return () => {
      unsubscribe();
      window.clearTimeout(ownerGoneTimer);
      rejectPendingComposerAdds("The canvas window closed.");
      rejectPendingWorkspaceOpens("The canvas window closed.");
      window.removeEventListener("pagehide", sendByeOnce);
      window.removeEventListener("beforeunload", sendByeOnce);
    };
  }, [sendByeOnce, rejectPendingComposerAdds, rejectPendingWorkspaceOpens]);

  useEffect(() => {
    const handedToMainWindow = [
      onConversationToStart(({ workspaceId, prompt }) => {
        requestOfMainWindow({ kind: "start-conversation", workspaceId, prompt });
        return true;
      }),
      onConversationToOpen(({ conversationId }) => {
        requestOfMainWindow({ kind: "open-conversation", conversationId });
        return true;
      }),
      onWorkspaceToOpen(({ path }) => {
        const requestId = randomId();
        return new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            pendingWorkspaceOpens.current.delete(requestId);
            reject(new Error("Could not open workspace."));
          }, 10_000);
          pendingWorkspaceOpens.current.set(requestId, { resolve, reject, timer });
          requestOfMainWindow({ kind: "open-workspace", requestId, path });
        });
      }),
      onWordsForComposer(({ conversationId, text }) => {
        if (isOrphaned()) return Promise.reject(new Error("The conversation's composer isn't open."));
        const requestId = randomId();
        return new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            pendingComposerAdds.current.delete(requestId);
            reject(new Error("The conversation's composer isn't open."));
          }, COMPOSER_HANDOFF_TIMEOUT_MS);
          pendingComposerAdds.current.set(requestId, { resolve, reject, timer });
          sendCanvasSync({ kind: "add-to-composer", requestId, conversationId, text });
        });
      }),
    ];
    return () => handedToMainWindow.forEach((stopTaking) => stopTaking());
  }, [requestOfMainWindow, isOrphaned]);

  useEffect(() => {
    if (target.conversationId && state.selectedConversationId !== target.conversationId && state.conversations.some(({ id }) => id === target.conversationId)) {
      dispatch({ type: "select", conversationId: target.conversationId });
    } else if (!target.conversationId && target.roomId && state.selectedRoomId !== target.roomId && state.rooms.some(({ id }) => id === target.roomId)) {
      dispatch({ type: "select-room", roomId: target.roomId });
    }
  }, [target.conversationId, target.roomId, state.selectedConversationId, state.selectedRoomId, state.conversations, state.rooms]);

  useEffect(() => {
    dispatch({ type: "keep-side-chats", conversationIds: target.sideChatId ? [target.sideChatId] : [] });
  }, [target.sideChatId, state.hostRunId]);

  useKeptConversationsSubscribed(status, [...state.kept, ...state.sideChats]);
  useRoomSubscribed(status, state.rooms.some(({ id }) => id === state.selectedRoomId) ? state.selectedRoomId : null);

  const conversation = state.conversations.find(({ id }) => id === state.selectedConversationId) ?? null;
  const shownRoom = conversation ? null : (state.rooms.find((room) => room.id === state.selectedRoomId && !isShareRoom(room)) ?? null);
  const workspaceId = conversation?.workspaceId;
  useWorkspaceTabsSubscribed(status, workspaceId, Object.keys(state.workspaceTabs).length);
  const enabledRoomTabs = shownRoom ? shownRoom.plugins.filter((plugin) => plugin in state.roomTabs).length : 0;
  useRoomTabsSubscribed(status, shownRoom?.id, enabledRoomTabs);

  const open = selectedOpen(state);
  const openSideChat = state.sideChats.find(({ conversationId }) => conversationId === target.sideChatId) ?? null;
  const sideChatCanvas = useSideChatCanvas(open, openSideChat, state.openApps, openSideChat !== null && state.shownFiles[openSideChat.conversationId] !== undefined);
  const canvasInFrontId = sideChatCanvas?.inFront ? target.sideChatId : state.selectedConversationId;

  useEffect(() => {
    if (!state.fileJustShown) return;
    const { canvasId } = state.fileJustShown;
    if (canvasId === openSideChat?.conversationId) sideChatCanvas?.pick(true);
    else if (canvasId === state.selectedConversationId) sideChatCanvas?.pick(false);
  }, [state.fileJustShown]);

  const subject = conversation ? shownTitle(conversation) : shownRoom ? `# ${shownRoom.name}` : null;
  useEffect(() => {
    showCanvasWindowTitle(subject);
  }, [subject]);

  useShortcuts((command) => {
    switch (command.type) {
      case "reload-page":
        return location.reload();
      case "find":
        return findInCanvasPage();
      case "bigger-font":
        return setFontScale(stepFontScale(1));
      case "smaller-font":
        return setFontScale(stepFontScale(-1));
      case "reset-font":
        return setFontScale("100");
    }
  });

  const apps = useMemo(
    () => ({ openApps: state.openApps, installedApps: state.installedApps, appDocuments: state.appDocuments, workspaceTabs: state.workspaceTabs, pluginTabs: state.pluginTabs }),
    [state.openApps, state.installedApps, state.appDocuments, state.workspaceTabs, state.pluginTabs],
  );
  const sharedPagesNow = JSON.stringify([...readersOfSharedPages(state.rooms, state.roomJoiners)]);
  const sharedPages = useMemo(() => new Map<string, ShareCounts>(JSON.parse(sharedPagesNow)), [sharedPagesNow]);
  const closeShownFile = useCallback((canvasId: string) => dispatch({ type: "close-shown-file", canvasId }), []);
  const sharePage = useCallback((conversationId: string, itemId: string) => requestOfMainWindow({ kind: "share-page", conversationId, itemId }), [requestOfMainWindow]);

  const effectiveOpensIn = useEffectiveOpensIn(state.editor.opensIn);

  if (status === "unauthorized") return <JoinMachine />;

  const showConversation = conversation !== null && open !== null;
  const showRoom = shownRoom !== null;

  return (
    <div className="canvas-window">
      <HostBanner status={status} state={state} />
      <OpensIn.Provider value={effectiveOpensIn}>
        <KnownConversations.Provider value={state.conversations}>
          {showConversation && sideChatCanvas && <SideChatCanvasSwitch main={open} side={openSideChat!} sideChatInFront={sideChatCanvas.inFront} onPick={sideChatCanvas.pick} />}
          <KeptCanvases
            kept={inFixedOrder(withSideChats(state))}
            shownId={showConversation ? canvasInFrontId : null}
            workspaceOf={(conversationId) => state.conversations.find(({ id }) => id === conversationId)?.workspaceId}
            workingCopyOf={(conversationId) => {
              const each = state.conversations.find(({ id }) => id === conversationId);
              return each && workingCopyIdOf(each);
            }}
            apps={apps}
            assetsOrigin={state.canvasAssetsOrigin}
            homeDir={state.homeDir}
            canvasViews={state.canvasViews}
            shownFiles={state.shownFiles}
            sharedPages={sharedPages}
            sharesPagesOf={(conversationId) => {
              const each = state.conversations.find(({ id }) => id === conversationId);
              return each !== undefined && !worksForARoom(each);
            }}
            dispatch={dispatch}
            onCloseFile={closeShownFile}
            onSharePage={sharePage}
            onDock={dock}
          />
          {showRoom && (
            <RoomCanvas
              key={shownRoom.id}
              room={shownRoom}
              profiles={state.profiles}
              people={state.people}
              items={state.roomTimeline?.canvas ?? []}
              shown
              assetsOrigin={state.canvasAssetsOrigin}
              homeDir={state.homeDir}
              canvasViews={state.canvasViews}
              openApps={state.openApps}
              installedApps={state.installedApps}
              appDocuments={state.appDocuments}
              roomTabs={tabsOfRoom(state.roomTabs, shownRoom.plugins, state.roomPluginTabs[shownRoom.id])}
              itemToShow={roomItemToShow?.roomId === shownRoom.id ? roomItemToShow : null}
              shownFile={state.shownFiles[shownRoom.id]}
              onCloseFile={closeShownFile}
              readOnly={false}
              onOpenRoomMessage={(messageId) => requestOfMainWindow({ kind: "open-room-message", roomId: shownRoom.id, messageId })}
              onShowInRoom={(itemId) => requestOfMainWindow({ kind: "show-in-room", roomId: shownRoom.id, itemId })}
              onDock={dock}
            />
          )}
          {!showConversation && !showRoom && (
            <aside className="canvas-panel">
              <div className="canvas-header">
                <span className="canvas-title empty-title">{t.canvas.bar.canvas}</span>
                <span className="spacer" />
                <button type="button" className="link canvas-dock" data-hint={hints.canvasDock} onClick={dock}>
                  {t.canvas.bar.dock}
                </button>
              </div>
              <div className="canvas-body">
                <div className="empty-state">{t.canvas.canvasWindow.empty}</div>
              </div>
            </aside>
          )}
        </KnownConversations.Provider>
      </OpensIn.Provider>
      <FileToOpenPrompt fileToOpen={state.fileToOpen} dispatch={dispatch} />
      <div className="notices">
        {state.notices.map((notice) => (
          <div key={notice.id} className="notice" onClick={() => dispatch({ type: "dismiss-notice", id: notice.id })}>
            {notice.text}
          </div>
        ))}
      </div>
      <HintLayer />
    </div>
  );
}
