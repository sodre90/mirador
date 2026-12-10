import { useRef, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { BarMenu, type BarMenuEntry } from "./BarMenu.tsx";
import { useDragToReorder } from "./drag-to-reorder.ts";
import { t } from "./i18n/index.ts";
import { canOpenItemWindows, openPluginWindow } from "./item-window.ts";
import { looksOfPlugins } from "./plugin-settings.ts";
import { PluginIcon } from "./PluginIcon.tsx";
import type { AppAction } from "./state.ts";
import { moveTool, orderedTools, setToolHidden, setToolsFolded, showAllTools, useToolsPrefs } from "./tools-sidebar.ts";

const INTERACTIVE = "button, a, input, select, [role='menu']";

const openRowOnKey = (open: () => void) => (event: ReactKeyboardEvent) => {
  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  open();
};

/**
 * Collapsible, customizable sidebar section listing workspace-less plugin tools (plugins that export `window`).
 * Click a tool to open it inline in the main pane; drag rows to reorder; use the section menu or row hide button to show/hide tools.
 */
export function ToolsSection({
  pluginWindows,
  selectedToolPlugin,
  dispatch,
}: {
  pluginWindows: Record<string, string>;
  selectedToolPlugin: string | null;
  dispatch: Dispatch<AppAction>;
}) {
  const { folded, order, hidden } = useToolsPrefs();
  const listRef = useRef<HTMLUListElement>(null);
  const allTools = orderedTools(pluginWindows, order);
  const visibleTools = allTools.filter(({ plugin }) => !hidden.has(plugin));
  const hiddenCount = allTools.length - visibleTools.length;

  const drag = useDragToReorder((plugin, beforePlugin) => {
    moveTool(
      allTools.map((tool) => tool.plugin),
      plugin,
      beforePlugin,
    );
  });

  if (allTools.length === 0) return null;

  const words = t.shell.sidebar;
  const looks = looksOfPlugins();
  const canPopOut = canOpenItemWindows();

  const toggleFolded = (event: ReactMouseEvent) => {
    event.stopPropagation();
    setToolsFolded(!folded);
  };

  const toggleFromHeading = (event: ReactMouseEvent) => {
    if ((event.target as Element).closest(INTERACTIVE)) return;
    setToolsFolded(!folded);
  };

  const menuEntries: BarMenuEntry[] = [
    ...allTools.map(({ plugin, title }) => ({
      label: title,
      checked: !hidden.has(plugin),
      onChoose: () => setToolHidden(plugin, !hidden.has(plugin)),
    })),
    ...(hiddenCount > 0 ? [{ label: words.showAllTools, separatorBefore: true, onChoose: () => showAllTools() }] : []),
  ];

  return (
    <section className={folded ? "tools folded" : "tools"} aria-label={words.tools}>
      <header data-sticky-heading onClick={toggleFromHeading}>
        <button
          type="button"
          className="icon workspace-fold"
          aria-expanded={!folded}
          aria-label={folded ? words.unfold(words.tools) : words.fold(words.tools)}
          data-hint={folded ? words.unfold(words.tools) : words.fold(words.tools)}
          onClick={toggleFolded}
        >
          ›
        </button>
        <div className="workspace-heading">
          <div className="workspace-name">{words.tools}</div>
        </div>
        <BarMenu
          className="tools-customize"
          label="⋯"
          buttonName={words.customizeTools}
          menuName={words.customizeTools}
          hint={words.customizeTools}
          entries={menuEntries}
        />
      </header>
      {!folded && (
        <ul ref={listRef}>
          {visibleTools.map(({ plugin, title }, index) => {
            const open = () => dispatch({ type: "select-tool", plugin });
            return (
              <li
                key={plugin}
                data-reorder-id={plugin}
                data-tool-plugin={plugin}
                className={["tool-row", plugin === selectedToolPlugin && "selected", ...drag.classesOf(plugin, index === visibleTools.length - 1)]
                  .filter(Boolean)
                  .join(" ")}
                tabIndex={0}
                onPointerDown={(event) => drag.startDrag(plugin, listRef.current, event)}
                onClick={open}
                onKeyDown={openRowOnKey(open)}
              >
                <PluginIcon name={plugin} title={title} icon={looks[plugin]?.icon} />
                <span className="tool-row-title">{title}</span>
                <span className="tool-row-actions">
                  {canPopOut && (
                    <button
                      type="button"
                      className="icon tool-row-action"
                      aria-label={words.popOutTool(title)}
                      data-hint={words.popOutTool(title)}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        openPluginWindow(plugin);
                      }}
                    >
                      ↗
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon tool-row-action"
                    aria-label={words.hideTool(title)}
                    data-hint={words.hideTool(title)}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      setToolHidden(plugin, true);
                    }}
                  >
                    ×
                  </button>
                </span>
              </li>
            );
          })}
          {visibleTools.length === 0 && (
            <li className="tools-empty">
              <button type="button" className="link" onClick={() => showAllTools()}>
                {words.showAllTools}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
