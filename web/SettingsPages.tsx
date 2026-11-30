import type { KeyboardEvent } from "react";

const verticalSteps: Partial<Record<string, 1 | -1>> = { ArrowDown: 1, ArrowUp: -1 };
const horizontalSteps: Partial<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowLeft: -1 };

export interface SettingsPageBadge {
  tone: "warn" | "danger";
  count?: number;
  label: string;
}

/** Which page each shows, for the panel beside the list: the list's tabs name it, and it names them. */
export const settingsPanel = (page: string, idPrefix = "settings") =>
  ({ role: "tabpanel", id: `${idPrefix}-page`, "aria-labelledby": `${idPrefix}-tab-${page}` }) as const;

/**
 * The pages of a settings dialog. Arrow keys move between them, as in a list of tabs. No page is chosen while the
 * dialog shows something else, such as what a search found.
 */
export function SettingsPageList<Page extends string>({
  pages,
  labels,
  label,
  page,
  onChoose,
  badges,
  orientation = "vertical",
  idPrefix = "settings",
  className,
}: {
  pages: readonly Page[];
  labels: Record<Page, string>;
  label: string;
  page: Page | null;
  onChoose: (page: Page) => void;
  badges?: Partial<Record<Page, SettingsPageBadge>>;
  orientation?: "vertical" | "horizontal";
  idPrefix?: string;
  className?: string;
}) {
  const pageSteps = orientation === "horizontal" ? horizontalSteps : verticalSteps;
  const chooseWithArrows = (event: KeyboardEvent<HTMLElement>) => {
    const step = pageSteps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = page === null ? pages[0]! : pages[(pages.indexOf(page) + step + pages.length) % pages.length]!;
    onChoose(next);
    event.currentTarget.querySelector<HTMLElement>(`#${idPrefix}-tab-${next}`)?.focus();
  };
  const reachedByTab = page ?? pages[0];
  const navClass = ["settings-pages", orientation === "horizontal" ? "horizontal" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <nav className={navClass} role="tablist" aria-orientation={orientation} aria-label={label} onKeyDown={chooseWithArrows}>
      {pages.map((id) => {
        const badge = badges?.[id];
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${id}`}
            aria-selected={id === page}
            aria-controls={`${idPrefix}-page`}
            aria-description={badge?.label}
            data-hint={badge?.label}
            data-badge={badge?.tone}
            tabIndex={id === reachedByTab ? 0 : -1}
            onClick={() => onChoose(id)}
          >
            <span className="settings-tab-label">{labels[id]}</span>
            {badge && (
              <span className={`settings-tab-badge ${badge.tone}${badge.count === undefined ? " dot" : ""}`} aria-hidden="true">
                {badge.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
