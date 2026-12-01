import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { setComposerHeight } from "./composer-height.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";

const MIN_COMPOSER_HEIGHT = 40;
const MAX_COMPOSER_SHARE_OF_PANE = 0.7;
const COMPOSER_KEYBOARD_STEP = 24;

/** The message box's top edge: dragging it sets how tall the box is at least; it still grows with longer text. */
export function ComposerGrip({ textarea }: { textarea: RefObject<HTMLTextAreaElement | null> }) {
  const drag = useRef<{ pointerY: number; height: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    document.body.classList.toggle("resizing", dragging);
    document.body.classList.toggle("resizing-rows", dragging);
    return () => {
      if (!dragging) return;
      document.body.classList.remove("resizing", "resizing-rows");
    };
  }, [dragging]);

  const resizeTo = (height: number) => {
    const pane = textarea.current?.closest(".composer-area")?.parentElement?.clientHeight ?? window.innerHeight;
    setComposerHeight(Math.min(Math.max(height, MIN_COMPOSER_HEIGHT), pane * MAX_COMPOSER_SHARE_OF_PANE));
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!textarea.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerY: event.clientY, height: textarea.current.offsetHeight };
    setDragging(true);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current) resizeTo(drag.current.height + drag.current.pointerY - event.clientY);
  };

  const stopDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
    setDragging(false);
  };

  const nudge = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = ({ ArrowUp: 1, ArrowDown: -1 } as Record<string, number>)[event.key];
    if (!direction || !textarea.current) return;
    event.preventDefault();
    resizeTo(textarea.current.offsetHeight + direction * COMPOSER_KEYBOARD_STEP);
  };

  return (
    <div
      className={`composer-grip ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t.chat.composer.heightLabel}
      tabIndex={0}
      data-hint={hints.composerGrip}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      onDoubleClick={() => setComposerHeight(null)}
      onKeyDown={nudge}
    />
  );
}
