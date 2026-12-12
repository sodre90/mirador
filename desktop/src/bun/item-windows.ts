import Electrobun, { BrowserWindow, PATHS, Utils } from "electrobun/main";
import { join } from "node:path";
import {
  itemWindowName,
  itemWindowRoute,
  itemWindowTitle,
  pluginWindowName,
  pluginWindowRoute,
  pluginWindowTitle,
  type ItemWindowRoute,
} from "../../../shared/item-window.ts";
import { navigationRules } from "../core/navigation.ts";
import { giveWindowIcon } from "../core/window-icon.ts";
import { giveNonceScript, onOriginScript, pageRequest } from "../core/window-menu.ts";
import { guardWindowOrigin } from "./window-origin-guard.ts";

interface HostMessageEvent {
  data?: { detail?: unknown };
}

/** A window of the app's beside its main one, found again by its name. */
interface OwnWindow {
  name: string;
  route: string;
  /** From the start, as window managers apply some rules only when a window first shows. */
  title: string;
}

const OWN_WINDOW_FRAME = { x: 120, y: 120, width: 720, height: 820 };

/**
 * The windows the user opened beside the main one: a canvas item's, one per item, and a plugin's own, one per plugin.
 * Their pages may ask the app only for the nonce, to name their window, to open a link in the browser, or (for a
 * plugin's own window) to open a folder as a workspace in the main window: nothing else that acts on the app.
 */
export class ItemWindows {
  private readonly windows = new Map<string, BrowserWindow>();
  private focusedName: string | null = null;

  constructor(
    private readonly appOrigin: string,
    private readonly framedOrigins: string[],
    private readonly pageNonce: string,
    private readonly urlOf: (route: string) => Promise<string> | string,
    private readonly onAllClosed: () => void,
    private readonly spellCheckEnabled: () => boolean,
    private readonly onOpenWorkspace: (path: string) => void = () => {},
  ) {}

  get anyOpen() {
    return this.windows.size > 0;
  }

  openItem(route: ItemWindowRoute, itemTitle: string) {
    void this.open({ name: itemWindowName(route.itemId), route: itemWindowRoute(route), title: itemWindowTitle(itemTitle) });
  }

  openPlugin(plugin: string) {
    void this.open({ name: pluginWindowName(plugin), route: pluginWindowRoute(plugin), title: pluginWindowTitle(plugin) });
  }

  private async open({ name, route, title }: OwnWindow) {
    const opened = this.windows.get(name);
    if (opened) {
      opened.show();
      opened.activate();
      return;
    }
    const url = await this.urlOf(route);
    if (this.windows.has(name)) return;
    // sandbox keeps Electrobun's bridge secret out of every frame, including the plugin's canvas frame.
    const window = new BrowserWindow({ title, url, frame: OWN_WINDOW_FRAME, sandbox: true, spellCheck: this.spellCheckEnabled() });
    if (process.platform === "win32" && window.ptr !== null) giveWindowIcon(BigInt(window.ptr), join(PATHS.RESOURCES_FOLDER, "app.ico"));
    // The navigationRules constructor option is ignored by Electrobun 2.0.2; only this call takes effect.
    window.webview.setNavigationRules(navigationRules([this.appOrigin, ...this.framedOrigins]));
    window.on("focus", () => (this.focusedName = name));
    window.on("blur", () => {
      if (this.focusedName === name) this.focusedName = null;
    });
    const originGuard = guardWindowOrigin(window, this.appOrigin, () => this.urlOf(route));
    const pageMessages = `host-message-${window.webview.id}`;
    const answer = (event: unknown) => {
      if (originGuard.onAppOrigin) this.answerPage(window, (event as HostMessageEvent).data?.detail);
    };
    Electrobun.events.on(pageMessages, answer);
    window.on("close", () => {
      originGuard.dispose();
      Electrobun.events.off(pageMessages, answer);
      this.windows.delete(name);
      if (this.focusedName === name) this.focusedName = null;
      if (!this.anyOpen) this.onAllClosed();
    });
    this.windows.set(name, window);
  }

  setSpellCheck(enabled: boolean) {
    for (const window of this.windows.values()) window.setSpellCheck(enabled);
  }

  /** ⌘W closes the window of these that has focus; false when none has it, for the main window to take the key. */
  closeFocused() {
    const focused = this.focusedName === null ? undefined : this.windows.get(this.focusedName);
    focused?.close();
    return focused !== undefined;
  }

  private answerPage(window: BrowserWindow, detail: unknown) {
    const request = pageRequest(detail, this.pageNonce);
    if (request?.type === "nonce") window.webview.executeJavascript(onOriginScript(this.appOrigin, giveNonceScript(this.pageNonce)));
    if (request?.type === "window-title") window.setTitle(request.title);
    if (request?.type === "open-workspace") this.onOpenWorkspace(request.path);
    if (request?.type === "open-link" && !request.url.startsWith(`${this.appOrigin}/`)) Utils.openExternal(request.url);
  }
}
