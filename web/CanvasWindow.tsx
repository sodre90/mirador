import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { sameActiveCanvasTarget, type ActiveCanvasTarget } from "../shared/canvas-window.ts";
import { workingCopyIdOf, worksForARoom } from "../shared/model.ts";
import { isShareRoom, readersOfSharedPages, type ShareCounts } from "../shared/shares.ts";
import { findInCanvasPage } from "./actions.ts";
import { HostBanner, inFixedOrder, useConnectionStatus, useKeptConversationsSubscribed, useRoomSubscribed, withSideChats } from "./App.tsx";
import { closeCanvasWindow, onCanvasSync, sendCanvasSync } from "./canvas-window-sync.ts";
import { connection } from "./connection.ts";
import { JoinMachine } from "./Devices.tsx";
import { FileToOpenPrompt } from "./FileToOpenPrompt.tsx";
import { applyFontScale, currentFontScale, setFontScale, stepFontScale } from "./font-scale.ts";
import { HintLayer } from "./Hint.tsx";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { followTitleInDesktopApp, showCanvasWindowTitle } from "./item-window.ts";
import { KeptCanvases } from "./KeptCanvases.tsx";
import { KnownConversations } from "./known-conversations.ts";
import { OpensIn } from "./opens-in.ts";
import { RoomCanvas } from "./Room.tsx";
import { shownTitle } from "./shown-title.ts";
import { SideChatCanvasSwitch } from "./SideChat.tsx";
import { useSideChatCanvas } from "./side-chat-canvas.ts";
import { initialStateFor, reducer, selectedOpen } from "./state.ts";
import { onConversationToOpen, onConversationToStart, onWordsForComposer } from "./tab-handoffs.ts";
import { applyTheme, storedTheme } from "./theme.ts";
import { useShortcuts } from "./useShortcuts.ts";
import { tabsOfRoom, useRoomTabsSubscribed, useWorkspaceTabsSubscribed } from "./workspace-tabs.ts";

const EMPTY_TARGET: ActiveCanvasTarget = { conversationId: null, sideChatId: null, roomId: null };

/**
 * The canvas in a window of its own, following whichever conversation, side chat, or room the main window shows.
 * Keeps recently visited canvases live so switching back in the main window never reloads them.
 */
export function CanvasWindow() {
  const [state, dispatch] = useReducer(reducer, null, () => initialStateFor(null, null, null, false));
  const status = useConnectionStatus();
  const [target, setTarget] = useState<ActiveCanvasTarget>(EMPTY_TARGET);
  const [roomItemToShow, setRoomItemToShow] = useState<{ roomId: string; itemId: string } | null>(null);
  const byeSent = useRef(false);

  const sendByeOnce = useCallback(() => {
    if (byeSent.current) return;
    byeSent.current = true;
    sendCanvasSync({ kind: "bye" });
  }, []);

  const dock = useCallback(() => {
    byeSent.current = true;
    sendCanvasSync({ kind: "dock" });
    closeCanvasWindow(false);
  }, []);

  useEffect(() => {
    followTitleInDesktopApp();
    showCanvasWindowTitle();
    const unsubscribe = connection.onMessage((message) => dispatch({ type: "server", message }));
    connection.connect();
    return unsubscribe;
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "mirador-theme") applyTheme(storedTheme());
      if (event.key === "mirador-font-scale") applyFontScale(currentFontScale());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const unsubscribe = onCanvasSync((message) => {
      switch (message.kind) {
        case "ping":
          sendCanvasSync({ kind: "hello" });
          break;
        case "active":
          setTarget((current) => (sameActiveCanvasTarget(current, message.target) ? current : message.target));
          if (message.target.conversationId) dispatch({ type: "select", conversationId: message.target.conversationId });
          else if (message.target.roomId) dispatch({ type: "select-room", roomId: message.target.roomId });
          else dispatch({ type: "clear-selection" });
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
      }
    });
    sendCanvasSync({ kind: "hello" });
    window.addEventListener("pagehide", sendByeOnce);
    window.addEventListener("beforeunload", sendByeOnce);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", sendByeOnce);
      window.removeEventListener("beforeunload", sendByeOnce);
    };
  }, [sendByeOnce]);

  useEffect(() => {
    const handedToMainWindow = [
      onConversationToStart(({ workspaceId, prompt }) => {
        sendCanvasSync({ kind: "start-conversation", workspaceId, prompt });
        return true;
      }),
      onConversationToOpen(({ conversationId }) => {
        sendCanvasSync({ kind: "open-conversation", conversationId });
        return true;
      }),
      onWordsForComposer(({ conversationId, text }) => {
        sendCanvasSync({ kind: "add-to-composer", conversationId, text });
        return true;
      }),
    ];
    return () => handedToMainWindow.forEach((stopTaking) => stopTaking());
  }, []);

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
  const sharePage = useCallback((conversationId: string, itemId: string) => sendCanvasSync({ kind: "share-page", conversationId, itemId }), []);

  if (status === "unauthorized") return <JoinMachine />;

  const showConversation = conversation !== null && open !== null;
  const showRoom = shownRoom !== null;

  return (
    <div className="canvas-window">
      <HostBanner status={status} state={state} />
      <OpensIn.Provider value={state.editor.opensIn}>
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
              onOpenRoomMessage={(messageId) => sendCanvasSync({ kind: "open-room-message", roomId: shownRoom.id, messageId })}
              onShowInRoom={(itemId) => sendCanvasSync({ kind: "show-in-room", roomId: shownRoom.id, itemId })}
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
