import { Utils } from "electrobun/main";
import { readFileSync } from "node:fs";
import { SETTINGS_ROUTE, type DesktopSpellCheck } from "../../../shared/desktop-menu.ts";
import type { Language } from "../../../shared/i18n/languages.ts";
import { incomingInviteRoute } from "../../../shared/machines.ts";
import type { NewerVersion } from "../../../shared/newer-version.ts";
import type { WaitingConversation } from "../../../shared/waiting.ts";
import { inLanguage } from "../../../web/notification-text.ts";
import { CanvasWindowRequests } from "../core/canvas-window-requests.ts";
import { HostNotifications, nativeNotification } from "../core/host-notifications.ts";
import { hostAnswers, spawnOwnedHost } from "../core/host-process.ts";
import { HostSupervisor, type HostStatus } from "../core/host-supervisor.ts";
import type { LoginItem } from "../core/open-at-login.ts";
import type { SelfUpdate, UpdateOffer } from "../core/self-update.ts";
import { platformServices } from "../core/platform-services.ts";
import { PidFileOnDisk, systemProcesses } from "../core/processes.ts";
import { hostEnvironmentOverrides, singleUseAuthUrl, type DataPaths, type Runtime } from "../core/runtime.ts";
import { desktopWords, notificationWords } from "../core/desktop-words.ts";
import type { SettingsStore } from "../core/settings.ts";
import { giveSpellCheckLanguagesScript, sameSpellCheck } from "../core/spell-check.ts";
import { restartDetail, type TrayAction, type TrayState } from "../core/tray-menu.ts";
import { hostRunsReplacedFiles, markUpdatePending, takePendingUpdate, updateRestartStopsTheHost } from "../core/update-checks.ts";
import { registerUrlScheme } from "../core/url-scheme.ts";
import {
  canvasSyncScript,
  canvasWindowStateScript,
  closeWhatHasFocusScript,
  conversationRoute,
  desktopUpdate,
  giveNonceScript,
  pageMayRun,
  pageRequest,
  showMenuScript,
  showRouteScript,
  showSettingsScript,
  showUpdateScript,
  windowMenu,
} from "../core/window-menu.ts";
import { giveAppAppearance } from "./app-appearance.ts";
import { showApplicationMenu } from "./app-menu.ts";
import { AppTray } from "./app-tray.ts";
import { selfUpdateFromReleases } from "./app-updates.ts";
import { CanvasWindow } from "./canvas-window.ts";
import { setDockIconVisible } from "./dock.ts";
import { ItemWindows } from "./item-windows.ts";
import type { LinuxSpellChecker } from "./linux-spell-check.ts";
import { MainWindow } from "./main-window.ts";

const STATUS_POLL_MILLISECONDS = 10_000;
const showsMenuInWindow = process.platform === "linux";

export interface DesktopEnvironment {
  appName: string;
  runtime: Runtime;
  paths: DataPaths;
  settings: SettingsStore;
  shell: string;
  home: string;
  configHome: string;
  dataHome: string;
  bunPath: string;
  appPath: string | null;
  isPackaged: boolean;
  /** What the app was built from, for the host to tell when its checkout has moved on; a release build has none. */
  builtFromCode: string | null;
}

export class DesktopApp {
  private readonly supervisor: HostSupervisor;
  private readonly openAtLogin: LoginItem;
  private readonly window: MainWindow;
  private readonly canvasWindow: CanvasWindow;
  private readonly canvasWindowRequests: CanvasWindowRequests;
  private readonly itemWindows: ItemWindows;
  private readonly tray: AppTray;
  private readonly notifications: HostNotifications;
  private quitting = false;
  private status: TrayState["status"] = "starting";
  private newerVersion: NewerVersion | null = null;
  private selfUpdate: SelfUpdate | null = null;
  /** Until then the page can't tell whether to download a release itself or link to it, so it does neither. */
  private knowsWhetherItUpdatesItself = false;
  private update: UpdateOffer | null = null;
  private runningTurns = 0;
  private waiting: WaitingConversation[] = [];
  private busy = false;
  /** An incoming mirador:// invite route waiting for the main window to open or finish loading. */
  private pendingRoute: string | null = null;
  /** Linux only: WebKitGTK is told its spelling languages through the dictionaries the system has. */
  private linuxSpellChecker: LinuxSpellChecker | null = null;
  /** Only the window's own page gets it, never a frame in it, so only that page makes the app act. */
  private readonly pageNonce = crypto.randomUUID();

  constructor(private readonly environment: DesktopEnvironment) {
    const { appName, runtime, paths, settings, shell, home, configHome, appPath } = environment;
    const overrides = hostEnvironmentOverrides(runtime, home);
    const { openAtLogin, background } = platformServices({
      platform: process.platform,
      appName,
      port: runtime.port,
      home,
      configHome,
      appPath,
      shell,
      overrides,
      hostLog: paths.hostLog,
      hostTaskFiles: { taskXml: paths.hostTaskXml, taskScript: paths.hostTaskScript, pidFile: paths.backgroundHostPid },
    });
    this.openAtLogin = openAtLogin;
    this.supervisor = new HostSupervisor({
      port: runtime.port,
      logPath: paths.hostLog,
      settings,
      hostAnswers: () => hostAnswers(runtime.origin),
      spawnHost: (current, restartRequested) => spawnOwnedHost(current, { shell, overrides, logPath: paths.hostLog }, restartRequested),
      processes: systemProcesses,
      pidFile: new PidFileOnDisk(paths.ownedHostPid),
      background,
      pause: Bun.sleep,
    });
    const framedOrigins = [runtime.canvasOrigin, ...runtime.relayOrigins];
    const urlOf = (route: string) => singleUseAuthUrl(runtime, this.browserToken(), route);
    const mainReturnUrl = () => {
      const token = this.browserTokenOnceWritten();
      return token ? singleUseAuthUrl(runtime, token, "") : `${runtime.origin}/`;
    };
    this.itemWindows = new ItemWindows(
      runtime.origin,
      framedOrigins,
      this.pageNonce,
      urlOf,
      () => setDockIconVisible(this.window.isOpen || this.canvasWindow.isOpen),
      () => this.environment.settings.current().spellCheck.enabled,
      (path) => {
        if (this.window.isOpen) void this.openWindow();
        this.canvasWindowRequests.fromCanvasWindow({ kind: "open-workspace", requestId: crypto.randomUUID(), path });
      },
    );
    this.canvasWindow = new CanvasWindow(
      runtime.origin,
      framedOrigins,
      this.pageNonce,
      urlOf,
      paths.canvasWindowFrame,
      () => this.environment.settings.current().spellCheck.enabled,
      (open) => this.handleCanvasWindowOpenChanged(open),
      (message) => this.canvasWindowRequests.fromCanvasWindow(message),
    );
    this.canvasWindowRequests = new CanvasWindowRequests({
      isOpen: () => this.window.isOpen,
      open: () => void this.openWindow(),
      deliver: (message) => this.window.runInPage(canvasSyncScript(message)),
    });
    this.window = new MainWindow(
      environment.appName,
      runtime.origin,
      framedOrigins,
      mainReturnUrl,
      (detail) => this.answerPage(detail),
      paths.windowFrame,
      () => this.itemWindows.anyOpen || this.canvasWindow.isOpen,
      () => this.environment.settings.current().spellCheck.enabled,
    );
    this.tray = new AppTray(environment.appName, (action, conversationId) => void this.handle(action, conversationId));
    this.notifications = new HostNotifications({
      origin: runtime.origin,
      token: () => this.browserTokenOnceWritten(),
      show: (notification) => Utils.showNotification(nativeNotification(inLanguage(notification, notificationWords(this.environment.settings.current().language)), process.platform)),
      showWaiting: (waiting) => {
        this.tray.showWaiting(waiting);
        this.waiting = waiting.conversations;
        this.renderTray();
      },
      showRunningTurnsCount: (count) => {
        this.runningTurns = count;
      },
      showNewerVersion: (newerVersion) => {
        this.newerVersion = newerVersion;
        this.renderTray();
        void this.selfUpdate?.lookFor(newerVersion);
      },
      builtFromCode: environment.builtFromCode,
    });
    this.renderTray();
  }

  async start(initialUrl: string | null = null) {
    await this.startLinuxSpellChecking();
    this.showApplicationMenu();
    await this.reconcileOpenAtLogin();
    this.reconcileUrlScheme();
    this.notifications.start();
    const initialRoute = initialUrl ? (incomingInviteRoute(initialUrl) ?? "") : "";
    await this.openWindow(initialRoute);
    setInterval(() => void this.refreshStatus(), STATUS_POLL_MILLISECONDS);
    await this.startSelfUpdate();
  }

  private reconcileUrlScheme() {
    try {
      registerUrlScheme({
        platform: process.platform,
        appName: this.environment.appName,
        dataHome: this.environment.dataHome,
        bunPath: this.environment.bunPath,
        launcherPath: this.environment.appPath,
        socketPath: this.environment.paths.desktopSocket,
        scriptPath: this.environment.paths.urlHandlerScript,
        vbsPath: this.environment.paths.urlHandlerVbs,
        overrides: hostEnvironmentOverrides(this.environment.runtime, this.environment.home),
      });
    } catch (error) {
      console.error("URL scheme registration failed:", error);
    }
  }

  private async startLinuxSpellChecking() {
    if (process.platform !== "linux") return;
    try {
      const { linuxSpellChecker } = await import("./linux-spell-check.ts");
      this.linuxSpellChecker = linuxSpellChecker();
    } catch (error) {
      console.error("Spell checking languages unavailable:", error);
    }
    this.linuxSpellChecker?.apply(this.environment.settings.current().spellCheck);
  }

  private takeSpellCheck(spellCheck: DesktopSpellCheck) {
    if (sameSpellCheck(spellCheck, this.environment.settings.current().spellCheck)) return;
    this.environment.settings.update({ spellCheck });
    this.linuxSpellChecker?.apply(spellCheck);
    if (process.platform === "darwin") {
      this.window.setSpellCheck(spellCheck.enabled);
      this.canvasWindow.setSpellCheck(spellCheck.enabled);
      this.itemWindows.setSpellCheck(spellCheck.enabled);
    }
  }

  private async startSelfUpdate() {
    if (this.environment.isPackaged) {
      this.selfUpdate = await selfUpdateFromReleases(this.environment.appPath, {
        offered: (update) => {
          this.update = update;
          this.renderTray();
          this.showUpdateInWindow();
        },
        failedToInstall: (message) => Utils.showNotification({ title: this.words().couldNotUpdate(this.environment.appName), body: message }),
      });
    }
    this.knowsWhetherItUpdatesItself = true;
    this.renderTray();
    this.showUpdateInWindow();
    this.selfUpdate?.start();
  }

  async openWindow(route = "") {
    if (this.window.isOpen) {
      if (route) this.window.runInPage(showRouteScript(route));
      return this.window.bringToFront();
    }
    await this.busyWith("starting", async () => {
      const statusBeforeStart = await this.supervisor.status();
      await this.supervisor.start();
      await this.reloadHostAfterUpdate(statusBeforeStart);
      const target = this.pendingRoute ?? route;
      this.pendingRoute = null;
      this.window.open(await singleUseAuthUrl(this.environment.runtime, this.browserToken(), target));
      if (this.environment.settings.current().canvasWindowOpen && !this.canvasWindow.isOpen) void this.canvasWindow.open();
    });
    if (!this.window.isOpen) setDockIconVisible(this.itemWindows.anyOpen || this.canvasWindow.isOpen);
  }

  async openUrl(url: string) {
    const route = incomingInviteRoute(url);
    if (!route) return;
    if (this.window.isOpen && !this.busy) {
      this.window.runInPage(showRouteScript(route));
      this.window.bringToFront();
      return;
    }
    this.pendingRoute = route;
    if (!this.busy) await this.openWindow(route);
  }

  private words() {
    return desktopWords(this.environment.settings.current().language);
  }

  private showApplicationMenu() {
    if (process.platform === "darwin") showApplicationMenu(this.environment.appName, this.words());
  }

  private takeLanguage(language: Language) {
    if (language === this.environment.settings.current().language) return;
    this.environment.settings.update({ language });
    this.showApplicationMenu();
    this.renderTray();
  }

  closeWhatHasFocus() {
    if (this.canvasWindow.closeFocused()) return;
    if (this.itemWindows.closeFocused()) return;
    this.window.runInPage(closeWhatHasFocusScript);
  }

  /** Closing windows during app quit must not clear the remembered popped-out canvas state. */
  markQuitting() {
    this.quitting = true;
  }

  stopOwnedHost() {
    this.supervisor.terminateOwned();
  }

  private handleCanvasWindowOpenChanged(open: boolean) {
    if (open) setDockIconVisible(true);
    else setDockIconVisible(this.window.isOpen || this.itemWindows.anyOpen);
    if (open || !this.quitting) this.environment.settings.update({ canvasWindowOpen: open });
    if (this.window.isOpen) this.window.runInPage(canvasWindowStateScript(open));
  }

  private browserToken() {
    return readFileSync(this.environment.paths.browserToken, "utf8").trim();
  }

  private browserTokenOnceWritten() {
    try {
      return this.browserToken();
    } catch {
      return null;
    }
  }

  private async handle(action: TrayAction, conversationId?: string) {
    if (action === "open") return this.openWindow();
    if (action === "open-conversation") return conversationId && this.openConversation(conversationId);
    if (action === "download-newer-version") return this.openNewerVersionDownload();
    if (action === "check-for-update") return this.selfUpdate?.look();
    if (action === "install-update") return this.installUpdate();
    if (action === "quit") return void Utils.quit();
    if (action === "restart-host") return this.busyWith("starting", () => this.supervisor.restart());
    if (action === "toggle-background") return this.busyWith("starting", () => this.toggleBackground());
    return this.toggleOpenAtLogin();
  }

  private openConversation(conversationId: string) {
    const route = conversationRoute(conversationId);
    if (!this.window.isOpen) return this.openWindow(route);
    this.window.runInPage(showRouteScript(route));
    this.window.bringToFront();
  }

  /** From an item's own window too, where Settings open in the main one. */
  showSettings() {
    if (!this.window.isOpen) return this.openWindow(SETTINGS_ROUTE);
    this.window.runInPage(showSettingsScript);
    this.window.bringToFront();
    this.window.giveKeysToPage();
  }

  private openNewerVersionDownload() {
    if (this.newerVersion?.kind === "release") this.window.openInBrowser(this.newerVersion.url);
  }

  /**
   * The app updates itself by swapping its own files and handing over to Electrobun's helper, so this start may be the
   * first after an update: a host started from the copy inside the app is still running the old files and only a reload
   * makes it run the new ones. One that only started now, as Windows had it stopped for the update, runs them already.
   */
  private async reloadHostAfterUpdate(statusBeforeStart: HostStatus) {
    const pendingUpdate = takePendingUpdate(this.environment.paths.pendingUpdate);
    if (!hostRunsReplacedFiles(pendingUpdate, this.environment.settings.runsTheMiradorItCarries(), statusBeforeStart)) return;
    await this.supervisor.restart();
  }

  private async installUpdate() {
    if (this.update?.stage !== "ready") return;
    const { response } = await Utils.showMessageBox({
      type: "question",
      title: this.environment.appName,
      message: this.words().restartToUpdateQuestion(this.environment.appName, this.update.version),
      detail: restartDetail(this.environment.appName, await this.turnsTheRestartStops(), this.words()),
      buttons: [this.words().restart, this.words().later],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    markUpdatePending(this.environment.paths.pendingUpdate);
    try {
      await this.supervisor.stopBackgroundBeforeUpdate(this.environment.settings.runsTheMiradorItCarries());
      const outcome = await this.selfUpdate?.install();
      if (outcome && outcome.kind !== "installed") {
        takePendingUpdate(this.environment.paths.pendingUpdate);
        await this.supervisor.start().catch(() => {});
        if (outcome.kind === "unchecked") await this.report(this.words().couldNotCheckUpdate(this.environment.appName, outcome.why));
      }
    } catch (error) {
      takePendingUpdate(this.environment.paths.pendingUpdate);
      await this.supervisor.start().catch(() => {});
      await this.report(error);
    }
  }

  private async turnsTheRestartStops() {
    const status = await this.supervisor.status().catch(() => "stopped" as const);
    return updateRestartStopsTheHost(this.environment.settings.runsTheMiradorItCarries(), status) ? this.runningTurns : 0;
  }

  private toggleBackground() {
    return this.environment.settings.current().hostRunsInBackground ? this.supervisor.disableBackground() : this.supervisor.enableBackground();
  }

  private async toggleOpenAtLogin() {
    const enable = !this.environment.settings.current().openAtLogin;
    try {
      if (enable) this.openAtLogin.enable();
      else await this.openAtLogin.disable();
      this.environment.settings.update({ openAtLogin: enable });
    } catch (error) {
      await this.report(error);
    }
    this.renderTray();
  }

  private async reconcileOpenAtLogin() {
    if (!this.environment.isPackaged || !this.openAtLogin.available) return;
    try {
      if (this.environment.settings.current().openAtLogin) this.openAtLogin.enable();
      else await this.openAtLogin.disable();
    } catch (error) {
      await this.report(error);
    }
  }

  private async busyWith(pendingStatus: TrayState["status"], work: () => Promise<unknown>) {
    this.busy = true;
    this.status = pendingStatus;
    this.renderTray();
    try {
      await work();
    } catch (error) {
      await this.report(error);
    } finally {
      this.busy = false;
      await this.refreshStatus();
    }
  }

  private async refreshStatus() {
    if (this.busy) return;
    const status: HostStatus = await this.supervisor.status().catch(() => "stopped");
    if (this.busy || status === this.status) return;
    this.status = status;
    this.renderTray();
  }

  private renderTray() {
    this.tray.render(this.trayState());
    this.showMenuInWindow();
  }

  private trayState(): TrayState {
    const { hostRunsInBackground, openAtLogin, language } = this.environment.settings.current();
    return {
      status: this.status,
      hostRunsInBackground,
      openAtLogin,
      newerVersion: this.newerVersion,
      updatesItself: this.selfUpdate !== null,
      update: this.update,
      waiting: this.waiting,
      language,
    };
  }

  private showMenuInWindow() {
    if (!showsMenuInWindow || !this.window.isOpen) return;
    this.window.runInPage(showMenuScript({ nonce: this.pageNonce, items: windowMenu(this.trayState()) }));
  }

  private showUpdateInWindow() {
    if (!this.window.isOpen || !this.knowsWhetherItUpdatesItself) return;
    this.window.runInPage(showUpdateScript(desktopUpdate(this.selfUpdate !== null, this.update)));
  }

  private answerPage(detail: unknown) {
    const request = pageRequest(detail, this.pageNonce);
    if (request?.type === "nonce") {
      this.window.runInPage(giveNonceScript(this.pageNonce));
      if (this.linuxSpellChecker?.languages.length) this.window.runInPage(giveSpellCheckLanguagesScript(this.linuxSpellChecker.languages));
      this.showUpdateInWindow();
      this.window.runInPage(canvasWindowStateScript(this.canvasWindow.isOpen));
      if (this.pendingRoute) {
        const route = this.pendingRoute;
        this.pendingRoute = null;
        this.window.runInPage(showRouteScript(route));
      }
      this.canvasWindowRequests.mainPageReady();
    }
    if (request?.type === "open-link") this.window.openInBrowser(request.url);
    if (request?.type === "close-window") void this.window.closeAfterAsking(this.words());
    if (request?.type === "appearance") giveAppAppearance(request.appearance);
    if (request?.type === "language") this.takeLanguage(request.language);
    if (request?.type === "spell-check") this.takeSpellCheck(request.spellCheck);
    if (request?.type === "action" && pageMayRun(request.action, showsMenuInWindow)) void this.handle(request.action);
    if (request?.type === "menu") this.showMenuInWindow();
    if (request?.type === "open-item-window") this.itemWindows.openItem(request.route, request.title);
    if (request?.type === "open-plugin-window") this.itemWindows.openPlugin(request.plugin);
    if (request?.type === "open-canvas-window") void this.canvasWindow.open(request.at);
    if (request?.type === "close-canvas-window") this.canvasWindow.close();
    if (request?.type === "canvas-sync") this.canvasWindow.runInPage(canvasSyncScript(request.message));
  }

  private async report(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await Utils.showMessageBox({ type: "error", title: this.environment.appName, message, buttons: [this.words().ok] });
  }
}
