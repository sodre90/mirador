import { useEffect, useId, useRef, useState, type Dispatch, type KeyboardEvent } from "react";
import { pluginEnabledInWorkspace, pluginsOffFor, type InstalledApp } from "../shared/apps.ts";
import type { Profile, Workspace } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";
import { PluginIcon } from "./PluginIcon.tsx";
import { conversationPlugins, looksOfPlugins, usePluginSettings, usePluginsChosenOnly } from "./plugin-settings.ts";
import type { AppAction } from "./state.ts";

const words = t.plugins;

interface WorkspacePluginEntry {
  plugin: string;
  title: string;
  tagline: string | null;
  tools: string[];
  /** Whether a profile can also turn this plugin off (`scope !== "workspace"`). */
  profileScoped: boolean;
}

export const openWorkspacePlugins = (dispatch: Dispatch<AppAction>, workspaceId: string) =>
  dispatch({ type: "open-overlay", overlay: { kind: "workspace-plugins", workspaceId } });

/** Every installed plugin that can be turned on or off for a workspace (excluding profile-only plugins). */
export function workspacePluginEntries(installedApps: InstalledApp[], workspaceTabs: Record<string, string>): WorkspacePluginEntry[] {
  const looks = looksOfPlugins();
  const known = conversationPlugins();
  const profileOnly = new Set(known.filter(({ scope }) => scope === "profile").map(({ plugin }) => plugin));
  const byName = new Map<string, WorkspacePluginEntry>();
  const upsert = (plugin: string, title: string, tools: string[] = [], profileScoped = false) => {
    const existing = byName.get(plugin);
    if (existing) {
      byName.set(plugin, {
        ...existing,
        tools: [...new Set([...existing.tools, ...tools])],
        profileScoped: existing.profileScoped || profileScoped,
      });
    } else {
      byName.set(plugin, { plugin, title, tagline: looks[plugin]?.tagline ?? null, tools, profileScoped });
    }
  };
  for (const entry of known) {
    if (entry.scope !== "profile") upsert(entry.plugin, entry.title, entry.tools, entry.scope !== "workspace");
  }
  for (const [plugin, title] of Object.entries(workspaceTabs)) {
    if (!profileOnly.has(plugin)) upsert(plugin, title);
  }
  for (const app of installedApps) {
    if (app.scope !== "profile") upsert(app.name, app.title, [], app.scope === "both");
  }
  return [...byName.values()].toSorted((a, b) => a.title.localeCompare(b.title));
}

function statusLineOf(override: boolean | undefined, chosenOnly: boolean): string {
  const defaultOn = !chosenOnly;
  if (override !== undefined && override !== defaultOn) return override ? words.workspaceOnOverride : words.workspaceOffOverride;
  return chosenOnly ? words.workspacePluginsSummaryChosen : words.workspacePluginsSummaryEvery;
}

/** Per-workspace plugin switches: controls canvas tabs, agent tools, apps and slash commands for this workspace. */
export function WorkspacePluginsDialog({
  workspace,
  profiles,
  installedApps,
  workspaceTabs,
  onClose,
}: {
  workspace: Workspace;
  profiles: Profile[];
  installedApps: InstalledApp[];
  workspaceTabs: Record<string, string>;
  onClose: () => void;
}) {
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [turned, setTurned] = useState<Record<string, boolean>>({});
  const chosenOnly = usePluginsChosenOnly();
  const pluginSettings = usePluginSettings();
  const looks = looksOfPlugins();
  const entries = workspacePluginEntries(installedApps, workspaceTabs);
  const defaultProfile = profiles.find(({ id }) => id === workspace.defaultLaunch.profileId);
  const profileOff = new Set(pluginsOffFor(defaultProfile, pluginSettings));

  useEffect(() => setTurned({}), [workspace.id, workspace.plugins, chosenOnly]);

  const isEnabled = (plugin: string) => (plugin in turned ? turned[plugin]! : pluginEnabledInWorkspace(plugin, workspace, chosenOnly));

  const wanted = query.trim().toLocaleLowerCase();
  const shown =
    wanted === ""
      ? entries
      : entries.filter(({ plugin, title, tagline, tools }) =>
          [plugin, title, tagline ?? "", ...tools].some((text) => text.toLocaleLowerCase().includes(wanted)),
        );
  const onCount = entries.filter(({ plugin }) => isEnabled(plugin)).length;
  const overrideCount = Object.entries({ ...workspace.plugins, ...turned }).filter(([plugin, on]) => on !== !chosenOnly.includes(plugin)).length;

  const toggle = (plugin: string, on: boolean) => {
    if (connection.send({ type: "workspace.set-plugin", workspaceId: workspace.id, plugin, on })) {
      setTurned((current) => ({ ...current, [plugin]: on }));
    }
  };
  const reset = () => {
    if (connection.send({ type: "workspace.reset-plugins", workspaceId: workspace.id })) {
      setTurned({});
    }
  };
  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || query === "") return;
    event.preventDefault();
    event.stopPropagation();
    setQuery("");
  };

  return (
    <Modal label={words.workspacePluginsTitle(workspace.name)} className="workspace-plugins" closesOnEscape onClose={onClose}>
      <header>
        <h2 id={titleId}>{words.workspacePluginsTitle(workspace.name)}</h2>
        <button type="button" className="icon" title={t.shell.close} aria-label={t.shell.close} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="workspace-plugins-body">
        <p className="hint">{words.workspacePluginsIntro}</p>
        {entries.length === 0 ? (
          <p className="hint">{words.workspacePluginsEmpty}</p>
        ) : (
          <>
            <div className="plugins-toolbar">
              <input
                ref={searchRef}
                type="search"
                className="plugins-search"
                aria-label={words.workspacePluginsSearch}
                placeholder={words.workspacePluginsSearch}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={clearOnEscape}
              />
              <span className="plugins-tally">{words.workspacePluginsOnOfAll(onCount, entries.length)}</span>
              {overrideCount > 0 && (
                <button type="button" className="link" onClick={reset}>
                  {words.workspacePluginsReset}
                </button>
              )}
            </div>
            <div className="plugin-rows">
              {shown.length === 0 ? (
                <p className="plugin-hint">{words.workspacePluginsNoMatch(query.trim())}</p>
              ) : (
                shown.map(({ plugin, title, tagline, profileScoped }) => {
                  const on = isEnabled(plugin);
                  const override = plugin in turned ? turned[plugin] : workspace.plugins?.[plugin];
                  const isChosenOnly = chosenOnly.includes(plugin);
                  const offOnProfile = profileScoped && defaultProfile !== undefined && profileOff.has(plugin);
                  const look = looks[plugin];
                  const summary = [tagline, statusLineOf(override, isChosenOnly)].filter(Boolean).join(" · ");
                  return (
                    <section key={plugin} className={`plugin-row${on ? " on" : ""}`} data-workspace-plugin={plugin}>
                      <div className="plugin-row-head">
                        <div className="plugin-row-label">
                          <PluginIcon name={plugin} title={title} icon={look?.icon ?? null} />
                          <span className="plugin-text">
                            <span className="plugin-row-name">
                              <span className="plugin-row-title">{title}</span>
                              {isChosenOnly && <span className="plugin-pill">{words.workspacePluginsChosenBadge}</span>}
                              {on && offOnProfile && <span className="plugin-pill missing">{words.workspacePluginsOffOnProfile(defaultProfile.name)}</span>}
                            </span>
                            <span className="plugin-summary">{summary}</span>
                          </span>
                        </div>
                        <label className="plugin-switch">
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={words.workspacePluginsUseIn(title, workspace.name)}
                            checked={on}
                            onChange={(event) => toggle(plugin, event.target.checked)}
                          />
                          <span className="plugin-switch-track" aria-hidden="true" />
                        </label>
                      </div>
                    </section>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
      <div className="form-actions">
        <button type="button" onClick={onClose}>
          {t.shell.close}
        </button>
      </div>
    </Modal>
  );
}
