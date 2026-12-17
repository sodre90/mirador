import { basename } from "node:path";
import { isProfileSetting, isTextSetting, variableReadBy, type PluginManifest, type PluginProfileSetting, type PluginSource } from "../../shared/apps.ts";
import type { CanvasPluginStorage, PluginProfile, PluginWorkspaceTransferContext } from "../../shared/canvas-plugins.ts";
import type { Profile, Workspace } from "../../shared/model.ts";
import { parseEnvironment } from "../../shared/profile-environment.ts";
import { imageSetupOf } from "../../shared/sandbox.ts";
import {
  SETTINGS_SCHEMA_VERSION,
  type FileEnvironmentValue,
  type FilePlugin,
  type FilePluginSettingValue,
  type FilePreferences,
  type FileProfile,
  type FileProfileReference,
  type FileSidebarEntry,
  type FileVoiceSettings,
  type FileWorkspace,
  type NeedsValue,
  type SettingsFile,
} from "../../shared/settings-file.ts";
import { sidebarItems, type SidebarItem } from "../../shared/sidebar-order.ts";
import type { CustomEndpoint, VoiceSettings } from "../../shared/voice.ts";
import { sourceOf, withoutCredentials } from "../apps/installed-plugins.ts";
import { pluginFolders, readManifest } from "../apps/plugins.ts";
import { errorMessage } from "../conversations.ts";
import type { Store } from "../store.ts";
import { homePath } from "./home-path.ts";

/** A plugin of the plugins folder, read without loading its code. */
export interface PluginOnDisk {
  folder: string;
  manifest: PluginManifest;
  source: PluginSource;
}

export async function pluginsOnDisk(pluginsFolder: string): Promise<PluginOnDisk[]> {
  const read = pluginFolders(pluginsFolder).map(async (folder): Promise<PluginOnDisk[]> => {
    const manifest = await readManifest(folder).catch(() => null);
    if (!manifest) return [];
    return [{ folder, manifest, source: await sourceOf(folder).catch((): PluginSource => ({ kind: "folder" })) }];
  });
  return (await Promise.all(read)).flat();
}

/** A plugin that exports portable per-workspace data into SettingsFile.workspaces[].pluginData. */
export interface PluginWorkspaceExporter {
  name: string;
  exportWorkspace(
    context: Pick<PluginWorkspaceTransferContext, "workspace" | "storage" | "sharedStorage" | "profiles">,
    options: { includeSecrets: boolean },
  ): Record<string, unknown> | null | undefined | Promise<Record<string, unknown> | null | undefined>;
}

/** Mirador profiles in the shape `PluginWorkspaceTransferContext.profiles()` exposes (works offline too). */
export function transferProfilesOf(store: Store): PluginProfile[] {
  return store.listProfiles().map(({ id, name, harness, model, effort, keepCacheWarm, freeModel }) => ({
    id,
    name,
    agent: harness,
    model: model ? { id: model, name: model } : null,
    effort,
    ...(keepCacheWarm && { keepCacheWarm: true }),
    ...(freeModel && { freeModel: true }),
  }));
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readOnlyPluginStorage(read: (key: string) => unknown): CanvasPluginStorage {
  return {
    get: read,
    set() {
      throw new Error("Plugin storage is read-only during settings export.");
    },
  };
}

const PLUGIN_EXPORT_TIMEOUT_MS = 10_000;

async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s.`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Collects portable per-workspace plugin data across all own workspaces without letting one failing plugin block the export. */
export async function collectPluginWorkspaceData(
  store: Store,
  exporters: PluginWorkspaceExporter[],
  options: { includeSecrets: boolean },
): Promise<Map<string, Record<string, Record<string, unknown>>>> {
  const byWorkspace = new Map<string, Record<string, Record<string, unknown>>>();
  if (exporters.length === 0) return byWorkspace;
  const workspaces = store.listWorkspaces().filter(({ forBroughtAgents }) => !forBroughtAgents);

  for (const ws of workspaces) {
    for (const exporter of exporters) {
      const sharedStorage = readOnlyPluginStorage((key) => store.canvasPluginStorageItem(exporter.name, key));
      const storage = readOnlyPluginStorage((key) => store.canvasPluginStorageItem(exporter.name, `workspace:${ws.id}:${key}`));
      try {
        const exported = await withTimeout(
          Promise.resolve(
            exporter.exportWorkspace(
              { workspace: { id: ws.id, name: ws.name, folder: ws.path }, storage, sharedStorage, profiles: () => transferProfilesOf(store) },
              { includeSecrets: options.includeSecrets },
            ),
          ),
          PLUGIN_EXPORT_TIMEOUT_MS,
          `Exporting ${exporter.name} data`,
        );
        if (!isPlainRecord(exported) || Object.keys(exported).length === 0) continue;
        const cloned = JSON.parse(JSON.stringify(exported)) as Record<string, unknown>;
        if (!isPlainRecord(cloned) || Object.keys(cloned).length === 0) continue;
        const existing = byWorkspace.get(ws.id) ?? {};
        existing[exporter.name] = cloned;
        byWorkspace.set(ws.id, existing);
      } catch (error) {
        console.error(`settings export: plugin ${exporter.name} failed for workspace ${ws.path}: ${errorMessage(error)}`);
      }
    }
  }
  return byWorkspace;
}

const LEFT_OUT: NeedsValue = { needsValue: true };

/** The settings as a file another Mirador imports; secrets, and every value of an environment, stay out unless asked for. */
export function exportedSettings(
  store: Store,
  plugins: PluginOnDisk[],
  options: { includeSecrets: boolean; pluginWorkspaceData?: Map<string, Record<string, Record<string, unknown>>> },
): SettingsFile {
  return new SettingsExport(store, plugins, options.includeSecrets, options.pluginWorkspaceData).file();
}

export const settingsFileText = (file: SettingsFile) => `${JSON.stringify(file, null, 2)}\n`;

class SettingsExport {
  private readonly profiles: Profile[];

  constructor(
    private readonly store: Store,
    private readonly plugins: PluginOnDisk[],
    private readonly includeSecrets: boolean,
    private readonly pluginWorkspaceData?: Map<string, Record<string, Record<string, unknown>>>,
  ) {
    this.profiles = store.listProfiles();
  }

  file(): SettingsFile {
    return {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      profiles: this.profiles.map((profile) => this.profile(profile)),
      promptTemplates: this.store.listPromptTemplates().map(({ name, text }) => ({ name, text })),
      workspaces: this.sidebar(sidebarItems(this.ownWorkspaces(), this.store.listWorkspaceGroups())),
      plugins: this.plugins.map((plugin) => this.plugin(plugin)),
      preferences: this.preferences(),
    };
  }

  private ownWorkspaces = () => this.store.listWorkspaces().filter(({ forBroughtAgents }) => !forBroughtAgents);

  private profile(profile: Profile): FileProfile {
    const { name, harness, model, mode, effort, bypassPermissions, askMode, idleCompaction, keepCacheWarm, freeModel, color, prelaunch, environment, pluginSettings, pluginsOff } = profile;
    return {
      name,
      harness,
      model,
      mode,
      effort,
      bypassPermissions,
      askMode,
      idleCompaction: idleCompaction ?? true,
      keepCacheWarm: keepCacheWarm ?? false,
      ...(freeModel && { freeModel: true }),
      color,
      prelaunch,
      environment: this.environment(environment),
      pluginSettings: this.pluginSettings(pluginSettings ?? {}),
      pluginsOff,
    };
  }

  private environment(text: string): Record<string, FileEnvironmentValue> {
    const { set, commands, unset } = parseEnvironment(text);
    const valued = Object.entries(set).map(([name, value]) => [name, this.unlessSecret(value)]);
    const fromCommands = Object.entries(commands).map(([name, command]) => [name, { command }]);
    return Object.fromEntries([...unset.map((name) => [name, { unset: true }]), ...valued, ...fromCommands]);
  }

  private unlessSecret = (value: string) => (this.includeSecrets || value === "" ? value : LEFT_OUT);

  /** Without its plugin.json, whether a plugin's setting is a secret can't be told, so each of its settings is left out as one. */
  private pluginSettings(chosen: Record<string, Record<string, string>>): Record<string, Record<string, FilePluginSettingValue>> {
    const ofPlugin = (plugin: string, values: Record<string, string>) => {
      const settings = this.plugins.find(({ manifest }) => manifest.name === plugin)?.manifest.profileSettings;
      return Object.entries(values).flatMap(([id, value]) => {
        const setting = settings?.find((each) => each.id === id || each.legacyId === id);
        if (setting && setting.legacyId === id && Object.hasOwn(values, setting.id)) return [];
        return [[setting?.id ?? id, this.pluginSetting(setting, value)] as const];
      });
    };
    return Object.fromEntries(Object.entries(chosen).map(([plugin, values]) => [plugin, Object.fromEntries(ofPlugin(plugin, values))]));
  }

  private pluginSetting(setting: PluginProfileSetting | undefined, value: string): FilePluginSettingValue {
    if (!setting) return this.unlessSecret(value);
    if (isProfileSetting(setting)) return this.reference(value) ?? "";
    const typedSecret = setting.kind === "secret" && isTextSetting(setting) && variableReadBy(setting, value) === undefined;
    return typedSecret ? this.unlessSecret(value) : value;
  }

  private reference(profileId: string): { profile: FileProfileReference } | null {
    const profile = this.profiles.find(({ id }) => id === profileId);
    return profile ? { profile: this.named(profile) } : null;
  }

  private named({ name, harness }: Profile): FileProfileReference {
    return this.profiles.filter((profile) => profile.name === name).length > 1 ? { name, harness } : name;
  }

  private sidebar(items: SidebarItem[]): FileSidebarEntry[] {
    return items.map((item) => (item.kind === "workspace" ? this.workspace(item.workspace) : { group: item.group.name, workspaces: this.sidebar(item.items) }));
  }

  private workspace({ id, path, defaultLaunch, color, newConversationsIn, worktreeSetup, sideChatAccess, sandbox }: Workspace): FileWorkspace {
    const { on, workFreely, baseImage } = sandbox;
    const pluginData = this.pluginWorkspaceData?.get(id);
    return {
      path: homePath(path),
      ...(defaultLaunch.profileId && this.reference(defaultLaunch.profileId)),
      color,
      newConversationsIn,
      worktreeSetup,
      sideChatAccess,
      sandbox: { on, workFreely, baseImage, ...imageSetupOf(sandbox) },
      ...(pluginData && Object.keys(pluginData).length > 0 && { pluginData }),
    };
  }

  private plugin({ folder, manifest: { name }, source }: PluginOnDisk): FilePlugin {
    const settings = this.store.listPluginSettings()[name];
    const updatesByItself = this.store.pluginUpdatesByItself()[basename(folder)];
    const repository =
      source.kind === "git" && source.remote !== null
        ? { repository: homePath(source.remote), ...(source.branch && { branch: source.branch }), ...(source.release && { release: source.release }), commit: source.commit }
        : {};
    return { name, ...repository, ...(settings && { settings }), ...(updatesByItself !== undefined && { updatesByItself }) };
  }

  private preferences(): FilePreferences {
    return {
      canvasUse: this.store.canvasUse(),
      keepDeletedCanvas: this.store.keepDeletedCanvas(),
      keepAwake: this.store.keepAwake(),
      reminderMorning: this.store.reminderMorning(),
      olderAfter: this.store.olderAfter(),
      shareLasting: this.store.shareLasting(),
      conversationsShown: this.store.conversationsShown(),
      sideChatAccess: this.store.sideChatAccess(),
      roomInvitesConnect: this.store.roomInvitesConnect(),
      browserLinksConnect: this.store.browserLinksConnect(),
      conversationOrder: this.store.chosenConversationOrder(),
      pluginUpdateMode: this.store.pluginUpdateMode(),
      agentsWithoutUpdateNotices: this.store.agentsWithoutUpdateNotices(),
      pluginWorkspaceDefaults: this.store.pluginWorkspaceDefaults(),
      sandboxBaseImage: this.store.sandboxBaseImageSetting(),
      voice: this.voice(this.store.voiceSettings()),
    };
  }

  private voice({ recognition, voiceModel, replyVoice, ...rest }: VoiceSettings): FileVoiceSettings {
    return {
      ...rest,
      recognition: recognition.kind === "custom" ? { ...recognition, endpoint: this.endpoint(recognition.endpoint) } : recognition,
      voiceModel:
        voiceModel.kind === "custom"
          ? { ...voiceModel, endpoint: this.endpoint(voiceModel.endpoint) }
          : voiceModel.kind === "profile"
            ? this.voiceModelOfProfile(voiceModel.profileId, voiceModel.model)
            : voiceModel,
      replyVoice: replyVoice.kind === "custom" ? { ...replyVoice, endpoint: this.endpoint(replyVoice.endpoint) } : replyVoice,
    };
  }

  private voiceModelOfProfile(profileId: string, model: string): FileVoiceSettings["voiceModel"] {
    const reference = this.reference(profileId);
    return reference ? { kind: "profile", ...reference, model } : { kind: "off" };
  }

  private endpoint = ({ url, model, apiKey }: CustomEndpoint) => ({ url: this.includeSecrets ? url : withoutCredentials(url), model, apiKey: this.unlessSecret(apiKey) });
}
