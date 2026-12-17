import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useClosesWhileFocused } from "./desktop-close.ts";
import { t } from "./i18n/index.ts";

const DISARM_AFTER_MS = 4_000;

type ArmedBy = "click" | "request";

/**
 * A destructive button that asks again in place: the first click arms it, a second click within a few
 * seconds acts. Used instead of confirm(), which the desktop app's web view does not reliably show.
 * While it asks with the focus, ⌘W in the desktop app stays with it rather than closing the window.
 */
export function ConfirmButton({
  className,
  role,
  label,
  hint,
  armedText,
  armedHint,
  onConfirm,
  armRequest,
  confirmsOnCloseKey = false,
  onArmedChange,
  shortcut,
  children,
}: {
  className: string;
  role?: "menuitem";
  label: string;
  hint?: string;
  armedText: ReactNode;
  armedHint: string;
  onConfirm: () => void;
  /**
   * Each new request arms it and gives it the focus, so Enter confirms, e.g. after ⌘W met a terminal running a command.
   * Esc, or waiting, gives the focus back.
   */
  armRequest?: object | null;
  /** ⌘W raised the request, so ⌘W again confirms it, as a second click does. */
  confirmsOnCloseKey?: boolean;
  onArmedChange?: (armed: boolean) => void;
  /** The key that does what a first click does, shown with its hint until it asks. */
  shortcut?: string;
  children: ReactNode;
}) {
  const [armedBy, setArmedByState] = useState<ArmedBy | null>(null);
  const armedByNow = useRef<ArmedBy | null>(null);
  const armed = armedBy !== null;
  const setArmedBy = (next: ArmedBy | null) => {
    armedByNow.current = next;
    setArmedByState(next);
    onArmedChange?.(next !== null);
  };
  const button = useRef<HTMLButtonElement>(null);
  const focusBeforeRequest = useRef<HTMLElement | null>(null);
  const hasFocus = () => document.activeElement === button.current;

  const confirm = () => {
    setArmedBy(null);
    onConfirm();
  };
  /** macOS WebKit leaves a clicked button unfocused, where Esc and Enter would never reach it. */
  const armByClick = () => {
    setArmedBy("click");
    if (!hasFocus()) button.current?.focus({ preventScroll: true });
  };
  const cancel = () => {
    const givesFocusBack = armedBy === "request" && hasFocus();
    setArmedBy(null);
    if (givesFocusBack && focusBeforeRequest.current?.isConnected) focusBeforeRequest.current.focus();
  };

  useEffect(() => {
    if (!armRequest) return;
    if (!hasFocus()) focusBeforeRequest.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setArmedBy("request");
    button.current?.focus();
  }, [armRequest]);

  /** Taken away while it asks for a request, as when what it asks about ended, it gives the focus back rather than leave it nowhere. */
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (armedByNow.current === "request" && document.activeElement === node && focusBeforeRequest.current?.isConnected) focusBeforeRequest.current.focus();
    };
  }, []);

  useEffect(() => {
    if (!armed) return;
    const disarm = setTimeout(cancel, DISARM_AFTER_MS);
    return () => clearTimeout(disarm);
  }, [armedBy]);

  useClosesWhileFocused(() => {
    if (!armed || !hasFocus()) return false;
    if (armedBy === "request" && confirmsOnCloseKey) confirm();
    return true;
  });

  return (
    <button
      ref={button}
      type="button"
      role={role}
      className={armed ? `${className} armed` : className}
      aria-label={armed ? t.shell.confirmLabel(label) : label}
      data-hint={armed ? armedHint : hint}
      data-shortcut={armed ? undefined : shortcut}
      onClick={(event) => {
        event.stopPropagation();
        if (armed) confirm();
        else armByClick();
      }}
      // WebKit blurs a focused button on mousedown, before the click lands, which would disarm it first. Keep the
      // focus it already holds; a button not yet focused still takes it on click, as the terminal's ⌘W flow needs.
      onMouseDown={(event) => {
        if (hasFocus()) event.preventDefault();
      }}
      onBlur={() => setArmedBy(null)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !armed) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      {armed ? armedText : children}
    </button>
  );
}
