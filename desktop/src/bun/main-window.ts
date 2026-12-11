import Electrobun, { BrowserWindow, PATHS, Screen, Utils } from "electrobun/main";
import { join } from "node:path";
import { navigationRules } from "../core/navigation.ts";
import { frameToOpenWith, readWindowFrame, WindowFrameKeeper } from "../core/window-frame.ts";
import { giveWindowIcon } from "../core/window-icon.ts";
import { onOriginScript } from "../core/window-menu.ts";
import { setDockIconVisible } from "./dock.ts";
import type { DesktopWords } from "../core/desktop-words.ts";
import { giveKeysToPage } from "./web-view-keys.ts";
import { guardWindowOrigin, type WindowOriginGuard } from "./window-origin-guard.ts";

interface HostMessageEvent {
  data?: { detail?: unknown };
}

const DEFAULT_WINDOW_SIZE = { width: 1280, height: 800 };

/** Windows takes the icon of a window's title bar and taskbar button from the window, and Electrobun gives it none. */
function showAppIcon(window: BrowserWindow) {
  if (process.platform === "win32" && window.ptr !== null) giveWindowIcon(BigInt(window.ptr), join(PATHS.RESOURCES_FOLDER, "app.ico"));
}

export class MainWindow {
  private window: BrowserWindow | null = null;
  private originGuard: WindowOriginGuard | null = null;
  private readonly frameKeeper: WindowFrameKeeper;

  constructor(
    private readonly title: string,
    private readonly appOrigin: string,
    /** The canvas and the other machines, which the page shows in frames. */
    private readonly framedOrigins: string[],
    private readonly returnUrl: () => Promise<string> | string,
    private readonly onPageMessage: (detail: unknown) => void,
    private readonly frameFile: string,
    /** Windows of the app's other than this one, which keep the Dock icon while they are open. */
    private readonly otherWindowsOpen: () => boolean,
    /** macOS checks spelling in a window from the start when this says so; elsewhere the option does nothing. */
    private readonly spellCheckEnabled: () => boolean,
  ) {
    this.frameKeeper = new WindowFrameKeeper(frameFile);
    Electrobun.events.on("before-quit", () => this.frameKeeper.flush());
  }

  get isOpen() {
    return this.window !== null;
  }

  bringToFront() {
    this.window?.show();
    this.window?.activate();
  }

  giveKeysToPage() {
    giveKeysToPage(this.window?.ptr ?? null);
  }

  open(url: string) {
    setDockIconVisible(true);
    if (this.window) return this.bringToFront();
    // sandbox keeps Electrobun's bridge secret out of every frame, including the agents' canvas iframes.
    const window = new BrowserWindow({ title: this.title, url, frame: this.openingFrame(), sandbox: true, spellCheck: this.spellCheckEnabled() });
    showAppIcon(window);
    // The navigationRules constructor option is ignored by Electrobun 2.0.2; only this call takes effect.
    window.webview.setNavigationRules(navigationRules([this.appOrigin, ...this.framedOrigins]));
    const rememberFrame = () => this.frameKeeper.remember(window.getFrame());
    window.on("move", rememberFrame);
    window.on("resize", rememberFrame);
    // Blocked navigations and new windows are not opened in the browser: any frame can cause or forge those events, the
    // agents' canvas pages included. The app's own page asks for its links with the nonce instead (web/outside-links.ts).
    // The page's first message says it is there to take the keys, which a new window keeps for itself.
    const originGuard = guardWindowOrigin(window, this.appOrigin, this.returnUrl);
    const pageMessages = `host-message-${window.webview.id}`;
    let pageHasKeys = false;
    const onHostMessage = (event: unknown) => {
      if (this.window !== window || !originGuard.onAppOrigin) return;
      if (!pageHasKeys) giveKeysToPage(window.ptr);
      pageHasKeys = true;
      this.onPageMessage((event as HostMessageEvent).data?.detail);
    };
    Electrobun.events.on(pageMessages, onHostMessage);
    window.on("close", () => {
      originGuard.dispose();
      Electrobun.events.off(pageMessages, onHostMessage);
      this.frameKeeper.flush();
      this.originGuard = null;
      this.window = null;
      setDockIconVisible(this.otherWindowsOpen());
    });
    this.originGuard = originGuard;
    this.window = window;
  }

  private openingFrame() {
    const workAreas = Screen.getAllDisplays().map((display) => display.workArea);
    return frameToOpenWith(readWindowFrame(this.frameFile), workAreas, DEFAULT_WINDOW_SIZE);
  }

  async closeAfterAsking(words: DesktopWords) {
    if (!this.window) return;
    const { response } = await Utils.showMessageBox({
      type: "question",
      title: this.title,
      message: words.closeWindowQuestion(this.title),
      detail: words.closeWindowDetail,
      buttons: [words.closeWindow, words.cancel],
      defaultId: 0,
      cancelId: 1,
    });
    const closeChosen = response === 0;
    if (closeChosen) this.window?.close();
  }

  setSpellCheck(enabled: boolean) {
    this.window?.setSpellCheck(enabled);
  }

  runInPage(script: string) {
    if (!this.window || !this.originGuard?.onAppOrigin) return;
    this.window.webview.executeJavascript(onOriginScript(this.appOrigin, script));
  }

  openInBrowser(url: string) {
    if (!url.startsWith(`${this.appOrigin}/`)) Utils.openExternal(url);
  }
}
