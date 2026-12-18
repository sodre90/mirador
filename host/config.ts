import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { updatableHarnesses, type UpdatableHarness } from "../shared/agent-updates.ts";
import type { PublicAddress } from "../shared/model.ts";
import { RELEASES_REPOSITORY } from "../shared/newer-version.ts";
import { relayPorts } from "../shared/relay-ports.ts";
import { englishProblem, HostProblemError } from "../shared/host-problems.ts";
import { DEFAULT_PUSH_RELAY, pushRelayAddressProblem } from "../shared/push.ts";
import { KEEP_WARM_EVERY_MS, KEEP_WARM_FOR_MS } from "./prompt-cache-keep-alive.ts";
import { HELD_FOR_OWNER_MS } from "./sandbox/network-questions.ts";
import { userConfigFilePath } from "./settings-file/user-config-file-path.ts";

const PLUGIN_CATALOG_URL = "https://raw.githubusercontent.com/getmirador/mirador-plugins/main/index.json";
/** Where each agent's own updater learns of its newest release: Claude Code's stable channel, opencode's GitHub releases. */
const AGENT_RELEASE_FEEDS: Record<UpdatableHarness, string> = {
  claude: "https://registry.npmjs.org/@anthropic-ai/claude-code/stable",
  codex: "https://registry.npmjs.org/@openai/codex/latest",
  opencode: "https://api.github.com/repos/anomalyco/opencode/releases/latest",
  pi: "https://pi.dev/api/latest-version",
  antigravity: "https://antigravity.google/api/releases.json",
};
const DEFAULT_PLUGINS_FILE = join(dirname(import.meta.dir), "plugins", "defaults.json");

/** Other devices reach the host over HTTPS on these ports of every network it is on. */
export interface NetworkListening {
  port: number;
  canvasPort: number;
  /** The owner's certificate and key, e.g. from a company CA or mkcert; null when Mirador makes its own. */
  ownCertificate: { certificatePath: string; keyPath: string } | null;
}

/** How other devices reach the host. The environment wins over config.json, so Settings can't change what it sets. */
export interface Reachability {
  publicAddress: PublicAddress | null;
  publicAddressSetByEnvironment: boolean;
  network: NetworkListening | null;
  networkSetByEnvironment: boolean;
}

/** Antigravity ends every MCP tool call after 3 minutes, so its canvas questions stop waiting a little before. */
export const ANTIGRAVITY_ASK_WAIT_MS = 170_000;

/** DeepSeek Harness's MCP client ends every tool call after 60 seconds, so its canvas questions stop waiting a little before. */
export const DEEPSEEK_ASK_WAIT_MS = 55_000;

/** A room's agent process idle this long since its last turn ended stops; the next tag starts another, which reopens the session. */
export const ROOM_AGENT_IDLE_MS = 10 * 60_000;

export const agentLogsDirectory = (dataDir: string) => join(dataDir, "logs");

export interface HostConfig {
  port: number;
  canvasAssetsPort: number;
  relayPorts: number[];
  dataDir: string;
  databasePath: string;
  browserToken: string;
  mcpToken: string;
  /** Lets scripts an agent started post messages back to its conversation; kept across restarts so waiting scripts still get through. */
  scriptToken: string;
  appOrigin: string;
  /** Where other devices reach this host, through a proxy such as tailscale serve or on the network itself; null when only this machine does. */
  publicOrigin: string | null;
  /** Where canvas pages load D3, Mermaid and three from: the public one when there is one, so the agents' pages load for every viewer. */
  canvasAssetsOrigin: string;
  reachability: Reachability;
  notifierDir: string | null;
  /** Test runs pin a cheap model for Claude Code on the user's own setup; a profile with an environment of its own chooses its model itself. */
  testModelOverride: { model?: string; effort?: string };
  /** A settings file the user keeps, read as Mirador starts; null when there is to be none. */
  userConfigFile: string | null;
  /** Test hosts' own Claude Code sessions skip the user's settings and CLAUDE.md, which can steer or refuse test prompts. */
  testSkipsUserSettings: boolean;
  /** How long a canvas question waits in an Antigravity tool call; e2e shortens it with MIRADOR_ANTIGRAVITY_ASK_WAIT_MS. */
  antigravityAskWaitMs: number;
  /** How long a canvas question waits in a DeepSeek Harness tool call; e2e shortens it with MIRADOR_DEEPSEEK_ASK_WAIT_MS. */
  deepseekAskWaitMs: number;
  /** How long a room's agent process stays up idle; tests shorten it with MIRADOR_ROOM_AGENT_IDLE_MS. */
  roomAgentIdleMs: number;
  /** How long a sandbox's connection the owner could let through waits for their answer; e2e shortens it with MIRADOR_NETWORK_HOLD_MS. */
  networkHoldMs: number;
  /** How often a profile that keeps the prompt cache warm sends a keep-alive, and for how long; tests shorten them with MIRADOR_KEEP_WARM_EVERY_MS and MIRADOR_KEEP_WARM_FOR_MS. */
  keepWarmEveryMs: number;
  keepWarmForMs: number;
  /** Hot reload makes open pages swap modules mid-conversation, so it is opt-in for working on the UI itself. */
  developmentMode: boolean;
  /** Runs the statusline command from the user's Claude Code settings; test hosts turn it off with MIRADOR_STATUSLINE=off. */
  runsUserStatusLine: boolean;
  /** The program rooms' sandboxes run in, `container` on a Mac and `podman` or `docker` on Linux, else the one installed and chosen; MIRADOR_SANDBOX=off, as test hosts have it unless a spec gives one, runs none. */
  sandboxContainer: string | undefined;
  /** The file that says whether SELinux enforces its rules, the kernel's own unless MIRADOR_SELINUX_ENFORCE names another, as specs do. */
  selinuxEnforceFile: string | undefined;
  /** The device krun's light VMs need, /dev/kvm unless MIRADOR_KVM names another, as specs do. */
  kvmDevice: string | undefined;
  /** Test hosts turn it off with MIRADOR_NEWER_VERSION_CHECK=off, so they neither fetch the checkout they run from nor ask GitHub. */
  checksForNewerVersion: boolean;
  /** Test hosts turn it off with MIRADOR_PLUGIN_UPDATE_CHECK=off, so they fetch no plugin's repo unless a spec asks. */
  checksForPluginUpdates: boolean;
  /** Watches source in a checkout unless MIRADOR_SOURCE_WATCH=off; a release copy (no .git) watches only when MIRADOR_SOURCE_WATCH=on. */
  watchesSource: boolean;
  /** Where a release finds the latest published release; e2e points it at a fake. */
  latestReleaseUrl: string;
  /** Where the catalog of official plugins is; MIRADOR_PLUGIN_CATALOG=off, as test hosts have it unless a spec gives one, fetches none. */
  pluginCatalogUrl: string | null;
  /**
   * Where Mirador learns of each agent's newest release. MIRADOR_AGENT_RELEASES=off, as test hosts have it, asks
   * nowhere; MIRADOR_<AGENT>_RELEASE_URL, e.g. MIRADOR_PI_RELEASE_URL, gives one agent's feed, or turns it off.
   */
  agentReleaseFeeds: Partial<Record<UpdatableHarness, string>>;
  /** The relay this Mac pushes through with phones' grants while Settings name no relay of its own; MIRADOR_PUSH_RELAY=off, as test hosts have it unless a spec gives one, pushes with none. */
  pushGrantRelay: string | null;
  /** The plugins Mirador installs once at its start; MIRADOR_DEFAULT_PLUGINS=off, as test hosts have it unless a spec gives a file, installs none. */
  defaultPluginsFile: string | null;
  /** Where setting up voice on this Mac downloads its models: Hugging Face, or e2e's fake of it. */
  voiceModelsUrl: string;
  /** e2e's stand-in for the speech engine's Python, on machines without MLX. */
  voiceEnginePython: string | null;
  /** e2e's stand-in for this Mac's memory, which tells the voice models that fit it. */
  voiceEngineMemoryBytes: number | null;
  /** Where room GIF searches query KLIPY and GIPHY; e2e points them at a local fake. */
  klipyApiUrl: string;
  giphyApiUrl: string;
  /** Optional API keys read from KLIPY_API_KEY / GIPHY_API_KEY when Settings has none saved. */
  klipyApiKey: string | null;
  giphyApiKey: string | null;
  /** True only in tests pointing GIF fetches at a local fake server. */
  allowLoopbackGifUrls: boolean;
}

function loadOrCreateToken(dataDir: string, fileName: string) {
  const tokenFile = join(dataDir, fileName);
  if (existsSync(tokenFile)) {
    try {
      chmodSync(tokenFile, 0o600);
    } catch {
      // Best-effort on non-POSIX filesystems.
    }
    return readFileSync(tokenFile, "utf8").trim();
  }
  const token = crypto.randomUUID().replaceAll("-", "");
  writeFileSync(tokenFile, token, { mode: 0o600 });
  return token;
}

function notifierDirIfInstalled() {
  const dir = join(homedir(), ".config", "claude-notifier");
  return existsSync(dir) ? dir : null;
}

type AddressNames = { origin: string; canvasOrigin: string };

/** The names Settings shows the two addresses by; their problems are for the page to say in its own language. */
export const SETTINGS_ADDRESS_NAMES: AddressNames = { origin: "Address", canvasOrigin: "Canvas address" };

function notWebAddress(name: string) {
  if (name === SETTINGS_ADDRESS_NAMES.origin) return new HostProblemError({ code: "address-must-be-web-address" });
  if (name === SETTINGS_ADDRESS_NAMES.canvasOrigin) return new HostProblemError({ code: "canvas-address-must-be-web-address" });
  return new Error(`${name} must be a web address, like https://box.example.ts.net.`);
}

function webOrigin(address: unknown, name: string) {
  const url = typeof address === "string" ? URL.parse(address) : null;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) throw notWebAddress(name);
  return url.origin;
}

/** Both addresses or neither, each cut down to its origin. */
export function publicAddressOf(origin: unknown, canvasOrigin: unknown, names: AddressNames): PublicAddress | null {
  if (!origin && !canvasOrigin) return null;
  if (!origin || !canvasOrigin) {
    throw names === SETTINGS_ADDRESS_NAMES ? new HostProblemError({ code: "set-both-addresses-or-neither" }) : new Error(`Set both ${names.origin} and ${names.canvasOrigin}, or neither.`);
  }
  return { origin: webOrigin(origin, names.origin), canvasOrigin: webOrigin(canvasOrigin, names.canvasOrigin) };
}

/** Checked like the address Settings take, so a value the host could never push to stops it at the start. */
function pushRelayInEnvironment(value: string | undefined) {
  const address = value?.trim() || DEFAULT_PUSH_RELAY;
  if (address === "off") return null;
  const problem = pushRelayAddressProblem(address);
  if (problem) throw new Error(`MIRADOR_PUSH_RELAY: ${englishProblem(problem)}`);
  return new URL(address).origin;
}

function agentReleaseFeedsIn(env: NodeJS.ProcessEnv): Partial<Record<UpdatableHarness, string>> {
  const feedOf = (harness: UpdatableHarness) =>
    env[`MIRADOR_${harness.toUpperCase()}_RELEASE_URL`] ?? (env.MIRADOR_AGENT_RELEASES === "off" ? "off" : AGENT_RELEASE_FEEDS[harness]);
  return Object.fromEntries(updatableHarnesses.map((harness) => [harness, feedOf(harness)]).filter(([, feed]) => feed !== "off"));
}

const publicAddressInEnvironment = (env: NodeJS.ProcessEnv) =>
  publicAddressOf(env.MIRADOR_PUBLIC_ORIGIN, env.MIRADOR_PUBLIC_CANVAS_ORIGIN, { origin: "MIRADOR_PUBLIC_ORIGIN", canvasOrigin: "MIRADOR_PUBLIC_CANVAS_ORIGIN" });

export const configFilePath = (dataDir: string) => join(dataDir, "config.json");

function readConfigFile(dataDir: string): Record<string, unknown> {
  const path = configFilePath(dataDir);
  if (!existsSync(path)) return {};
  try {
    const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof settings === "object" && settings !== null && !Array.isArray(settings)) return settings as Record<string, unknown>;
  } catch {}
  throw new HostProblemError({ code: "config-file-must-be-object", path });
}

/** The public address saved in config.json, by hand or from Settings. */
export function savedPublicAddress(dataDir: string) {
  const { publicOrigin, publicCanvasOrigin } = readConfigFile(dataDir);
  try {
    return publicAddressOf(publicOrigin, publicCanvasOrigin, { origin: "publicOrigin", canvasOrigin: "publicCanvasOrigin" });
  } catch (error) {
    throw new Error(`${configFilePath(dataDir)}: ${(error as Error).message}`);
  }
}

/** Keeps whatever else config.json holds; the host uses the change from its next start. */
function changeConfigFile(dataDir: string, change: Record<string, unknown>) {
  const settings = Object.fromEntries(Object.entries({ ...readConfigFile(dataDir), ...change }).filter(([, value]) => value !== undefined));
  writeFileSync(configFilePath(dataDir), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

export function savePublicAddress(dataDir: string, address: PublicAddress | null) {
  changeConfigFile(dataDir, { publicOrigin: address?.origin, publicCanvasOrigin: address?.canvasOrigin });
}

export const savedNetwork = (dataDir: string) => switchIn(readConfigFile(dataDir).network, `network in ${configFilePath(dataDir)}`) ?? false;

export function saveNetwork(dataDir: string, on: boolean) {
  changeConfigFile(dataDir, { network: on || undefined });
}

const environmentSwitches: Record<string, boolean> = { "1": true, on: true, true: true, "0": false, off: false, false: false };

function switchIn(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === "") return undefined;
  const on = typeof value === "boolean" ? value : environmentSwitches[String(value).toLowerCase()];
  if (on === undefined) throw new Error(`${name} must be on or off.`);
  return on;
}

/** The name this machine answers to on the local network: its own, or name.local through mDNS when it has no domain. */
export const localNetworkName = (machineName = hostname()) => (machineName.includes(".") ? machineName : `${machineName}.local`);

function certificateFiles(certificatePath: unknown, keyPath: unknown, names: { certificate: string; key: string; where: string }, dataDir: string) {
  if (!certificatePath && !keyPath) return null;
  if (typeof certificatePath !== "string" || typeof keyPath !== "string" || !certificatePath || !keyPath) {
    throw new Error(`Set both ${names.certificate} and ${names.key}${names.where}, or neither.`);
  }
  return { certificatePath: resolve(dataDir, certificatePath), keyPath: resolve(dataDir, keyPath) };
}

export function reachability(env: NodeJS.ProcessEnv, dataDir: string, port: number): Reachability {
  const publicAddressFromEnvironment = publicAddressInEnvironment(env);
  const networkFromEnvironment = switchIn(env.MIRADOR_NETWORK, "MIRADOR_NETWORK");
  const settings = readConfigFile(dataDir);
  const networkPort = Number(env.MIRADOR_NETWORK_PORT ?? port + 2);
  const network = (networkFromEnvironment ?? savedNetwork(dataDir))
    ? {
        port: networkPort,
        canvasPort: networkPort + 1,
        ownCertificate:
          certificateFiles(env.MIRADOR_TLS_CERTIFICATE, env.MIRADOR_TLS_KEY, { certificate: "MIRADOR_TLS_CERTIFICATE", key: "MIRADOR_TLS_KEY", where: "" }, dataDir) ??
          certificateFiles(settings.tlsCertificate, settings.tlsKey, { certificate: "tlsCertificate", key: "tlsKey", where: ` in ${configFilePath(dataDir)}` }, dataDir),
      }
    : null;
  const addressOnTheNetwork = network && {
    origin: `https://${localNetworkName()}:${network.port}`,
    canvasOrigin: `https://${localNetworkName()}:${network.canvasPort}`,
  };
  return {
    publicAddress: publicAddressFromEnvironment ?? savedPublicAddress(dataDir) ?? addressOnTheNetwork,
    publicAddressSetByEnvironment: publicAddressFromEnvironment !== null,
    network,
    networkSetByEnvironment: networkFromEnvironment !== undefined,
  };
}

/**
 * A host with `.git` in its own source directory runs from a checkout and watches it unless turned off; a release's
 * copy has no `.git` and only changes on an update that restarts the host, so it watches only when explicitly asked.
 */
export function shouldWatchSource(env: NodeJS.ProcessEnv, sourceDir: string) {
  if (env.MIRADOR_SOURCE_WATCH === "off") return false;
  if (env.MIRADOR_SOURCE_WATCH === "on") return true;
  return existsSync(join(sourceDir, ".git"));
}

export function loadConfig(env = process.env, sourceDir = dirname(import.meta.dir)): HostConfig {
  const port = Number(env.MIRADOR_PORT ?? 4600);
  const canvasAssetsPort = Number(env.MIRADOR_CANVAS_PORT ?? port + 1);
  const dataDir = env.MIRADOR_DATA_DIR ?? join(homedir(), ".mirador");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  const reachedAs = reachability(env, dataDir, port);
  return {
    port,
    canvasAssetsPort,
    relayPorts: relayPorts(port),
    dataDir,
    databasePath: join(dataDir, "state.sqlite"),
    browserToken: loadOrCreateToken(dataDir, "browser-token"),
    mcpToken: env.MIRADOR_MCP_TOKEN ?? crypto.randomUUID().replaceAll("-", ""),
    scriptToken: loadOrCreateToken(dataDir, "script-token"),
    appOrigin: `http://127.0.0.1:${port}`,
    publicOrigin: reachedAs.publicAddress?.origin ?? null,
    canvasAssetsOrigin: reachedAs.publicAddress?.canvasOrigin ?? `http://127.0.0.1:${canvasAssetsPort}`,
    reachability: reachedAs,
    notifierDir: env.MIRADOR_NOTIFIER_DIR ?? notifierDirIfInstalled(),
    testModelOverride: { model: env.MIRADOR_TEST_MODEL, effort: env.MIRADOR_TEST_EFFORT },
    userConfigFile: userConfigFilePath(env),
    testSkipsUserSettings: env.MIRADOR_TEST_SKIP_USER_SETTINGS === "1",
    antigravityAskWaitMs: Number(env.MIRADOR_ANTIGRAVITY_ASK_WAIT_MS) || ANTIGRAVITY_ASK_WAIT_MS,
    deepseekAskWaitMs: Number(env.MIRADOR_DEEPSEEK_ASK_WAIT_MS) || DEEPSEEK_ASK_WAIT_MS,
    roomAgentIdleMs: Number(env.MIRADOR_ROOM_AGENT_IDLE_MS) || ROOM_AGENT_IDLE_MS,
    networkHoldMs: Number(env.MIRADOR_NETWORK_HOLD_MS) || HELD_FOR_OWNER_MS,
    keepWarmEveryMs: Number(env.MIRADOR_KEEP_WARM_EVERY_MS) || KEEP_WARM_EVERY_MS,
    keepWarmForMs: Number(env.MIRADOR_KEEP_WARM_FOR_MS) || KEEP_WARM_FOR_MS,
    developmentMode: env.MIRADOR_DEV === "1",
    runsUserStatusLine: env.MIRADOR_STATUSLINE !== "off",
    sandboxContainer: env.MIRADOR_SANDBOX,
    selinuxEnforceFile: env.MIRADOR_SELINUX_ENFORCE,
    kvmDevice: env.MIRADOR_KVM,
    checksForNewerVersion: env.MIRADOR_NEWER_VERSION_CHECK !== "off",
    checksForPluginUpdates: env.MIRADOR_PLUGIN_UPDATE_CHECK !== "off",
    watchesSource: shouldWatchSource(env, sourceDir),
    latestReleaseUrl: env.MIRADOR_LATEST_RELEASE_URL ?? `https://api.github.com/repos/${RELEASES_REPOSITORY}/releases/latest`,
    pluginCatalogUrl: env.MIRADOR_PLUGIN_CATALOG === "off" ? null : (env.MIRADOR_PLUGIN_CATALOG ?? PLUGIN_CATALOG_URL),
    agentReleaseFeeds: agentReleaseFeedsIn(env),
    pushGrantRelay: pushRelayInEnvironment(env.MIRADOR_PUSH_RELAY),
    defaultPluginsFile: env.MIRADOR_DEFAULT_PLUGINS === "off" ? null : (env.MIRADOR_DEFAULT_PLUGINS ?? DEFAULT_PLUGINS_FILE),
    voiceModelsUrl: env.MIRADOR_VOICE_MODELS_URL ?? "https://huggingface.co",
    voiceEnginePython: env.MIRADOR_VOICE_PYTHON ?? null,
    voiceEngineMemoryBytes: env.MIRADOR_VOICE_MEMORY_GB ? Number(env.MIRADOR_VOICE_MEMORY_GB) * 2 ** 30 : null,
    klipyApiUrl: (env.MIRADOR_KLIPY_URL ?? "https://api.klipy.com").replace(/\/+$/, ""),
    giphyApiUrl: (env.MIRADOR_GIPHY_URL ?? "https://api.giphy.com").replace(/\/+$/, ""),
    klipyApiKey: env.KLIPY_API_KEY?.trim() || null,
    giphyApiKey: env.GIPHY_API_KEY?.trim() || null,
    allowLoopbackGifUrls: env.MIRADOR_ALLOW_LOCAL_GIF_URLS === "1" || env.MIRADOR_KLIPY_URL !== undefined || env.MIRADOR_GIPHY_URL !== undefined,
  };
}
