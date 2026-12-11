import Electrobun, { BrowserWindow, PATHS, Screen, Utils } from "electrobun/main";
import { join } from "node:path";
import { CANVAS_WINDOW_ROUTE, canvasWindowTitle, type CanvasWindowDropPoint, type CanvasWindowSyncMessage } from "../../../shared/canvas-window.ts";
import { navigationRules } from "../core/navigation.ts";
import { frameAtDrop, frameToOpenWith, readWindowFrame, WindowFrameKeeper } from "../core/window-frame.ts";
import { giveWindowIcon } from "../core/window-icon.ts";
import { giveNonceScript, onOriginScript, pageRequest } from "../core/window-menu.ts";
import { guardWindowOrigin, type WindowOriginGuard } from "./window-origin-guard.ts";

interface HostMessageEvent {
  data?: { detail?: unknown };
}

const DEFAULT_CANVAS_WINDOW_SIZE = { width: 960, height: 820 };

/**
 * The separate canvas window, opened beside the main window on any monitor and remembered across restarts.
 * Its page may ask the app for the nonce, to title its window, to open links in the browser, to close itself,
 * and to relay canvas sync messages with the main window.
 */
export class CanvasWindow {
  private window: BrowserWindow | null = null;
  private originGuard: WindowOriginGuard | null = null;
  private opening = false;
  private focused = false;
  private readonly frameKeeper: WindowFrameKeeper;

  constructor(
    private readonly appOrigin: string,
    private readonly framedOrigins: string[],
    private readonly pageNonce: string,
    private readonly urlOf: (route: string) => Promise<string> | string,
    private readonly frameFile: string,
    private readonly spellCheckEnabled: () => boolean,
    private readonly onOpenChanged: (open: boolean) => void,
    private readonly onCanvasSync: (message: CanvasWindowSyncMessage) => void,
  ) {
    this.frameKeeper = new WindowFrameKeeper(frameFile);
    Electrobun.events.on("before-quit", () => this.frameKeeper.flush());
  }

  get isOpen() {
    return this.window !== null;
  }

  async open(at?: CanvasWindowDropPoint) {
    if (this.window) {
      this.window.show();
      this.window.activate();
      return;
    }
    if (this.opening) return;
    this.opening = true;
    try {
      const url = await this.urlOf(CANVAS_WINDOW_ROUTE);
      if (this.window) return;
      const frame = this.openingFrame(at);
      const window = new BrowserWindow({
        title: canvasWindowTitle(),
        url,
        frame,
        sandbox: true,
        spellCheck: this.spellCheckEnabled(),
      });
      if (process.platform === "win32" && window.ptr !== null) giveWindowIcon(BigInt(window.ptr), join(PATHS.RESOURCES_FOLDER, "app.ico"));
      // The navigationRules constructor option is ignored by Electrobun 2.0.2; only this call takes effect.
      window.webview.setNavigationRules(navigationRules([this.appOrigin, ...this.framedOrigins]));
      const rememberFrame = () => this.frameKeeper.remember(window.getFrame());
      window.on("move", rememberFrame);
      window.on("resize", rememberFrame);
      window.on("focus", () => (this.focused = true));
      window.on("blur", () => (this.focused = false));
      const originGuard = guardWindowOrigin(window, this.appOrigin, () => this.urlOf(CANVAS_WINDOW_ROUTE));
      const pageMessages = `host-message-${window.webview.id}`;
      const answer = (event: unknown) => {
        if (originGuard.onAppOrigin) this.answerPage(window, (event as HostMessageEvent).data?.detail);
      };
      Electrobun.events.on(pageMessages, answer);
      window.on("close", () => {
        originGuard.dispose();
        Electrobun.events.off(pageMessages, answer);
        this.frameKeeper.flush();
        this.originGuard = null;
        this.window = null;
        this.focused = false;
        this.onOpenChanged(false);
      });
      this.originGuard = originGuard;
      this.window = window;
      if (at) this.frameKeeper.remember(window.getFrame());
      this.onOpenChanged(true);
    } finally {
      this.opening = false;
    }
  }

  close() {
    this.window?.close();
  }

  /** ⌘W closes the canvas window when it has focus; false otherwise. */
  closeFocused() {
    if (!this.focused || !this.window) return false;
    this.window.close();
    return true;
  }

  setSpellCheck(enabled: boolean) {
    this.window?.setSpellCheck(enabled);
  }

  runInPage(script: string) {
    if (!this.window || !this.originGuard?.onAppOrigin) return;
    this.window.webview.executeJavascript(onOriginScript(this.appOrigin, script));
  }

  private openingFrame(at?: CanvasWindowDropPoint) {
    const workAreas = Screen.getAllDisplays().map((display) => display.workArea);
    const saved = readWindowFrame(this.frameFile);
    return at ? frameAtDrop({ x: at.screenX, y: at.screenY }, saved, workAreas, DEFAULT_CANVAS_WINDOW_SIZE) : frameToOpenWith(saved, workAreas, DEFAULT_CANVAS_WINDOW_SIZE);
  }

  private answerPage(window: BrowserWindow, detail: unknown) {
    const request = pageRequest(detail, this.pageNonce);
    if (request?.type === "nonce") window.webview.executeJavascript(onOriginScript(this.appOrigin, giveNonceScript(this.pageNonce)));
    if (request?.type === "window-title") window.setTitle(request.title);
    if (request?.type === "close-canvas-window") window.close();
    if (request?.type === "canvas-sync") this.onCanvasSync(request.message);
    if (request?.type === "open-link" && !request.url.startsWith(`${this.appOrigin}/`)) Utils.openExternal(request.url);
  }
}
