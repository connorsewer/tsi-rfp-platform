"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The one open tip on the page: opening another closes it. */
let closeOpen: (() => void) | null = null;

/**
 * D-371. The (i) beside a line, with the words that do not fit on it. The shared tooltip opens on
 * mouse hover and keyboard focus only, so on a phone it never opened. This one also opens on a tap,
 * and on Enter or Space; a second tap or key press, a tap outside, Escape or a scroll closes it. One
 * is open at a time. The icon stays 24 px; its press area is 44 px, drawn by a pseudo-element.
 * Only for the (i) itself (docs/ui/patterns/words.md): a tip on an action button or a chip is Tip,
 * which keeps hover and focus, since a tap there acts.
 */
export function InfoTip({
  label,
  text,
  side = "top",
  className,
  contentClassName,
}: {
  /** What the tip is about, read before the words, like "About these counts". */
  label: string;
  text: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
  contentClassName?: string;
}) {
  const id = useId();
  const [open, setOpenState] = useState(false);
  const shown = useRef(false);
  const pointer = useRef("");
  /** Opened by a tap or a key: hover and focus no longer open or close it. */
  const pressed = useRef(false);
  const closer = useRef(() => {
    shown.current = false;
    pressed.current = false;
    setOpenState(false);
  });
  const setOpen = (next: boolean) => {
    if (next && closeOpen !== closer.current) {
      closeOpen?.();
      closeOpen = closer.current;
    } else if (!next && closeOpen === closer.current) {
      closeOpen = null;
    }
    shown.current = next;
    setOpenState(next);
  };
  useEffect(() => {
    const mine = closer.current;
    // A tip removed while open leaves no closer behind.
    return () => {
      if (closeOpen === mine) closeOpen = null;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [open]);
  return (
    // The primitive, not the shared wrapper, which closes on Enter and Space before the press toggles.
    <TooltipPrimitive.Root
      open={open}
      onOpenChange={(next, details) => {
        // The press is ours (onClick). A tap also focuses the icon and sends emulated mouse events,
        // so while a press holds the tip, hover and focus neither open nor close it.
        if (details.reason === "trigger-press") return;
        if (details.reason === "trigger-hover" || details.reason === "trigger-focus") {
          if (pressed.current || pointer.current === "touch" || pointer.current === "pen") return;
        }
        if (!next) pressed.current = false;
        setOpen(next);
      }}
    >
      <TooltipTrigger
        closeOnClick={false}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={id}
        onPointerDown={(e) => {
          pointer.current = e.pointerType;
        }}
        onClick={() => {
          // A mouse opens it on hover. A tap, Enter or Space toggles it.
          if (pointer.current !== "mouse") {
            pressed.current = !shown.current;
            setOpen(!shown.current);
          }
          pointer.current = "";
        }}
        className={cn(
          "relative grid size-6 shrink-0 place-items-center rounded-xs text-tertiary outline-none after:absolute after:-inset-2.5 after:content-[''] hover:text-foreground focus-visible:focus-ring",
          className,
        )}
      >
        <Info aria-hidden className="size-3.5" />
        {/* The words, read once as the icon's description whether or not the bubble is open. */}
        <span id={id} className="sr-only">
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent aria-hidden side={side} collisionPadding={16} className={cn("max-w-[min(20rem,calc(100vw-2rem))]", contentClassName)}>
        {text}
      </TooltipContent>
    </TooltipPrimitive.Root>
  );
}
