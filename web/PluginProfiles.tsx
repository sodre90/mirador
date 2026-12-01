import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { Profile } from "../shared/model.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { hasOwnSettings, isOn, needsSetup, pluginProfilesSummary, pluginProfilesSummaryText, profilePluginsOf, summaryOf, type PluginRow } from "./plugin-rows.ts";
import { usePluginRows } from "./ProfilePluginsTab.tsx";
import { ProfileDot } from "./ProfileDot.tsx";

const words = t.plugins;
const tabWords = t.profiles.pluginsTab;

const SEARCH_THRESHOLD = 6;

function Chevron() {
  return (
    <svg className="plugin-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function PluginProfileRow({
  row,
  profile,
  profiles,
  turnedTo,
  onTurn,
  onOpenProfile,
}: {
  row: PluginRow;
  profile: Profile;
  profiles: Profile[];
  turnedTo: boolean | undefined;
  onTurn: (on: boolean) => void;
  onOpenProfile: () => void;
}) {
  const summaryId = useId();
  const plugins = profilePluginsOf(profile);
  const on = turnedTo ?? isOn(row, plugins);
  return (
    <li className={`plugin-profile${on ? " on" : ""}`}>
      <ProfileDot profile={profile} />
      <span className="plugin-text">
        <span className="plugin-row-name">
          <span className="plugin-row-title">{profile.name}</span>
          {on && needsSetup(row, plugins) && <span className="plugin-pill missing">{tabWords.needsSetup}</span>}
        </span>
        <span className="plugin-summary" id={summaryId}>
          {summaryOf(row, plugins, profiles)}
        </span>
      </span>
      {hasOwnSettings(row) && (
        <button type="button" aria-label={words.profileSettingsOf(profile.name)} aria-describedby={summaryId} onClick={onOpenProfile}>
          {words.profileSettings}
        </button>
      )}
      {row.switchable && (
        <label className="plugin-switch">
          <input type="checkbox" role="switch" aria-label={words.useIn(row.title, profile.name)} aria-describedby={summaryId} checked={on} onChange={(event) => onTurn(event.target.checked)} />
          <span className="plugin-switch-track" aria-hidden="true" />
        </label>
      )}
    </li>
  );
}

const introOf = (row: PluginRow) => [row.switchable ? words.profilesSwitchIntro : words.profilesHoldIntro, ...(hasOwnSettings(row) ? [words.profilesSettingsIntro] : [])].join(" ");

/** A plugin across every profile, collapsed to a summary row until opened: switches save each profile at once, and bulk actions flip every profile together. */
export function PluginProfiles({ plugin, profiles, onOpenProfile }: { plugin: string; profiles: Profile[]; onOpenProfile: (profileId: string, plugin: string) => void }) {
  const headingId = useId();
  const summaryId = useId();
  const bodyId = useId();
  const row = usePluginRows().find((each) => each.plugin === plugin);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [turned, setTurned] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setOpen(false);
    setQuery("");
    setTurned({});
  }, [plugin]);
  useEffect(() => setTurned({}), [profiles]);
  if (!row || profiles.length === 0) return null;

  const { total, on, needingSetup } = pluginProfilesSummary(row, profiles, turned);
  const wanted = query.trim().toLocaleLowerCase();
  const shown = wanted === "" ? profiles : profiles.filter((profile) => profile.name.toLocaleLowerCase().includes(wanted));
  const showSearch = profiles.length >= SEARCH_THRESHOLD;
  const showBulk = row.switchable && total > 1;

  const turnOne = (profileId: string, turnedOn: boolean) => {
    if (connection.send({ type: "profile.turn-plugin", profileId, plugin: row.plugin, on: turnedOn })) {
      setTurned((current) => ({ ...current, [profileId]: turnedOn }));
    }
  };
  const turnAll = (turnedOn: boolean) => {
    const next: Record<string, boolean> = {};
    for (const profile of profiles) {
      const current = profile.id in turned ? turned[profile.id]! : isOn(row, profilePluginsOf(profile));
      if (current === turnedOn) continue;
      if (connection.send({ type: "profile.turn-plugin", profileId: profile.id, plugin: row.plugin, on: turnedOn })) {
        next[profile.id] = turnedOn;
      }
    }
    if (Object.keys(next).length > 0) setTurned((current) => ({ ...current, ...next }));
  };
  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || query === "") return;
    event.stopPropagation();
    setQuery("");
  };

  return (
    <section className="plugin-profiles" aria-labelledby={headingId}>
      <button type="button" className="plugin-profiles-toggle" aria-labelledby={headingId} aria-describedby={summaryId} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((was) => !was)}>
        <span className="plugin-text">
          <span className="plugin-row-name">
            <span className="plugin-row-title" id={headingId}>
              {words.profilesHeading}
            </span>
            {needingSetup > 0 && <span className="plugin-pill missing">{tabWords.needSetupCount(needingSetup)}</span>}
          </span>
          <span className="plugin-summary" id={summaryId}>
            {pluginProfilesSummaryText(row, on, total)}
          </span>
        </span>
        <Chevron />
      </button>
      <div className="plugin-profiles-body" id={bodyId} hidden={!open}>
        <p className="hint">{introOf(row)}</p>
        {(showSearch || showBulk) && (
          <div className="plugin-profiles-toolbar">
            {showSearch && (
              <input
                type="search"
                className="plugin-profiles-search"
                aria-label={words.searchProfiles}
                placeholder={words.searchProfiles}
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
            {shown.map((profile) => (
              <PluginProfileRow
                key={profile.id}
                row={row}
                profile={profile}
                profiles={profiles}
                turnedTo={turned[profile.id]}
                onTurn={(turnedOn) => turnOne(profile.id, turnedOn)}
                onOpenProfile={() => onOpenProfile(profile.id, plugin)}
              />
            ))}
          </ul>
        ) : (
          <p className="hint">{words.noMatchingProfile(query.trim())}</p>
        )}
      </div>
    </section>
  );
}
