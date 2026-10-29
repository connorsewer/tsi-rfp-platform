"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Once the work under the RFP header scrolls, the header folds to its name row, so
 * Draft shows answers instead of 250 px of frame. It opens again when every pane is back at the
 * top. Phones are left alone: there the whole frame scrolls and the header already scrolls away.
 * Folding only when the pane has room to spare keeps a short page from folding and unfolding as
 * its own height changes.
 *
 * D-294: while the header is folded the root carries `data-rfp-tucked`, so the top bar's crumb names the RFP
 * (breadcrumb.tsx) at every width, as it does on a phone once the name scrolls away (title-handoff.tsx).
 */
export function CondenseOnScroll({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);
  useEffect(() => {
    const frame = ref.current?.parentElement;
    if (!frame) return;
    // D-331: the panes scrolled down, each one. The header opens only once every one is back at the top: one pane back at
    // the top while the detail or the page beside it is still scrolled would open it, push the list 56 px down between a
    // press and its release, and lose the press.
    const down = new Set<HTMLElement>();
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el === frame) return;
      if (el.scrollTop <= 4) down.delete(el);
      else if (el.scrollTop > 32 && el.scrollHeight - el.clientHeight > 200) down.add(el);
      // A pane that closed while scrolled (the detail) no longer holds the header folded.
      for (const pane of down) if (!pane.isConnected) down.delete(pane);
      setCondensed(down.size > 0);
    };
    frame.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => frame.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  useEffect(() => {
    // The header folds only from the @xl container width (36rem); below it a pane's scroll leaves the name in place.
    const root = document.documentElement;
    const el = ref.current;
    const sync = () => root.toggleAttribute("data-rfp-tucked", condensed && (el?.clientWidth ?? 0) >= 576);
    sync();
    // A pane resized while the header is folded re-checks the width, so the crumb never keeps a stale name.
    const watch = el && condensed ? new ResizeObserver(sync) : null;
    if (el) watch?.observe(el);
    return () => {
      watch?.disconnect();
      root.removeAttribute("data-rfp-tucked");
    };
  }, [condensed]);
  return (
    <div ref={ref} data-condensed={condensed || undefined} className={cn("group/head", className)}>
      {children}
    </div>
  );
}
