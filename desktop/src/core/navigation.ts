/** Everything outside the app's own origins is blocked in the window; the page asks the app to open a link in the browser. */
export const navigationRules = (allowedOrigins: string[]) => ["^*", ...allowedOrigins.map((origin) => `${origin}/*`), "about:*"];

export function webUrl(text: unknown) {
  try {
    const url = new URL(String(text));
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function isOnOrigin(text: unknown, origin: string) {
  try {
    return new URL(String(text)).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Electrobun's navigation rules apply to both subframes and top frames, so a window whose rules allow framed origins
 * (canvas assets and other machines' relays) can still navigate its own top frame onto one of them. Any http(s) URL off
 * `appOrigin` must bounce back; `about:` (used while a WebView starts up) is left alone.
 */
export function leftAppOrigin(text: unknown, appOrigin: string) {
  const url = webUrl(text);
  return url !== null && !isOnOrigin(url, appOrigin);
}

/** Tracks whether a desktop window's top frame is on `appOrigin` and coalesces bounce-backs when it drifts off. */
export class MainFrameOriginGuard {
  private onOrigin = true;
  private bouncing = false;

  constructor(private readonly appOrigin: string) {}

  get onAppOrigin() {
    return this.onOrigin;
  }

  /** Records a top-frame navigation URL; returns true when the window should be returned to `appOrigin`. */
  noteTopNavigation(url: unknown) {
    if (isOnOrigin(url, this.appOrigin)) {
      this.onOrigin = true;
      this.bouncing = false;
      return false;
    }
    if (!leftAppOrigin(url, this.appOrigin)) return false;
    this.onOrigin = false;
    if (this.bouncing) return false;
    this.bouncing = true;
    return true;
  }

  resetBounce() {
    this.bouncing = false;
  }
}
