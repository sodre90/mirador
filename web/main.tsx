import { createRoot } from "react-dom/client";
import { isCanvasWindowRoute } from "../shared/canvas-window.ts";
import { itemWindowRouteOf, pluginWindowRouteOf } from "../shared/item-window.ts";
import { App } from "./App.tsx";
import { CanvasWindow } from "./CanvasWindow.tsx";
import { listenForDesktopCanvasWindow } from "./canvas-window-sync.ts";
import { askDesktopAppForNonce, giveLanguageToDesktopApp, takeDesktopAppFromTheRail } from "./desktop-bridge.ts";
import { giveSpellCheckToDesktopApp } from "./spell-check.ts";
import { closeWhatHasFocusOnCommandW } from "./desktop-close.ts";
import { applyExternalImages, externalImages } from "./external-images.ts";
import { openOutsideLinksInTheBrowser } from "./outside-links.ts";
import { PageErrorBoundary } from "./PageErrorBoundary.tsx";
import { reportUncaughtPageErrors } from "./page-errors.ts";
import { ItemWindow } from "./ItemWindow.tsx";
import { PluginWindow } from "./PluginWindow.tsx";
import { applyFontScale, currentFontScale } from "./font-scale.ts";
import { takeComposerHeightFromTheRail } from "./composer-height.ts";
import { takeMessageBoxFromTheRail } from "./message-box.ts";
import { applyPulses, keepPulsesInStep, storedPulsesOn } from "./pulses.ts";
import { applyShellAppearance, storedShellAppearance } from "./shell-look.ts";
import { applyLanguage } from "./language.ts";
import { applyNestedScroll } from "./nested-scroll.ts";
import { applyTextCursor } from "./text-cursor.ts";
import { applyTheme, giveThemeToDesktopApp, storedTheme, takeThemeFromTheRail } from "./theme.ts";
import { applyTimestampsShown, storedTimestampsShown } from "./timestamps.ts";
import { applyCodeWrap } from "./code-wrap.ts";
import { applyWaitingStyle, storedWaitingStyle } from "./waiting.ts";
import { applyWorkspaceColorStyle } from "./workspace-colors.ts";

reportUncaughtPageErrors();
applyExternalImages(externalImages.get());
applyFontScale(currentFontScale());
applyLanguage();
applyTheme(storedTheme());
takeThemeFromTheRail();
takeMessageBoxFromTheRail();
takeComposerHeightFromTheRail();
applyShellAppearance(storedShellAppearance());
applyTimestampsShown(storedTimestampsShown());
applyCodeWrap();
applyPulses(storedPulsesOn());
keepPulsesInStep();
applyWaitingStyle(storedWaitingStyle());
applyWorkspaceColorStyle();
applyNestedScroll();
applyTextCursor();
askDesktopAppForNonce();
takeDesktopAppFromTheRail();
listenForDesktopCanvasWindow();
giveThemeToDesktopApp();
giveLanguageToDesktopApp();
giveSpellCheckToDesktopApp();
openOutsideLinksInTheBrowser();
closeWhatHasFocusOnCommandW();
function Page() {
  if (isCanvasWindowRoute(location.hash)) return <CanvasWindow />;
  const itemWindowRoute = itemWindowRouteOf(location.hash);
  if (itemWindowRoute) return <ItemWindow route={itemWindowRoute} />;
  const pluginWithWindow = pluginWindowRouteOf(location.hash);
  return pluginWithWindow ? <PluginWindow plugin={pluginWithWindow} /> : <App />;
}

createRoot(document.getElementById("root")!).render(
  <PageErrorBoundary>
    <Page />
  </PageErrorBoundary>,
);
