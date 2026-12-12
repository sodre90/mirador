import Electrobun, { type BrowserWindow } from "electrobun/main";
import { MainFrameOriginGuard } from "../core/navigation.ts";

interface NavigationEvent {
  data?: { detail?: unknown };
}

const MAIN_FRAME_EVENTS = ["did-commit-navigation", "did-navigate"] as const;

export interface WindowOriginGuard {
  readonly onAppOrigin: boolean;
  dispose(): void;
}

/**
 * Watches a desktop window's top-frame navigations and returns it to `appOrigin` whenever it drifts onto another
 * allowed origin (such as a machine's relay or the canvas server), while blocking page messages until it is back.
 */
export function guardWindowOrigin(window: BrowserWindow, appOrigin: string, returnUrl: () => Promise<string> | string): WindowOriginGuard {
  const guard = new MainFrameOriginGuard(appOrigin);
  let closed = false;
  const onNavigation = (event: unknown) => {
    if (closed) return;
    const url = (event as NavigationEvent).data?.detail;
    if (!guard.noteTopNavigation(url)) return;
    void Promise.resolve()
      .then(() => returnUrl())
      .then((target) => {
        if (!closed) window.webview.loadURL(target);
      })
      .catch(() => guard.resetBounce());
  };
  const eventNames = MAIN_FRAME_EVENTS.map((name) => `${name}-${window.webview.id}`);
  for (const name of eventNames) Electrobun.events.on(name, onNavigation);
  return {
    get onAppOrigin() {
      return guard.onAppOrigin;
    },
    dispose() {
      closed = true;
      for (const name of eventNames) Electrobun.events.off(name, onNavigation);
    },
  };
}
