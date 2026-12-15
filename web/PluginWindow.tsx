import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  pluginItemReplyFailedMessage,
  pluginItemReplyMessage,
  pluginThemeMessage,
  pluginWindowPage,
  pluginWindowStateMessage,
  type CanvasFrameMessage,
} from "../shared/canvas-document.ts";
import { DESKTOP_NONCE_EVENT } from "../shared/desktop-menu.ts";
import { HostBanner, useConnectionStatus } from "./App.tsx";
import { CanvasFrame, CanvasShown } from "./Canvas.tsx";
import { connection, type ConnectionStatus } from "./connection.ts";
import { desktopNonce, inDesktopApp, sendToDesktopApp } from "./desktop-bridge.ts";
import { JoinMachine } from "./Devices.tsx";
import { HintLayer, showFramedHint } from "./Hint.tsx";
import { t } from "./i18n/index.ts";
import { followTitleInDesktopApp, showPluginWindowTitle } from "./item-window.ts";
import { LayoutToggles } from "./LayoutToggles.tsx";
import { looksOfPlugins } from "./plugin-settings.ts";
import { PluginIcon } from "./PluginIcon.tsx";
import { onPage, themeVariables } from "./PluginItemView.tsx";
import { onWorkspaceToOpen, openWorkspaceFromPlugin } from "./tab-handoffs.ts";
import { useFontScale } from "./font-scale.ts";
import { initialStateFor, reducer } from "./state.ts";
import { useShownTheme } from "./theme.ts";
import { keptTools, useToolsPrefs } from "./tools-sidebar.ts";
import { ensureWorkspaceAtPath, latestConversationIn, requestMainTabToOpenWorkspace } from "./workspace-tabs.ts";

interface WindowState {
  state: unknown;
  problem: string | null;
}

/** The window's state from the plugin's host code: now, once connected and after each reconnect, and on every change. */
export function useWindowState(status: ConnectionStatus, plugin: string) {
  const [windowState, setWindowState] = useState<WindowState>();
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type === "plugin-window.state" && message.plugin === plugin) setWindowState({ state: message.state, problem: message.problem });
      }),
    [plugin],
  );
  useEffect(() => {
    if (status === "open") connection.send({ type: "plugin-window.subscribe", plugin });
  }, [status, plugin]);
  return windowState;
}

async function actInWindow(plugin: string, action: unknown): Promise<unknown> {
  const { reply, problem } = await connection.sendAndAwait(
    (requestId) => ({ type: "plugin-window.action", requestId, plugin, action }),
    (message, requestId) => (message.type === "plugin-window.acted" && message.requestId === requestId ? message : undefined),
  );
  if (problem !== null) throw new Error(problem);
  return reply;
}

/** The plugin's canvas view, drawing its window: the window's state reaches it, and its actions reach the plugin. */
export function PluginWindowView({ plugin, state, viewUrl, assetsOrigin }: { plugin: string; state: unknown; viewUrl: string; assetsOrigin: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(state);
  latest.current = state;
  const shownTheme = useShownTheme();
  const [fontScale] = useFontScale();
  const page = useMemo(() => pluginWindowPage(viewUrl, plugin), [viewUrl, plugin]);
  const post = (message: unknown) => frame.current?.contentWindow?.postMessage(message, "*");
  const postState = () => post(pluginWindowStateMessage(latest.current));
  const postTheme = () => {
    const where = frame.current?.parentElement;
    if (where) post(pluginThemeMessage(themeVariables(where)));
  };
  useEffect(postState, [state]);
  useEffect(postTheme, [shownTheme, fontScale]);
  useEffect(() => () => showFramedHint(null), []);

  const answer = async (requestId: string, reply: () => unknown) => {
    const answerTo = frame.current?.contentWindow;
    try {
      answerTo?.postMessage(pluginItemReplyMessage(requestId, (await reply()) ?? null), "*");
    } catch (error) {
      answerTo?.postMessage(pluginItemReplyFailedMessage(requestId, error instanceof Error ? error.message : String(error)), "*");
    }
  };
  const received = (message: CanvasFrameMessage) => {
    if (message.kind === "item-ready") {
      postTheme();
      postState();
    }
    if (message.kind === "item-send" && typeof message.requestId === "string") void answer(message.requestId, () => actInWindow(plugin, message.action));
    if (message.kind === "item-open-workspace" && typeof message.requestId === "string") {
      void answer(message.requestId, () => {
        if (typeof message.path !== "string") throw new Error("The folder path is empty.");
        return openWorkspaceFromPlugin(message.path);
      });
    }
    if (message.kind === "item-hint" && typeof message.text === "string" && frame.current) {
      const anchor = onPage(frame.current, message.anchor);
      showFramedHint(anchor && { text: message.text, anchor });
    }
    if (message.kind === "item-hint-gone") showFramedHint(null);
  };
  return (
    <CanvasFrame frameId={plugin} html={page} assetsOrigin={assetsOrigin} className="plugin" padded={false} allow="clipboard-write" frameRef={frame} onMessage={received} />
  );
}

/** A workspace-less plugin tool rendered inline in Mirador's main pane, with a header bar and optional pop-out button. */
function PluginToolPane({
  plugin,
  title,
  viewPath,
  assetsOrigin,
  status,
  onPopOut,
}: {
  plugin: string;
  title: string;
  viewPath: string | undefined;
  assetsOrigin: string;
  status: ConnectionStatus;
  onPopOut?: () => void;
}) {
  const windowState = useWindowState(status, plugin);
  const icon = looksOfPlugins()[plugin]?.icon;
  return (
    <div className="plugin-tool-pane" data-tool-plugin={plugin}>
      <header className="tool-pane-bar" data-pane-bar>
        <LayoutToggles />
        <span className="tool-pane-heading">
          <PluginIcon name={plugin} title={title} icon={icon} />
          <h2>{title}</h2>
        </span>
        {onPopOut && (
          <button
            type="button"
            className="icon tool-pane-popout"
            aria-label={t.shell.sidebar.popOutTool(title)}
            data-hint={t.shell.sidebar.popOutTool(title)}
            onClick={onPopOut}
          >
            ↗
          </button>
        )}
      </header>
      <div className="tool-pane-body">
        {viewPath === undefined && <div className="empty-state plugin-window-missing">{t.canvas.pluginWindow.missing(plugin)}</div>}
        {viewPath !== undefined && windowState === undefined && <div className="empty-state">{t.canvas.itemWindow.loading}</div>}
        {viewPath !== undefined && windowState?.problem && <div className="empty-state plugin-window-problem">{windowState.problem}</div>}
        {viewPath !== undefined && windowState && !windowState.problem && (
          <PluginWindowView plugin={plugin} state={windowState.state} viewUrl={`${assetsOrigin}${viewPath}`} assetsOrigin={assetsOrigin} />
        )}
      </div>
    </div>
  );
}

function useKeptTools(shownTool: string | null, inTools: (plugin: string) => boolean) {
  const [kept, setKept] = useState<readonly string[]>([]);
  const next = keptTools(kept, shownTool, inTools);
  if (next !== kept) setKept(next);
  return next;
}

/**
 * The pane of each tool shown while it stays in Tools, the others hidden but still live, so that coming back to a tool
 * finds its page as it was instead of loading it again. Kept in the order first shown: moving a page's frame in the
 * document would load it again too.
 */
export function KeptToolPanes({
  shownTool,
  pluginWindows,
  canvasViews,
  assetsOrigin,
  status,
  onPopOut,
}: {
  shownTool: string | null;
  pluginWindows: Record<string, string>;
  canvasViews: Record<string, string>;
  assetsOrigin: string;
  status: ConnectionStatus;
  onPopOut?: (plugin: string) => void;
}) {
  const { hidden } = useToolsPrefs();
  const kept = useKeptTools(shownTool, (plugin) => plugin in pluginWindows && !hidden.has(plugin));
  return kept.map((plugin) => (
    <div key={plugin} style={{ display: plugin === shownTool ? "contents" : "none" }}>
      <CanvasShown.Provider value={plugin === shownTool}>
        <PluginToolPane
          plugin={plugin}
          title={pluginWindows[plugin]!}
          viewPath={canvasViews[plugin]}
          assetsOrigin={assetsOrigin}
          status={status}
          onPopOut={onPopOut && (() => onPopOut(plugin))}
        />
      </CanvasShown.Provider>
    </div>
  ));
}

/** A canvas plugin's own window, belonging to no conversation, titled after the plugin's name for window managers' rules. */
export function PluginWindow({ plugin }: { plugin: string }) {
  const [state, dispatch] = useReducer(reducer, null, initialStateFor);
  const status = useConnectionStatus();
  const windowState = useWindowState(status, plugin);
  const latestState = useRef(state);
  latestState.current = state;
  useEffect(() => {
    followTitleInDesktopApp();
    showPluginWindowTitle(plugin);
    const unsubscribe = connection.onMessage((message) => dispatch({ type: "server", message }));
    connection.connect();
    return unsubscribe;
  }, []);
  useEffect(
    () =>
      onWorkspaceToOpen(async ({ path }) => {
        const workspace = await ensureWorkspaceAtPath(path, latestState.current.profiles[0]?.id ?? null);
        if (workspace.forBroughtAgents) throw new Error("That folder is reserved for Mirador rooms.");
        if (inDesktopApp()) {
          const nonce =
            desktopNonce() ??
            (await new Promise<string | null>((resolve) => {
              const timer = window.setTimeout(() => {
                window.removeEventListener(DESKTOP_NONCE_EVENT, onNonce);
                resolve(desktopNonce());
              }, 1_000);
              const onNonce = (event: Event) => {
                window.clearTimeout(timer);
                window.removeEventListener(DESKTOP_NONCE_EVENT, onNonce);
                resolve((event as CustomEvent<string>).detail ?? null);
              };
              window.addEventListener(DESKTOP_NONCE_EVENT, onNonce);
            }));
          if (!nonce) throw new Error("Mirador's desktop window is not ready yet.");
          sendToDesktopApp({ type: "desktop-open-workspace", nonce, path: workspace.path });
          return;
        }
        const handled = await requestMainTabToOpenWorkspace(workspace.path);
        if (handled !== null) {
          if (!handled.ok) throw new Error(handled.error ?? "Could not open workspace.");
          try {
            if (window.opener && !window.opener.closed && window.opener.location.origin === location.origin) window.opener.focus();
          } catch {}
          return;
        }
        const existing = latestConversationIn(latestState.current.conversations, workspace.id);
        let conversationId = existing?.id ?? null;
        if (!conversationId && !workspace.sandbox.on && workspace.defaultLaunch.profileId !== null) {
          const knownIds = new Set(latestState.current.conversations.map(({ id }) => id));
          conversationId = await new Promise<string | null>((resolve) => {
            const timer = window.setTimeout(() => {
              off();
              resolve(null);
            }, 5_000);
            const off = connection.onMessage((msg) => {
              if (
                msg.type === "conversation.upserted" &&
                msg.conversation.workspaceId === workspace.id &&
                !msg.conversation.roomId &&
                !msg.conversation.startedBy &&
                !msg.conversation.sideChatOf &&
                !msg.conversation.broughtIntoRoom &&
                !knownIds.has(msg.conversation.id)
              ) {
                window.clearTimeout(timer);
                off();
                resolve(msg.conversation.id);
              }
            });
            if (!connection.send({ type: "conversation.create", workspaceId: workspace.id })) {
              window.clearTimeout(timer);
              off();
              resolve(null);
            }
          });
        }
        const url = `${location.origin}/${conversationId ? `#/c/${conversationId}` : ""}`;
        try {
          if (window.opener && !window.opener.closed && window.opener.location.origin === location.origin) {
            if (conversationId) window.opener.location.hash = `#/c/${conversationId}`;
            window.opener.focus();
            return;
          }
        } catch {
          // Cross-origin or blocked opener; fall through to window.open.
        }
        window.open(url, "mirador-main");
      }),
    [],
  );
  const words = t.canvas.pluginWindow;
  const known = state.hostRunId !== null;
  const viewPath = state.canvasViews[plugin];
  const hasWindow = plugin in state.pluginWindows && viewPath !== undefined;

  if (status === "unauthorized") return <JoinMachine />;
  return (
    <div className="item-window">
      <HostBanner status={status} state={state} />
      <div className="canvas-body">
        {(!known || (hasWindow && windowState === undefined)) && <div className="empty-state">{t.canvas.itemWindow.loading}</div>}
        {known && !hasWindow && <div className="empty-state plugin-window-missing">{words.missing(plugin)}</div>}
        {hasWindow && windowState?.problem && <div className="empty-state plugin-window-problem">{windowState.problem}</div>}
        {hasWindow && windowState && !windowState.problem && (
          <PluginWindowView plugin={plugin} state={windowState.state} viewUrl={`${state.canvasAssetsOrigin}${viewPath}`} assetsOrigin={state.canvasAssetsOrigin} />
        )}
      </div>
      <HintLayer />
    </div>
  );
}
