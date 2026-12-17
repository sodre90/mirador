import { basename } from "node:path";
import type { CanvasPluginStorage, PluginProfile, PluginWorkspaceTransferContext, PluginWorkspaceTransferPlan } from "../../shared/canvas-plugins.ts";
import { causeOf } from "../../shared/host-problems.ts";
import type { FileProfile, FileWorkspace, SettingsCaution } from "../../shared/settings-file.ts";
import { errorMessage } from "../conversations.ts";
import { existingDirectory, onSameFolder } from "../paths.ts";
import type { Store } from "../store.ts";
import { transferProfilesOf } from "./export-settings.ts";
import { homePath } from "./home-path.ts";
import type { ImportContext, ImportStep } from "./import-step.ts";

const PLUGIN_TRANSFER_TIMEOUT_MS = 10_000;

/** A loaded plugin that participates in Mirador's per-workspace settings import. */
export interface PluginWorkspaceTransferHost {
  name: string;
  title: string;
  planImportWorkspace(
    data: Record<string, unknown>,
    context: Pick<PluginWorkspaceTransferContext, "workspace" | "storage" | "sharedStorage" | "profiles">,
  ): PluginWorkspaceTransferPlan | Promise<PluginWorkspaceTransferPlan>;
  importWorkspace(data: Record<string, unknown>, context: PluginWorkspaceTransferContext): void | Promise<void>;
  notifyWorkspaceChanged?(workspaceId: string): void;
}

function plannedProfilesOf(store: Store, incoming: FileProfile[]): PluginProfile[] {
  const existing = transferProfilesOf(store);
  const knownNames = new Set(existing.map(({ name }) => name.toLowerCase()));
  const pending: PluginProfile[] = incoming
    .filter(({ name }) => !knownNames.has(name.toLowerCase()))
    .map(({ name, harness, model = null, effort = null, keepCacheWarm, freeModel }) => ({
      id: "",
      name,
      agent: harness,
      model: model ? { id: model, name: model } : null,
      effort,
      ...(keepCacheWarm && { keepCacheWarm: true }),
      ...(freeModel && { freeModel: true }),
    }));
  return [...existing, ...pending];
}

function readOnlyStorage(read: (key: string) => unknown): CanvasPluginStorage {
  return {
    get: read,
    set() {
      throw new Error("Plugin storage is read-only while planning a settings import.");
    },
  };
}

function writableWorkspaceStorage(store: Store, pluginName: string, workspaceId: string): { storage: CanvasPluginStorage; sharedStorage: CanvasPluginStorage } {
  const sharedStorage: CanvasPluginStorage = {
    get: (key) => store.canvasPluginStorageItem(pluginName, key),
    set: (key, value) => store.saveCanvasPluginStorageItem(pluginName, key, value),
  };
  const keyed = (key: string) => `workspace:${workspaceId}:${key}`;
  const storage: CanvasPluginStorage = {
    get: (key) => sharedStorage.get(keyed(key)),
    set: (key, value) => sharedStorage.set(keyed(key), value),
  };
  return { storage, sharedStorage };
}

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

function normalizedPlan(raw: PluginWorkspaceTransferPlan): {
  state: "new" | "same" | "different";
  differs: string[];
  needs: string[];
  cautions: SettingsCaution[];
} {
  if (raw.state !== "new" && raw.state !== "same" && raw.state !== "different") {
    throw new Error(`Invalid plugin transfer plan state: ${String(raw.state)}`);
  }
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((each): each is string => typeof each === "string" && each.trim() !== "") : []);
  return {
    state: raw.state,
    differs: strings(raw.differs),
    needs: strings(raw.needs),
    cautions: strings(raw.cautions).map((text) => ({ kind: "plugin-data", text })),
  };
}

/** Plans per-workspace plugin data imports for workspaces whose folder exists on this machine and whose plugin supports workspaceTransfer. */
export async function pluginDataSteps(
  workspaces: FileWorkspace[],
  hosts: PluginWorkspaceTransferHost[],
  context: ImportContext,
  enableWorkspacePlugin?: (workspaceId: string, pluginName: string) => void,
  fileProfiles: FileProfile[] = [],
): Promise<ImportStep[]> {
  const { store, problems } = context;
  const hostByName = new Map(hosts.map((host) => [host.name, host]));
  const steps: ImportStep[] = [];

  for (const entry of workspaces) {
    if (!entry.pluginData) continue;
    const entries = Object.entries(entry.pluginData);
    if (entries.length === 0) continue;

    // Missing folders are already reported by sidebarSteps.
    const folder = await existingDirectory(entry.path).catch(() => null);
    if (folder === null) continue;

    const existing = store.findWorkspaceByPath(folder) ?? (await onSameFolder(store.listWorkspaces(), folder));
    const shownFolder = homePath(folder);

    for (const [pluginName, data] of entries) {
      const host = hostByName.get(pluginName);
      if (!host) {
        problems.push({ code: "settings-plugin-data-skipped", plugin: pluginName, workspace: shownFolder });
        continue;
      }

      const label = `${host.title} · ${shownFolder}`;
      const sharedReader = readOnlyStorage((key) => store.canvasPluginStorageItem(pluginName, key));
      const workspaceReader = existing
        ? readOnlyStorage((key) => store.canvasPluginStorageItem(pluginName, `workspace:${existing.id}:${key}`))
        : readOnlyStorage(() => undefined);

      let plan: { state: "new" | "same" | "different"; differs: string[]; needs: string[]; cautions: SettingsCaution[] };
      try {
        const rawPlan = await withTimeout(
          Promise.resolve(
            host.planImportWorkspace(data, {
              workspace: existing
                ? { id: existing.id, name: existing.name, folder: existing.path }
                : { id: "", name: basename(folder), folder },
              storage: workspaceReader,
              sharedStorage: sharedReader,
              profiles: () => plannedProfilesOf(store, fileProfiles),
            }),
          ),
          PLUGIN_TRANSFER_TIMEOUT_MS,
          `Planning ${host.title} import`,
        );
        plan = normalizedPlan(rawPlan);
      } catch (error) {
        problems.push({ code: "settings-item-failed", name: label, ...causeOf(error, errorMessage(error)) });
        continue;
      }

      steps.push({
        item: {
          id: `plugin-data ${pluginName} ${folder}`,
          kind: "plugin-data",
          name: label,
          state: plan.state,
          differs: plan.differs,
          needs: plan.needs,
          ...(plan.cautions.length > 0 && { cautions: plan.cautions }),
        },
        bringIn: async () => {
          const target = store.findWorkspaceByPath(folder) ?? (await onSameFolder(store.listWorkspaces(), folder));
          if (!target) {
            throw new Error(`Workspace ${shownFolder} is not in Mirador yet; import the workspace first.`);
          }
          const { storage, sharedStorage } = writableWorkspaceStorage(store, pluginName, target.id);
          let notified = false;
          const notify = () => {
            notified = true;
            host.notifyWorkspaceChanged?.(target.id);
          };
          await withTimeout(
            Promise.resolve(
              host.importWorkspace(data, {
                workspace: { id: target.id, name: target.name, folder: target.path },
                storage,
                sharedStorage,
                profiles: () => transferProfilesOf(store),
                changed: notify,
              }),
            ),
            PLUGIN_TRANSFER_TIMEOUT_MS,
            `Importing ${host.title} data`,
          );
          enableWorkspacePlugin?.(target.id, pluginName);
          if (!notified) host.notifyWorkspaceChanged?.(target.id);
        },
      });
    }
  }

  return steps;
}
