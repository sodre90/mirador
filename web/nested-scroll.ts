/**
 * WebKit promotes every overflowing nested scroller inside a scrolling timeline to a composited layer with a
 * non-volatile IOSurface that stays pinned off-screen. Marking the root lets the stylesheet keep nested timeline
 * blocks `overflow: hidden` until pointed at or focused on pointer devices, preserving scroll position while letting
 * WebKit release their backing stores once the pointer leaves.
 */
export function isWebKitEngine(userAgent: string) {
  return /AppleWebKit\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|CriOS\/|FxiOS\/|Android/.test(userAgent);
}

export function applyNestedScroll(userAgent = navigator.userAgent, root: Pick<HTMLElement, "dataset"> = document.documentElement) {
  if (isWebKitEngine(userAgent)) root.dataset.nestedScroll = "on-hover";
}
