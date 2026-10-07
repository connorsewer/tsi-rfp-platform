"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Audit 6 P1: once the work under the RFP header scrolls, the header folds to its name row, so
 * Draft shows answers instead of 250 px of frame. It opens again when that pane is back at the
 * top. Phones are left alone: there the whole frame scrolls and the header already scrolls away.
 * Folding only when the pane has room to spare keeps a short page from folding and unfolding as
 * its own height changes.
 */
export function CondenseOnScroll({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);
  useEffect(() => {
    const frame = ref.current?.parentElement;
    if (!frame) return;
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el === frame) return;
      if (el.scrollTop <= 4) setCondensed(false);
      else if (el.scrollTop > 32 && el.scrollHeight - el.clientHeight > 200) setCondensed(true);
    };
    frame.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => frame.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  return (
    <div ref={ref} data-condensed={condensed || undefined} className={cn("group/head", className)}>
      {children}
    </div>
  );
}
