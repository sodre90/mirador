import Electrobun, { PATHS, Utils } from "electrobun/main";
import { homedir } from "node:os";
import { join } from "node:path";
import { accountShell } from "../../../shared/login-shell.ts";
import { installedAppPath } from "../core/app-bundle.ts";
import { copyWarningsAndErrorsTo } from "../core/desktop-log.ts";
import { loginShell } from "../core/host-command.ts";
import { dataPaths, resolveRuntime } from "../core/runtime.ts";
import { desktopWords } from "../core/desktop-words.ts";
import { loadSettings, SettingsStore } from "../core/settings.ts";
import { claimSingleInstance, sendUrlToRunningInstance } from "../core/single-instance.ts";
import { recordStartupFailure } from "../core/startup-failure.ts";
import { runMenuCommands } from "./app-menu.ts";
import { DesktopApp } from "./desktop-app.ts";

const APP_NAME = "Mirador";

const home = homedir();
const runtime = resolveRuntime(process.env, home);
const paths = dataPaths(runtime.dataDir, runtime.port);
copyWarningsAndErrorsTo(paths.desktopLog);

const miradorInsideApp = { hostDirectory: join(PATHS.RESOURCES_FOLDER, "app", "mirador"), bun: process.execPath };

let app: DesktopApp | undefined;
let pendingUrl: string | null = process.env.MIRADOR_OPEN_URL ?? null;
delete process.env.MIRADOR_OPEN_URL;

function handleIncomingUrl(url: string) {
  if (app) void app.openUrl(url);
  else pendingUrl = url;
}

Electrobun.events.on("open-url", (event) => handleIncomingUrl(event.data.url));

async function isLaunchedAgain() {
  if (process.platform === "darwin") return false;
  if (pendingUrl && (await sendUrlToRunningInstance(paths.desktopSocket, pendingUrl))) return true;
  return (await claimSingleInstance(paths.desktopSocket, () => void app?.openWindow(), handleIncomingUrl)) === null;
}

async function launch() {
  app = new DesktopApp({
    appName: APP_NAME,
    runtime,
    paths,
    settings: new SettingsStore(paths.settings, { hostDirectory: BUILD_HOST_DIRECTORY, bun: BUILD_BUN }, miradorInsideApp),
    shell: loginShell(process.env, accountShell()),
    home,
    configHome: process.env.XDG_CONFIG_HOME || join(home, ".config"),
    dataHome: process.env.XDG_DATA_HOME || join(home, ".local", "share"),
    bunPath: process.execPath,
    appPath: installedAppPath(process.execPath),
    isPackaged: Electrobun.app.isPackaged,
    builtFromCode: BUILD_DESKTOP_APP_CODE,
  });

  if (process.platform === "darwin") runMenuCommands({ closeWhatHasFocus: () => app?.closeWhatHasFocus(), showSettings: () => app?.showSettings() });
  Electrobun.events.on("reopen", () => void app?.openWindow());
  Electrobun.events.on("before-quit", () => {
    app?.markQuitting();
    app?.stopOwnedHost();
  });
  const initialUrl = pendingUrl;
  pendingUrl = null;
  await app.start(initialUrl);
}

/** The language the page last told the app, read again in case the failure came before the app had its settings. */
function wordsBeforeTheApp() {
  try {
    return desktopWords(loadSettings(paths.settings, { hostDirectory: BUILD_HOST_DIRECTORY, bun: BUILD_BUN }).language);
  } catch {
    return desktopWords();
  }
}

async function tellStartupFailed(error: unknown) {
  const words = wordsBeforeTheApp();
  const notice = recordStartupFailure(APP_NAME, error, paths.desktopLog, new Date(), words);
  await Utils.showMessageBox({ type: "error", ...notice, buttons: [words.ok] });
  Utils.quit();
}

try {
  if (await isLaunchedAgain()) Utils.quit();
  else await launch();
} catch (error) {
  await tellStartupFailed(error);
}
