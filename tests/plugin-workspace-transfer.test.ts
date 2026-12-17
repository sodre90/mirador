import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCanvasHost } from "../host/apps/plugins.ts";
import { applyConfigFile } from "../host/settings-file/config-file.ts";
import { collectPluginWorkspaceData, exportedSettings, settingsFileText, type PluginWorkspaceExporter } from "../host/settings-file/export-settings.ts";
import type { PluginWorkspaceTransferHost } from "../host/settings-file/import-plugin-data.ts";
import { readSettingsFile } from "../host/settings-file/read-settings-file.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import { itemNeedsOptIn } from "../shared/settings-file.ts";
import { PLUGIN_TRANSFER_API, type PluginManifest } from "../shared/apps.ts";
import { addWorkspace, aStore, importInto } from "./settings-move.ts";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

interface DemoState {
  items: Array<{ name: string; secret?: string }>;
}

function makeDemoTransfer(): PluginWorkspaceExporter & PluginWorkspaceTransferHost & { notified: string[] } {
  const notified: string[] = [];
  const read = (get: (k: string) => unknown): DemoState => {
    const raw = get("demo:v1");
    return raw && typeof raw === "object" && Array.isArray((raw as DemoState).items) ? (raw as DemoState) : { items: [] };
  };
  return {
    name: "demo",
    title: "Demo",
    notified,
    exportWorkspace({ storage }, { includeSecrets }) {
      const state = read((k) => storage.get(k));
      if (state.items.length === 0) return null;
      return {
        items: state.items.map((item) => ({
          name: item.name,
          ...(item.secret ? { secret: includeSecrets ? item.secret : { needsValue: true } } : {}),
        })),
      };
    },
    planImportWorkspace(data, { storage }) {
      const current = read((k) => storage.get(k));
      const incoming = Array.isArray(data.items) ? (data.items as Array<{ name: string; secret?: string | { needsValue: true } }>) : [];
      const differs: string[] = [];
      const needs: string[] = [];
      let anyNew = false;
      for (const item of incoming) {
        const existing = current.items.find((each) => each.name === item.name);
        const needsSecret = typeof item.secret === "object" && item.secret?.needsValue === true;
        if (needsSecret && !existing?.secret) needs.push(`${item.name} (secret)`);
        if (!existing) anyNew = true;
        else if (typeof item.secret === "string" && item.secret !== existing.secret) differs.push(item.name);
      }
      if (differs.length > 0) return { state: "different", differs, needs };
      if (anyNew) return { state: "new", needs };
      return { state: "same", needs };
    },
    importWorkspace(data, { storage, changed }) {
      const current = read((k) => storage.get(k));
      const incoming = Array.isArray(data.items) ? (data.items as Array<{ name: string; secret?: string | { needsValue: true } }>) : [];
      const merged = [...current.items];
      for (const item of incoming) {
        const idx = merged.findIndex((each) => each.name === item.name);
        const existing = idx >= 0 ? merged[idx] : undefined;
        const secret = typeof item.secret === "string" ? item.secret : existing?.secret;
        const next = { name: item.name, ...(secret ? { secret } : {}) };
        if (idx >= 0) merged[idx] = next;
        else merged.push(next);
      }
      storage.set("demo:v1", { items: merged });
      changed();
    },
    notifyWorkspaceChanged(workspaceId) {
      notified.push(workspaceId);
    },
  };
}

describe("Plugin API 39 workspaceTransfer validation", () => {
  test("enforces api >= 39 and required function shape on workspaceTransfer", async () => {
    const dir = tempDir("mirador-api39-");
    writeFileSync(
      join(dir, "host.ts"),
      `export default { items: {}, tools: {}, workspaceTransfer: { exportWorkspace() { return null; }, planImportWorkspace() { return { state: "same" }; }, importWorkspace() {} } };`,
    );
    writeFileSync(join(dir, "view.js"), "");

    const oldManifest = {
      name: "demo",
      title: "Demo",
      version: "1.0.0",
      api: PLUGIN_TRANSFER_API - 1,
      canvas: { host: "host.ts", view: "view.js" },
    } as PluginManifest;
    await expect(loadCanvasHost(dir, oldManifest)).rejects.toThrow(HostProblemError);

    const newManifest = { ...oldManifest, api: PLUGIN_TRANSFER_API };
    const loaded = await loadCanvasHost(dir, newManifest);
    expect(typeof loaded?.workspaceTransfer?.exportWorkspace).toBe("function");

    const badDir = tempDir("mirador-api39-bad-");
    writeFileSync(join(badDir, "host.ts"), `export default { items: {}, tools: {}, workspaceTransfer: { exportWorkspace() {} } };`);
    writeFileSync(join(badDir, "view.js"), "");
    await expect(loadCanvasHost(badDir, newManifest)).rejects.toThrow(/workspaceTransfer/);
  });
});

describe("per-workspace plugin data export and import", () => {
  test("exports pluginData with optional secrets, skips empty and brought workspaces, and isolates plugin errors", async () => {
    const store = aStore();
    const ws1 = addWorkspace(store, "/srv/app-one");
    const ws2 = addWorkspace(store, "/srv/app-empty");
    store.insertWorkspace({ id: "brought", name: "Room", path: "/srv/brought", defaultLaunch: { harness: "claude", profileId: null }, createdAt: 1, forBroughtAgents: true });
    store.saveCanvasPluginStorageItem("demo", `workspace:${ws1.id}:demo:v1`, { items: [{ name: "prod", secret: "top-secret" }] });

    const demo = makeDemoTransfer();
    const broken: PluginWorkspaceExporter = {
      name: "broken",
      exportWorkspace() {
        throw new Error("boom");
      },
    };

    const withoutSecrets = await collectPluginWorkspaceData(store, [demo, broken], { includeSecrets: false });
    const fileWithout = exportedSettings(store, [], { includeSecrets: false, pluginWorkspaceData: withoutSecrets });
    const ws1Out = fileWithout.workspaces!.find((w) => "path" in w && w.path === "/srv/app-one");
    const ws2Out = fileWithout.workspaces!.find((w) => "path" in w && w.path === "/srv/app-empty");
    expect(ws1Out && "pluginData" in ws1Out ? ws1Out.pluginData : undefined).toEqual({
      demo: { items: [{ name: "prod", secret: { needsValue: true } }] },
    });
    expect(JSON.stringify(fileWithout)).not.toContain("top-secret");
    expect(ws2Out && "pluginData" in ws2Out ? ws2Out.pluginData : undefined).toBeUndefined();

    const withSecrets = await collectPluginWorkspaceData(store, [demo], { includeSecrets: true });
    const fileWith = exportedSettings(store, [], { includeSecrets: true, pluginWorkspaceData: withSecrets });
    const ws1With = fileWith.workspaces!.find((w) => "path" in w && w.path === "/srv/app-one");
    expect(ws1With && "pluginData" in ws1With ? ws1With.pluginData : undefined).toEqual({
      demo: { items: [{ name: "prod", secret: "top-secret" }] },
    });
  });

  test("imports pluginData for both a brand-new workspace and an existing workspace, preserving local secrets", async () => {
    const folder = tempDir("mirador-ws-transfer-");
    mkdirSync(folder, { recursive: true });

    // Source machine exports workspace + demo plugin data (without secrets)
    const srcStore = aStore();
    const srcWs = addWorkspace(srcStore, folder);
    srcStore.saveCanvasPluginStorageItem("demo", `workspace:${srcWs.id}:demo:v1`, {
      items: [{ name: "prod", secret: "s3cr3t" }],
    });
    const demoExporter = makeDemoTransfer();
    const exportedMap = await collectPluginWorkspaceData(srcStore, [demoExporter], { includeSecrets: false });
    const textWithoutSecrets = settingsFileText(exportedSettings(srcStore, [], { includeSecrets: false, pluginWorkspaceData: exportedMap }));

    // Target machine starts empty (workspace does not exist in store yet, only folder on disk)
    const dstStore = aStore();
    const demoTarget = makeDemoTransfer();
    const enabledPlugins: Array<{ workspaceId: string; plugin: string }> = [];
    const importer = importInto(dstStore, [], {
      pluginTransfers: [demoTarget],
      enableWorkspacePlugin: (workspaceId, plugin) => enabledPlugins.push({ workspaceId, plugin }),
    });

    const plan = await importer.plan(textWithoutSecrets);
    const wsItem = plan.items.find((i) => i.kind === "workspace");
    const pluginItem = plan.items.find((i) => i.kind === "plugin-data");
    expect(wsItem?.state).toBe("new");
    expect(pluginItem).toMatchObject({ kind: "plugin-data", state: "new", needs: ["prod (secret)"] });

    const report = await importer.bringInChosen(textWithoutSecrets, [wsItem!.id, pluginItem!.id]);
    expect(report.added.map((i) => i.kind)).toContain("plugin-data");
    expect(report.problems).toEqual([]);

    const createdWs = dstStore.findWorkspaceByPath(folder)!;
    expect(createdWs).toBeDefined();
    expect(createdWs.id).not.toBe(srcWs.id);
    expect(dstStore.canvasPluginStorageItem("demo", `workspace:${createdWs.id}:demo:v1`)).toEqual({
      items: [{ name: "prod" }],
    });
    expect(demoTarget.notified).toContain(createdWs.id);
    expect(enabledPlugins).toEqual([{ workspaceId: createdWs.id, plugin: "demo" }]);

    // User sets a local secret on the target machine; re-importing the secret-free file sees "same" and preserves local secret.
    dstStore.saveCanvasPluginStorageItem("demo", `workspace:${createdWs.id}:demo:v1`, {
      items: [{ name: "prod", secret: "local-pw" }],
    });
    const planSame = await importer.plan(textWithoutSecrets);
    expect(planSame.items.find((i) => i.kind === "plugin-data")).toMatchObject({ state: "same", needs: [] });

    // Exporting WITH secrets ("s3cr3t") shows "different" and overwrites only when chosen.
    const exportedWithSecrets = await collectPluginWorkspaceData(srcStore, [demoExporter], { includeSecrets: true });
    const textWithSecrets = settingsFileText(exportedSettings(srcStore, [], { includeSecrets: true, pluginWorkspaceData: exportedWithSecrets }));
    const planDiff = await importer.plan(textWithSecrets);
    const diffItem = planDiff.items.find((i) => i.kind === "plugin-data");
    expect(diffItem).toMatchObject({ state: "different", differs: ["prod"] });

    await importer.bringInChosen(textWithSecrets, [diffItem!.id]);
    expect(dstStore.canvasPluginStorageItem("demo", `workspace:${createdWs.id}:demo:v1`)).toEqual({
      items: [{ name: "prod", secret: "s3cr3t" }],
    });
  });

  test("readSettingsFile keeps the workspace and sibling plugin data when one plugin's blob is invalid", () => {
    const { file, problems } = readSettingsFile(
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ path: "/tmp/a", pluginData: { demo: "not-an-object", good: { version: 1 } } }],
      }),
    );
    expect(file.workspaces).toEqual([{ path: "/tmp/a", pluginData: { good: { version: 1 } } }]);
    expect(problems).toMatchObject([{ code: "settings-entry-invalid", kind: "workspace", field: "pluginData.demo" }]);
  });

  test("reports skipped plugin data when the plugin is not installed, enforces cautions opt-in, and keeps config-file off plugin data", async () => {
    const folder = tempDir("mirador-ws-skip-");
    const configDir = tempDir("mirador-cfg-");
    const configPath = join(configDir, "config.json");

    // 1. Missing transfer plugin reports a settings-plugin-data-skipped problem instead of silently ignoring it.
    const emptyStore = aStore();
    const missingImporter = importInto(emptyStore, [], { pluginTransfers: [] });
    const fileText = JSON.stringify({
      schemaVersion: 1,
      workspaces: [{ path: folder, pluginData: { sequel: { version: 1, savedQueries: [{ name: "q", sql: "SELECT 1" }] } } }],
    });
    const skippedPlan = await missingImporter.plan(fileText);
    expect(skippedPlan.problems).toMatchObject([{ code: "settings-plugin-data-skipped", plugin: "sequel" }]);

    // 2. Plugin cautions require explicit opt-in even when state is "new".
    const cautiousStore = aStore();
    const cautiousHost: PluginWorkspaceTransferHost = {
      name: "sequel",
      title: "Sequel",
      planImportWorkspace: () => ({ state: "new", cautions: ["Turns read-only off for Prod"] }),
      importWorkspace: () => {},
    };
    const cautiousImporter = importInto(cautiousStore, [], { pluginTransfers: [cautiousHost] });
    const cautiousPlan = await cautiousImporter.plan(fileText);
    const item = cautiousPlan.items.find((i) => i.kind === "plugin-data")!;
    expect(item.cautions).toEqual([{ kind: "plugin-data", text: "Turns read-only off for Prod" }]);
    expect(itemNeedsOptIn(item)).toBe(true);

    // 3. Startup config file ignores pluginData even if writers & pluginTransfers are already wired up.
    writeFileSync(configPath, fileText);
    let importedCalls = 0;
    const cfgStore = aStore();
    const cfgImporter = importInto(cfgStore, [], {
      pluginTransfers: [
        {
          name: "sequel",
          title: "Sequel",
          planImportWorkspace: () => ({ state: "new" }),
          importWorkspace: () => {
            importedCalls++;
          },
        },
      ],
    });
    const status = await applyConfigFile(configPath, cfgImporter, cfgStore);
    expect(status.found).toBe(true);
    expect(cfgStore.findWorkspaceByPath(folder)).toBeDefined();
    expect(importedCalls).toBe(0);
  });

  test("passes profiles() to workspaceTransfer hooks, including incoming file profiles during plan and real new ids during import", async () => {
    const folder = tempDir("mirador-ws-profiles-");
    const dstStore = aStore();
    const seenPlanNames: string[] = [];
    const resolvedIds: string[] = [];

    const host: PluginWorkspaceTransferHost = {
      name: "routines",
      title: "Routines",
      planImportWorkspace(data, { profiles }) {
        seenPlanNames.push(...profiles().map((p) => p.name));
        const wanted = String(data.profileName ?? "");
        const exists = profiles().some((p) => p.name === wanted);
        return { state: "new", needs: exists ? [] : [`profile "${wanted}"`] };
      },
      importWorkspace(data, { profiles }) {
        const match = profiles().find((p) => p.name === String(data.profileName ?? ""));
        if (match?.id) resolvedIds.push(match.id);
      },
    };

    const importer = importInto(dstStore, [], { pluginTransfers: [host] });
    const fileText = JSON.stringify({
      schemaVersion: 1,
      profiles: [{ name: "Work", harness: "claude" }],
      workspaces: [{ path: folder, pluginData: { routines: { profileName: "Work" } } }],
    });

    const plan = await importer.plan(fileText);
    expect(seenPlanNames).toContain("Work");
    const pluginItem = plan.items.find((i) => i.kind === "plugin-data")!;
    expect(pluginItem.needs).toEqual([]);

    await importer.bringInChosen(fileText, plan.items.map((i) => i.id));
    const createdProfile = dstStore.listProfiles().find((p) => p.name === "Work")!;
    expect(createdProfile).toBeDefined();
    expect(resolvedIds).toEqual([createdProfile.id]);
  });
});
