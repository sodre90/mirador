export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ClipRect {
  box: Box;
  clipX: boolean;
  clipY: boolean;
}

export interface Size {
  width: number;
  height: number;
}

const TOOLBAR_GAP = 8;
const VIEWPORT_EDGE = 8;

/** The part of the timeline that stays visible through every clipping ancestor around the selection. */
export function clippedView(timeline: Box, clips: ClipRect[]): Box {
  let { top, bottom, left, right } = timeline;
  for (const { box, clipX, clipY } of clips) {
    if (clipY) {
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    if (clipX) {
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
    }
  }
  return { top, bottom, left, right };
}

/** The part of a selection that shows inside its clipped view, or null once none of it does. */
export function visibleBox(selection: Box, view: Box): Box | null {
  const top = Math.max(selection.top, view.top);
  const bottom = Math.min(selection.bottom, view.bottom);
  const left = Math.max(selection.left, view.left);
  const right = Math.min(selection.right, view.right);
  if (top >= bottom || left >= right) return null;
  return { top, bottom, left, right };
}

/**
 * Places the selection toolbar centered above the visible selection, flipping below when placing it above would overlap
 * the header above the timeline, and clamping horizontally so it stays inside the timeline (or viewport).
 */
export function placeSelectionToolbar(visible: Box, timeline: Box, toolbar: Size, viewport: Size): { top: number; left: number } {
  const topBound = Math.max(timeline.top, VIEWPORT_EDGE);
  const bottomBound = Math.min(timeline.bottom, viewport.height - VIEWPORT_EDGE);
  const above = visible.top - TOOLBAR_GAP - toolbar.height;
  const below = visible.bottom + TOOLBAR_GAP;
  let top: number;
  if (above >= topBound) {
    top = above;
  } else if (below + toolbar.height <= bottomBound) {
    top = below;
  } else {
    top = Math.max(topBound, Math.min(topBound + TOOLBAR_GAP, bottomBound - toolbar.height));
  }

  const centered = (visible.left + visible.right - toolbar.width) / 2;
  const roomLeft = Math.max(VIEWPORT_EDGE, timeline.left + VIEWPORT_EDGE);
  const roomRight = Math.min(viewport.width - VIEWPORT_EDGE, timeline.right - VIEWPORT_EDGE);
  const [minLeft, maxLeft] =
    roomRight - roomLeft >= toolbar.width ? [roomLeft, roomRight - toolbar.width] : [VIEWPORT_EDGE, Math.max(VIEWPORT_EDGE, viewport.width - toolbar.width - VIEWPORT_EDGE)];
  const left = Math.max(minLeft, Math.min(centered, maxLeft));

  return { top, left };
}
