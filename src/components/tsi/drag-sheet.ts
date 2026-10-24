"use client";

import { useRef, useState, type CSSProperties, type PointerEvent } from "react";

/** How far a finger moves before it is a drag, and how far a drag goes before it closes or raises the sheet. */
const SLOP = 6;
const DOWN = 72;
const UP = 48;

/**
 * D-287: a bottom sheet's handle follows a finger. Spread `handle` on the part that drags (the grabber and the
 * header) and `style` on the sheet. A drag down past 72 px calls `onDown` (close it, or take a full sheet back to
 * half); a drag up past 48 px calls `onUp` (full height). Only touch and pen drag: a mouse has the buttons. A press
 * on a button in the handle is that button's, except the grabber (`data-grab`), whose tap after a drag is ignored
 * through `dragged()`.
 */
export function useDragSheet({ onDown, onUp }: { onDown: () => void; onUp?: () => void }) {
  const [dy, setDy] = useState<number | null>(null);
  const start = useRef<number | null>(null);
  const moved = useRef(false);
  const end = (e: PointerEvent<HTMLElement>) => {
    const at = start.current;
    start.current = null;
    setDy(null);
    if (at === null || !moved.current) return;
    const d = e.clientY - at;
    if (d > DOWN) onDown();
    else if (onUp && d < -UP) onUp();
  };
  return {
    handle: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        moved.current = false;
        if (e.pointerType === "mouse" || (e.target as Element).closest("button:not([data-grab]), a, input")) return;
        start.current = e.clientY;
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        if (start.current === null) return;
        const d = e.clientY - start.current;
        if (!moved.current) {
          if (Math.abs(d) < SLOP) return;
          moved.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        setDy(d);
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
    /** Down follows the finger; up gives a little, as the sheet's height is what changes. */
    style: dy === null ? undefined : ({ transform: `translateY(${Math.max(dy, onUp ? -24 : 0)}px)`, transition: "none" } satisfies CSSProperties),
    /** True just after a drag, so the grabber's tap that ends it doesn't also toggle the height. */
    dragged: () => moved.current,
  };
}
