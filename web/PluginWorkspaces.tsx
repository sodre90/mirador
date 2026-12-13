import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { pluginEnabledInWorkspace, type WorkspacePluginDefault } from "../shared/apps.ts";
import type { Workspace } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { usePluginsChosenOnly } from "./plugin-settings.ts";

const words = t.plugins;
const SEARCH_THRESHOLD = 6;

function Chevron() {
  return (
    <svg className="plugin-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function summaryText(defaultMode: WorkspacePluginDefault, on: number, total: number) {
  if (defaultMode === "chosen") {
    return on === 0 ? words.workspacesChosenNone(total) : words.workspacesChosenSome(on, total);
  }
  return on === total ? words.workspacesEveryAll(total) : words.workspacesEverySome(on, total);
}

/** A plugin across every workspace, with its global default ("Every workspace" vs "Chosen workspaces only") and per-workspace switches. */
export function PluginWorkspaces({ plugin, title, workspaces }: { plugin: string; title: string; workspaces: Workspace[] }) {
  const headingId = useId();
  const summaryId = useId();
  const bodyId = useId();
  const defaultId = useId();
  const chosenOnly = usePluginsChosenOnly();
  const ownWorkspaces = workspaces.filter(({ forBroughtAgents }) => !forBroughtAgents);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [turned, setTurned] = useState<Record<string, boolean>>({});
  const [pendingDefault, setPendingDefault] = useState<WorkspacePluginDefault | null>(null);

  useEffect(() => {
    setOpen(false);
    setQuery("");
    setTurned({});
    setPendingDefault(null);
  }, [plugin]);

  useEffect(() => setTurned({}), [workspaces, chosenOnly]);
  useEffect(() => setPendingDefault(null), [chosenOnly]);

  const savedDefault: WorkspacePluginDefault = chosenOnly.includes(plugin) ? "chosen" : "every";
  const defaultMode = pendingDefault ?? savedDefault;
  const effectiveChosenOnly = defaultMode === "chosen" ? [...new Set([...chosenOnly, plugin])] : chosenOnly.filter((name) => name !== plugin);

  const isEnabled = (workspace: Workspace) => (workspace.id in turned ? turned[workspace.id]! : pluginEnabledInWorkspace(plugin, workspace, effectiveChosenOnly));
  const total = ownWorkspaces.length;
  const on = ownWorkspaces.filter(isEnabled).length;
  const wanted = query.trim().toLocaleLowerCase();
  const shown = wanted === "" ? ownWorkspaces : ownWorkspaces.filter((workspace) => workspace.name.toLocaleLowerCase().includes(wanted));
  const showSearch = ownWorkspaces.length >= SEARCH_THRESHOLD;
  const showBulk = total > 1;

  const setDefault = (nextMode: WorkspacePluginDefault) => {
    if (nextMode === defaultMode) return;
    setPendingDefault(nextMode);
    connection.send({ type: "plugins.set-workspace-default", plugin, defaultMode: nextMode });
  };

  const turnOne = (workspaceId: string, turnedOn: boolean) => {
    if (connection.send({ type: "workspace.set-plugin", workspaceId, plugin, on: turnedOn })) {
      setTurned((current) => ({ ...current, [workspaceId]: turnedOn }));
    }
  };

  const turnAll = (turnedOn: boolean) => {
    const next: Record<string, boolean> = {};
    for (const workspace of ownWorkspaces) {
      if (isEnabled(workspace) === turnedOn) continue;
      if (connection.send({ type: "workspace.set-plugin", workspaceId: workspace.id, plugin, on: turnedOn })) {
        next[workspace.id] = turnedOn;
      }
    }
    if (Object.keys(next).length > 0) setTurned((current) => ({ ...current, ...next }));
  };

  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || query === "") return;
    event.preventDefault();
    event.stopPropagation();
    setQuery("");
  };

  return (
    <section className="plugin-profiles plugin-workspaces" aria-labelledby={headingId} data-plugin-workspaces={plugin}>
      <button type="button" className="plugin-profiles-toggle" aria-labelledby={headingId} aria-describedby={summaryId} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((was) => !was)}>
        <span className="plugin-text">
          <span className="plugin-row-name">
            <span className="plugin-row-title" id={headingId}>
              {words.workspacesHeading}
            </span>
          </span>
          <span className="plugin-summary" id={summaryId}>
            {total === 0 ? (defaultMode === "chosen" ? words.workspaceDefaultChosen : words.workspaceDefaultEvery) : summaryText(defaultMode, on, total)}
          </span>
        </span>
        <Chevron />
      </button>
      <div className="plugin-profiles-body" id={bodyId} hidden={!open}>
        <div className="plugin-workspace-default">
          <label className="plugin-field-label" htmlFor={defaultId}>
            {words.workspaceDefaultLabel}
          </label>
          <select id={defaultId} value={defaultMode} onChange={(event) => setDefault(event.target.value as WorkspacePluginDefault)}>
            <option value="every">{words.workspaceDefaultEvery}</option>
            <option value="chosen">{words.workspaceDefaultChosen}</option>
          </select>
          <p className="hint">{defaultMode === "chosen" ? words.workspaceDefaultChosenHint : words.workspaceDefaultEveryHint}</p>
        </div>
        {ownWorkspaces.length > 0 && (
          <>
            <p className="hint">{words.workspacesSwitchIntro}</p>
            {(showSearch || showBulk) && (
              <div className="plugin-profiles-toolbar">
                {showSearch && (
                  <input
                    type="search"
                    className="plugin-profiles-search"
                    aria-label={words.searchWorkspaces}
                    placeholder={words.searchWorkspaces}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={clearOnEscape}
                  />
                )}
                {showBulk && (
                  <span className="plugin-profiles-bulk">
                    {on < total && (
                      <button type="button" onClick={() => turnAll(true)}>
                        {words.turnOnForAll}
                      </button>
                    )}
                    {on > 0 && (
                      <button type="button" onClick={() => turnAll(false)}>
                        {words.turnOffForAll}
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}
            {shown.length > 0 ? (
              <ul>
                {shown.map((workspace) => {
                  const enabled = isEnabled(workspace);
                  const defaultOn = defaultMode === "every";
                  const rawOverride = workspace.id in turned ? turned[workspace.id] : workspace.plugins?.[plugin];
                  const override = rawOverride === undefined || rawOverride === defaultOn ? undefined : rawOverride;
                  const stateLabel =
                    override === true
                      ? words.workspaceOnOverride
                      : override === false
                        ? words.workspaceOffOverride
                        : enabled
                          ? words.workspaceOnDefault
                          : words.workspaceOffDefault;
                  return (
                    <li key={workspace.id} className={`plugin-profile${enabled ? " on" : ""}`} data-workspace-id={workspace.id}>
                      <span className="plugin-text">
                        <span className="plugin-row-name">
                          <span className="plugin-row-title">{workspace.name}</span>
                        </span>
                        <span className="plugin-summary">{stateLabel}</span>
                      </span>
                      <label className="plugin-switch">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={words.workspacePluginsUseIn(title, workspace.name)}
                          checked={enabled}
                          onChange={(event) => turnOne(workspace.id, event.target.checked)}
                        />
                        <span className="plugin-switch-track" aria-hidden="true" />
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="hint">{words.noMatchingWorkspace(query.trim())}</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
