import { OpensIn } from "./opens-in.ts";
import { useEffect, useReducer } from "react";
import type { ItemWindowRoute } from "../shared/item-window.ts";
import type { PluginCanvasItem } from "../shared/model.ts";
import { HostBanner, useConnectionStatus } from "./App.tsx";
import { isTabItem } from "./Checklist.tsx";
import { connection, type ConnectionStatus } from "./connection.ts";
import { JoinMachine } from "./Devices.tsx";
import { HintLayer } from "./Hint.tsx";
import { t } from "./i18n/index.ts";
import { followTitleInDesktopApp, showItemWindowTitle } from "./item-window.ts";
import { PluginItemView } from "./PluginItemView.tsx";
import { useEffectiveOpensIn, useRemoteOpenInEditor } from "./remote-open-in-editor.ts";
import { ShownFileView } from "./ShownFileView.tsx";
import { initialStateFor, reducer, selectedOpen, type AppState } from "./state.ts";
import { isTextSizeCommand, runTextSizeCommand } from "./text-size.ts";
import { useShortcuts } from "./useShortcuts.ts";

/** Subscribes to the item's conversation once connected, and again after each reconnect. */
function useConversationSubscribed(status: ConnectionStatus, conversationId: string) {
  useEffect(() => {
    if (status === "open") connection.send({ type: "conversation.subscribe", conversationId });
  }, [status, conversationId]);
}

function shownItem(state: AppState, itemId: string): PluginCanvasItem | null | undefined {
  const open = selectedOpen(state);
  if (!open) return null;
  if (!open.loaded) return undefined;
  const item = open.canvas.find(({ id }) => id === itemId);
  return item?.kind === "plugin" && !item.dismissed ? item : null;
}

function ItemView({ item, state, opensIn }: { item: PluginCanvasItem; state: AppState; opensIn: string | null }) {
  const view = <PluginItemView item={item} viewPath={state.canvasViews[item.plugin]} assetsOrigin={state.canvasAssetsOrigin} fitsContent={isTabItem(item)} />;
  return <OpensIn.Provider value={opensIn}>{isTabItem(item) ? <div className="checklist">{view}</div> : view}</OpensIn.Provider>;
}

/**
 * One canvas item in a window of its own, live as on the canvas: the user's actions reach its plugin, and its changes
 * reach the view. Its title names the item for window managers' rules. Undefined is still loading, null is gone.
 */
export function ItemWindow({ route }: { route: ItemWindowRoute }) {
  const [state, dispatch] = useReducer(reducer, route.conversationId, initialStateFor);
  const status = useConnectionStatus();
  useConversationSubscribed(status, route.conversationId);
  // A shown page cancels the browser's zoom keys, so the window sizes text itself; its other keys stay the browser's.
  useShortcuts(runTextSizeCommand, isTextSizeCommand);
  useEffect(() => {
    followTitleInDesktopApp();
    const unsubscribe = connection.onMessage((message) => dispatch({ type: "server", message }));
    connection.connect();
    return unsubscribe;
  }, []);
  useRemoteOpenInEditor(dispatch);
  const item = shownItem(state, route.itemId);
  const shownFile = state.shownFiles[route.conversationId];
  useEffect(() => {
    if (item) showItemWindowTitle(item.title);
  }, [item?.title]);

  const effectiveOpensIn = useEffectiveOpensIn(state.editor.opensIn);

  if (status === "unauthorized") return <JoinMachine />;
  return (
    <div className="item-window">
      <HostBanner status={status} state={state} />
      <div className="canvas-body">
        {item === undefined && <div className="empty-state">{t.canvas.itemWindow.loading}</div>}
        {item === null && <div className="empty-state item-gone">{t.canvas.itemWindow.gone}</div>}
        {item && (
          <div className="item-under-file" hidden={shownFile !== undefined}>
            <ItemView item={item} state={state} opensIn={effectiveOpensIn} />
          </div>
        )}
        {shownFile && <ShownFileView file={shownFile} assetsOrigin={state.canvasAssetsOrigin} onClose={() => dispatch({ type: "close-shown-file", canvasId: route.conversationId })} />}
      </div>
      <HintLayer />
    </div>
  );
}
