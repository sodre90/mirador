import "../../web/styles.css";
import "./try.css";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { LANGUAGES, languageNames, type Language } from "../../shared/i18n/languages.ts";
import { App } from "../../web/App.tsx";
import { connection } from "../../web/connection.ts";
import { applyExternalImages, externalImages } from "../../web/external-images.ts";
import { applyFontScale, currentFontScale } from "../../web/font-scale.ts";
import { applyLanguage } from "../../web/language.ts";
import { PageErrorBoundary } from "../../web/PageErrorBoundary.tsx";
import { applyPulses, storedPulsesOn } from "../../web/pulses.ts";
import { applyShellAppearance, storedShellAppearance } from "../../web/shell-look.ts";
import { startSideChat } from "../../web/side-chats.ts";
import { applyTextCursor } from "../../web/text-cursor.ts";
import { applyTheme, storedTheme, useShownTheme } from "../../web/theme.ts";
import { applyTimestampsShown, storedTimestampsShown } from "../../web/timestamps.ts";
import { applyWaitingStyle, storedWaitingStyle } from "../../web/waiting.ts";
import { applyWorkspaceColorStyle } from "../../web/workspace-colors.ts";
import { terminalWallFor } from "./diagrams.ts";
import { createMockHost, SCENARIO_CONVERSATION_IDS, scenarioForConversation } from "./mock-host.ts";
import type { ScenarioId, TryCopy } from "./types.ts";

interface DemoBootstrap {
  language: Language;
  homeHref: string;
  installHref: string;
  iconSrc: string;
  assetsOrigin: string;
  languageLinks: Record<Language, string>;
  copy: TryCopy;
}

const SCENARIO_ORDER: ScenarioId[] = ["ask", "show", "delegate", "review", "checklist", "plugins"];

const bootstrap = (globalThis as unknown as { __MIRADOR_DEMO__: DemoBootstrap }).__MIRADOR_DEMO__;

/** Resolve assetsOrigin relative to the page so both root deployments and /mirador/ GitHub Pages subpaths work. */
const resolvedAssetsOrigin = new URL(bootstrap.assetsOrigin, location.href).href.replace(/\/$/, "");

// Initialize Mirador's standard UI preferences before mounting the real App.
applyExternalImages(externalImages.get());
applyFontScale(currentFontScale());
applyLanguage();
applyTheme(storedTheme() === "light" && !localStorage.getItem("mirador-theme") ? "dark" : storedTheme());
applyShellAppearance(storedShellAppearance());
applyTimestampsShown(storedTimestampsShown());
applyPulses(storedPulsesOn());
applyWaitingStyle(storedWaitingStyle());
applyWorkspaceColorStyle();
applyTextCursor();

if (!location.hash || location.hash === "#") {
  location.replace(`#/c/${SCENARIO_CONVERSATION_IDS.ask}`);
}

const mockHost = createMockHost(bootstrap.copy, resolvedAssetsOrigin);
connection.useTransport(mockHost.transport);

function conversationIdFromHash(hash: string): string | null {
  return hash.match(/^#\/c\/(.+)$/)?.[1] ?? null;
}

function Playground() {
  const { copy } = bootstrap;
  const [viewMode, setViewMode] = useState<"mirador" | "terminal">("mirador");
  const [scenario, setScenario] = useState<ScenarioId>(() => scenarioForConversation(conversationIdFromHash(location.hash)));
  const shownTheme = useShownTheme();

  useEffect(() => {
    const sync = () => setScenario(scenarioForConversation(conversationIdFromHash(location.hash)));
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const selectScenario = (next: ScenarioId) => {
    setScenario(next);
    location.hash = `#/c/${SCENARIO_CONVERSATION_IDS[next]}`;
  };

  const toggleTheme = () => {
    const next = shownTheme === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      localStorage.setItem("mirador-theme", next);
    } catch {}
  };

  const resetDemo = () => {
    mockHost.reset();
    setViewMode("mirador");
    selectScenario("ask");
  };

  const runScenarioQuickAction = () => {
    if (scenario === "delegate") {
      connection.send({
        type: "conversation.prompt",
        conversationId: SCENARIO_CONVERSATION_IDS.delegate,
        text: copy.delegate.runAgainPrompt,
        imageIds: [],
      });
    } else if (scenario === "checklist") {
      startSideChat(SCENARIO_CONVERSATION_IDS.checklist, copy.checklist.sideChatQuestion);
    }
  };

  const terminalText = useMemo(() => terminalWallFor(scenario, copy), [scenario, copy]);

  return (
    <div className="demo-shell">
      <header className="demo-bar" aria-label="Mirador interactive demo">
        <a className="demo-brand" href={bootstrap.homeHref}>
          <img src={bootstrap.iconSrc} alt="" width={20} height={20} />
          Mirador
        </a>
        <span className="demo-badge">{copy.bar.badge}</span>

        <nav className="demo-scenarios" aria-label={copy.bar.scenariosLabel}>
          {SCENARIO_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className={`demo-pill${scenario === id ? " active" : ""}`}
              aria-current={scenario === id ? "page" : undefined}
              onClick={() => selectScenario(id)}
            >
              {copy.scenarios[id].pill}
            </button>
          ))}
        </nav>

        <div className="demo-controls">
          <div className="demo-segment" role="group" aria-label="View mode">
            <button type="button" className={viewMode === "mirador" ? "active" : ""} onClick={() => setViewMode("mirador")}>
              {copy.bar.modeMirador}
            </button>
            <button type="button" className={viewMode === "terminal" ? "active" : ""} onClick={() => setViewMode("terminal")}>
              {copy.bar.modeTerminal}
            </button>
          </div>

          <button type="button" className="demo-action" onClick={toggleTheme} title={shownTheme === "dark" ? copy.bar.themeLight : copy.bar.themeDark}>
            {shownTheme === "dark" ? "☀" : "☾"}
          </button>

          <button type="button" className="demo-action" onClick={resetDemo}>
            {copy.bar.reset}
          </button>

          <select
            className="demo-lang"
            aria-label="Language"
            value={bootstrap.language}
            onChange={(ev) => {
              const lang = ev.target.value as Language;
              try {
                localStorage.setItem("mirador-site-language", lang);
              } catch {}
              location.href = bootstrap.languageLinks[lang] + location.hash;
            }}
          >
            {LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {languageNames[lang]}
              </option>
            ))}
          </select>

          <a className="demo-action primary" href={bootstrap.installHref}>
            {copy.bar.install}
          </a>
        </div>
      </header>

      <div className="demo-hint">
        <span className="demo-hint-text">{copy.bar.hint[scenario]}</span>
        {scenario === "delegate" && (
          <button type="button" className="demo-hint-btn" onClick={runScenarioQuickAction}>
            {copy.delegate.runAgainPrompt}
          </button>
        )}
        {scenario === "checklist" && (
          <button type="button" className="demo-hint-btn" onClick={runScenarioQuickAction}>
            /btw · {copy.checklist.sideChatQuestion}
          </button>
        )}
      </div>

      <div className="demo-stage">
        <PageErrorBoundary>
          <App />
        </PageErrorBoundary>

        {viewMode === "terminal" && (
          <section className="demo-terminal-wrap" aria-label={copy.bar.modeTerminal}>
            <div className="demo-terminal-head">
              <div>
                <p className="eyebrow">{copy.terminal.eyebrow}</p>
                <h2>{copy.terminal.title}</h2>
                <p>{copy.terminal.body}</p>
              </div>
              <button type="button" className="demo-action primary" onClick={() => setViewMode("mirador")}>
                {copy.terminal.switchBack}
              </button>
            </div>
            <div className="demo-terminal-window">
              <div className="demo-terminal-chrome">
                <span className="demo-terminal-dot" />
                <span className="demo-terminal-dot" />
                <span className="demo-terminal-dot" />
                <span>zsh — claude — 112×36</span>
              </div>
              <pre className="demo-terminal-pre">{terminalText}</pre>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Playground />);
