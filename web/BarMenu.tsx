import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

const POPOVER_GAP = 6;
const WINDOW_EDGE = 8;

/** Fixed, so the pane's bar doesn't clip what opens under its button. */
export function placedBelow(element: HTMLElement): CSSProperties {
  const { bottom, right } = element.getBoundingClientRect();
  return { top: bottom + POPOVER_GAP, right: window.innerWidth - right };
}

/** Like placedBelow, lined up with the button's left edge in the window's left half, where a wide popover has room. */
export function placedBelowOnItsSide(element: HTMLElement): CSSProperties {
  const { bottom, left } = element.getBoundingClientRect();
  return left < window.innerWidth / 2 ? { top: bottom + POPOVER_GAP, left } : placedBelow(element);
}

/** How far to move a box sideways to have it inside the window, clear of its edges; its left edge first, where it can't be. */
export const shiftIntoWindow = ({ left, right }: { left: number; right: number }, windowWidth: number) =>
  Math.max(WINDOW_EDGE - left, Math.min(windowWidth - WINDOW_EDGE - right, 0));

/** Moves a fixed popover sideways once it is laid out, and again whenever it grows, so it stays in the window however wide it turns out. */
export function useKeptInWindow(popover: RefObject<HTMLElement | null>, placement: CSSProperties | null) {
  useLayoutEffect(() => {
    const element = popover.current;
    if (!element) return;
    const keepInWindow = () => {
      element.style.translate = "";
      element.style.translate = `${shiftIntoWindow(element.getBoundingClientRect(), window.innerWidth)}px 0`;
    };
    keepInWindow();
    const observer = new ResizeObserver(keepInWindow);
    observer.observe(element);
    return () => observer.disconnect();
  }, [placement]);
}

/** Fixed, for what opens from the bottom of the window: lined up with the element's left edge in the window's left half, else its right edge. */
export function placedAbove(element: HTMLElement): CSSProperties {
  const { top, left, right } = element.getBoundingClientRect();
  const bottom = window.innerHeight - top + POPOVER_GAP;
  return left < window.innerWidth / 2 ? { bottom, left } : { bottom, right: window.innerWidth - right };
}

export interface BoxRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Fixed top/left for a popover of `size` beside `anchor`: opens below unless there is more room above and not enough below, staying clear of the window edges. */
export function placeBoxNearAnchor(
  anchor: BoxRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const spaceBelow = viewport.height - anchor.bottom - POPOVER_GAP - WINDOW_EDGE;
  const spaceAbove = anchor.top - POPOVER_GAP - WINDOW_EDGE;
  const openAbove = size.height > spaceBelow && spaceAbove > spaceBelow;
  const rawTop = openAbove ? anchor.top - POPOVER_GAP - size.height : anchor.bottom + POPOVER_GAP;
  const maxTop = Math.max(WINDOW_EDGE, viewport.height - WINDOW_EDGE - size.height);
  const top = Math.max(WINDOW_EDGE, Math.min(rawTop, maxTop));
  const rawLeft = anchor.left < viewport.width / 2 ? anchor.left : anchor.right - size.width;
  const maxLeft = Math.max(WINDOW_EDGE, viewport.width - WINDOW_EDGE - size.width);
  const left = Math.max(WINDOW_EDGE, Math.min(rawLeft, maxLeft));
  return { top, left };
}

/** Keeps a fixed popover placed beside `anchor` inside the window as it mounts, resizes, or scrolls with a parent pane. */
export function usePlacedNearAnchor(popover: RefObject<HTMLElement | null>, anchor: HTMLElement | null) {
  useLayoutEffect(() => {
    const element = popover.current;
    if (!element || !anchor) return;
    const place = () => {
      if (!anchor.isConnected) return;
      const { width, height } = element.getBoundingClientRect();
      const { top, left } = placeBoxNearAnchor(anchor.getBoundingClientRect(), { width, height }, { width: window.innerWidth, height: window.innerHeight });
      element.style.top = `${top}px`;
      element.style.left = `${left}px`;
    };
    const onScroll = (event: Event) => {
      if (!element.contains(event.target as Node)) place();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [popover, anchor]);
}

/** Closes what is open on Escape, or on a press anywhere outside the elements. */
export function useClosing(open: boolean, inside: RefObject<HTMLElement | null> | RefObject<HTMLElement | null>[], close: () => void) {
  useEffect(() => {
    if (!open) return;
    const insides = Array.isArray(inside) ? inside : [inside];
    const closeWhenOutside = (event: PointerEvent) => insides.some(({ current }) => current?.contains(event.target as Node)) || close();
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && close();
    document.addEventListener("pointerdown", closeWhenOutside);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeWhenOutside);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", close);
    };
  }, [open]);
}

export interface BarMenuEntry {
  label: string;
  /** Gets the menu's button, for what the entry opens to sit under it. */
  onChoose: (opener: HTMLElement) => void;
  disabled?: boolean;
  /** For an entry that turns something on or off: whether it is on. */
  checked?: boolean;
  separatorBefore?: boolean;
  /** The keys that do the same, shown at the entry's end. */
  shortcut?: string;
}

/** A button in a pane's bar that opens a menu under it. */
export function BarMenu({
  className,
  label,
  buttonName,
  menuName,
  hint,
  entries,
  flashing = false,
  align = "right",
}: {
  className: string;
  label: string;
  /** For a button whose label is a symbol. */
  buttonName?: string;
  menuName: string;
  hint: string;
  entries: BarMenuEntry[];
  /** Flashes the button, as for the agent's change to what the menu holds. */
  flashing?: boolean;
  align?: "right" | "side";
}) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const open = placement !== null;
  useClosing(open, root, () => setPlacement(null));
  const choose = (entry: BarMenuEntry) => {
    setPlacement(null);
    entry.onChoose(button.current!);
  };
  return (
    <div className={`bar-menu ${className}`} ref={root}>
      <button
        ref={button}
        type="button"
        className={["bar-menu-toggle", open && "on", flashing && "agent-edited"].filter(Boolean).join(" ")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={buttonName}
        data-hint={hint}
        onClick={(event) => setPlacement(open ? null : (align === "side" ? placedBelowOnItsSide : placedBelow)(event.currentTarget))}
      >
        {label}
      </button>
      {open && (
        <ul role="menu" aria-label={menuName} style={placement}>
          {entries.map((entry, index) => (
            <Fragment key={entry.label}>
              {entry.separatorBefore && index > 0 && <li role="separator" />}
              <li role="none">
                <button
                  type="button"
                  role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                  aria-checked={entry.checked}
                  disabled={entry.disabled}
                  onClick={() => choose(entry)}
                >
                  {entry.label}
                  {entry.shortcut && <kbd aria-hidden="true">{entry.shortcut}</kbd>}
                </button>
              </li>
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}
