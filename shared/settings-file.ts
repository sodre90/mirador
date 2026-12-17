import type { UpdatableHarness } from "./agent-updates.ts";
import type { ShareLasting } from "./shares.ts";
import type { AskMode, CanvasUse, ConversationPlace, ConversationsShown, HarnessId, KeepAwake, KeepDeletedCanvas, OlderAfter, Pastel, SideChatAccess } from "./model.ts";
import type { PluginUpdateMode, WorkspacePluginDefault } from "./apps.ts";
import type { ConversationOrder } from "./conversation-order.ts";
import type { HostProblem } from "./host-problems.ts";
import type { RoomInviteConnect } from "./machines.ts";
import type { SandboxSetting } from "./sandbox.ts";
import type { CustomEndpoint, ReplyVoiceSource, VoiceModelSource, VoiceSettings, VoiceSource } from "./voice.ts";

/** A change that older Miradors would read wrong raises it, and the reader then brings older files up to date. */
export const SETTINGS_SCHEMA_VERSION = 1;

/** A value the file leaves out, as it may be a secret, for whoever imports it to fill in. */
export interface NeedsValue {
  needsValue: true;
}

/** Names a profile; its agent too when the file has another profile of that name. */
export type FileProfileReference = string | { name: string; harness: HarnessId };

/** A variable of a profile's environment: its value, the command that prints it, or that it is unset. */
export type FileEnvironmentValue = string | { command: string } | { unset: true } | NeedsValue;

export type FilePluginSettingValue = string | { profile: FileProfileReference } | NeedsValue;

/** A field left out keeps what the profile has, or for a new profile its default. */
export interface FileProfile {
  name: string;
  harness: HarnessId;
  model?: string | null;
  mode?: string | null;
  effort?: string | null;
  bypassPermissions?: boolean;
  askMode?: AskMode;
  idleCompaction?: boolean;
  keepCacheWarm?: boolean;
  freeModel?: boolean;
  color?: Pastel | null;
  prelaunch?: string;
  environment?: Record<string, FileEnvironmentValue>;
  pluginSettings?: Record<string, Record<string, FilePluginSettingValue>>;
  pluginsOff?: string[];
}

export interface FilePromptTemplate {
  name: string;
  text: string;
}

export interface FileWorkspace {
  /** Below the home folder as ~/…, so it is found under another user name too. */
  path: string;
  profile?: FileProfileReference;
  color?: Pastel | null;
  newConversationsIn?: ConversationPlace;
  worktreeSetup?: string;
  sideChatAccess?: SideChatAccess | null;
  sandbox?: FileSandbox;
  /** Portable per-workspace data contributed by installed plugins, keyed by plugin name. */
  pluginData?: Record<string, Record<string, unknown>>;
}

/**
 * Without whether it may share the computer's kernel, what it reaches and whether its download caches are kept, which
 * are the owner's to choose on each computer; its setup and variables only where its image has a setup.
 */
export type FileSandbox = Omit<SandboxSetting, "allowsSharedKernel" | "network" | "alsoReaches" | "setup" | "env" | "keepsCaches"> & Partial<Pick<SandboxSetting, "setup" | "env">>;

export interface FileWorkspaceGroup {
  group: string;
  /** What is in it: workspaces, and groups too. */
  workspaces: FileSidebarEntry[];
}

/** The sidebar's workspaces and groups, in its order. */
export type FileSidebarEntry = FileWorkspace | FileWorkspaceGroup;

export const isFileGroup = (entry: FileSidebarEntry): entry is FileWorkspaceGroup => "group" in entry;

export interface FilePlugin {
  name: string;
  /** What git clones; left out for a plugin that is a link to a folder, or a folder with no repository. */
  repository?: string;
  branch?: string;
  release?: string;
  commit?: string;
  settings?: Record<string, string>;
  updatesByItself?: boolean;
}

type FileEndpoint = Omit<CustomEndpoint, "apiKey"> & { apiKey?: string | NeedsValue };
type WithFileEndpoint<Source> = Source extends { endpoint: CustomEndpoint } ? Omit<Source, "endpoint"> & { endpoint: FileEndpoint } : Source;
type WithFileProfile<Source> = Source extends { profileId: string } ? Omit<Source, "profileId"> & { profile: FileProfileReference } : Source;

export type FileVoiceSettings = Omit<VoiceSettings, "recognition" | "voiceModel" | "replyVoice"> & {
  recognition: WithFileEndpoint<VoiceSource>;
  voiceModel: WithFileProfile<WithFileEndpoint<VoiceModelSource>>;
  replyVoice: WithFileEndpoint<ReplyVoiceSource>;
};

export interface FilePreferences {
  canvasUse?: CanvasUse;
  keepDeletedCanvas?: KeepDeletedCanvas;
  keepAwake?: KeepAwake;
  /** Minutes after midnight. */
  reminderMorning?: number;
  olderAfter?: OlderAfter;
  shareLasting?: ShareLasting;
  conversationsShown?: ConversationsShown;
  sideChatAccess?: SideChatAccess;
  roomInvitesConnect?: RoomInviteConnect;
  browserLinksConnect?: RoomInviteConnect;
  conversationOrder?: ConversationOrder;
  pluginUpdateMode?: PluginUpdateMode;
  /** The agents whose newer releases new conversations don't tell of. */
  agentsWithoutUpdateNotices?: UpdatableHarness[];
  /** User overrides for plugins' global workspace defaults (`"every"` vs `"chosen"`). */
  pluginWorkspaceDefaults?: Record<string, WorkspacePluginDefault>;
  /** The base image of the sandboxes that name none of their own; null for Mirador's own. */
  sandboxBaseImage?: string | null;
  voice?: FileVoiceSettings;
}

/** What `mirador export-settings` writes and `mirador import-settings` reads, and the config file Mirador reads as it starts. */
export interface SettingsFile {
  schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
  profiles?: FileProfile[];
  promptTemplates?: FilePromptTemplate[];
  workspaces?: FileSidebarEntry[];
  plugins?: FilePlugin[];
  preferences?: FilePreferences;
}

/** What an entry of the file that can't be read is. */
export type SettingsEntryKind = "profile" | "prompt-template" | "workspace" | "group" | "plugin" | "preference";

/** What an import brings in as one thing: it is taken or left as a whole. */
export type SettingsItemKind = "profile" | "prompt-template" | "group" | "workspace" | "sidebar-order" | "preference" | "plugin-settings" | "plugin-data";

export const settingsItemKinds: SettingsItemKind[] = ["profile", "prompt-template", "group", "workspace", "sidebar-order", "preference", "plugin-settings", "plugin-data"];

/** A command an imported item would run, or a safety setting it would relax. */
export type SettingsCaution =
  | { kind: "prelaunch"; command: string }
  | { kind: "env-command"; variable: string; command: string }
  | { kind: "worktree-setup"; command: string }
  | { kind: "sandbox-setup"; commands: string[] }
  | { kind: "bypass-permissions" }
  | { kind: "sandbox-off" }
  | { kind: "sandbox-work-freely" }
  | { kind: "sandbox-base-image"; image: string }
  | { kind: "sandbox-starts-afresh"; count: number; stopsTurn: boolean }
  | { kind: "plugin-auto-update"; mode: PluginUpdateMode }
  | { kind: "plugin-updates-by-itself" }
  | { kind: "plugin-data"; text: string };

export interface SettingsItem {
  id: string;
  kind: SettingsItemKind;
  /** A profile's, template's or plugin's name, a group's with those it is in, a workspace's folder, or a preference's key; "" for the sidebar's order. */
  name: string;
  /** "new" overwrites nothing, as it isn't here or still has its default; "different" would overwrite what is here. */
  state: "new" | "same" | "different";
  /** The fields of the file that "different" is about. */
  differs: string[];
  /** The values the file leaves out that are not here either, by the variable's or setting's name. */
  needs: string[];
  /** Commands this item would run or safety settings it would relax; non-empty items require explicit opt-in. */
  cautions?: SettingsCaution[];
}

export const hasCautions = (item: Pick<SettingsItem, "cautions">) => (item.cautions?.length ?? 0) > 0;
export const itemNeedsOptIn = (item: Pick<SettingsItem, "state" | "cautions">) => item.state === "different" || hasCautions(item);

/** A plugin of the file that isn't installed here, for the user to agree to like any other. */
export interface PluginToInstall {
  name: string;
  repository: string;
  branch: string | null;
  release: string | null;
  commit: string | null;
}

/** What an import of the file would do here. */
export interface SettingsPlan {
  items: SettingsItem[];
  plugins: PluginToInstall[];
  problems: HostProblem[];
}

export interface SettingsImportReport {
  added: SettingsItem[];
  overwritten: SettingsItem[];
  /** Were here already as the file has them. */
  same: SettingsItem[];
  problems: HostProblem[];
}

/** The config file as it was read when Mirador started. */
export interface ConfigFileStatus extends SettingsImportReport {
  path: string;
  found: boolean;
  /** What the file names, whose changes made in Mirador last until its next start. */
  profileIds: string[];
  promptTemplateIds: string[];
}
