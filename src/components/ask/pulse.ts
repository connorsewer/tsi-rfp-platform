"use client";

import { useEffect, type RefObject } from "react";

/**
 * DESIGN.md Motion, one pulse per screen: while a visible pulse runs, the root carries `data-pulsing` and spinners and
 * skeletons hold still (globals.css). Not a `body:has([data-pulse])` rule, which restyles the whole page on every key
 * (lib/design/has-scope.test.ts).
 */
const seen = new Set<Element>();

function mark() {
  document.documentElement.toggleAttribute("data-pulsing", seen.size > 0);
}

export function usePulse(ref: RefObject<Element | null>, on: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof IntersectionObserver !== "function") return;
    const watch = new IntersectionObserver((entries) => {
      // A busy page can hand over several entries for the element at once; the last one is current.
      const entry = entries[entries.length - 1];
      if (entry?.isIntersecting) seen.add(el);
      else seen.delete(el);
      mark();
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      seen.delete(el);
      mark();
    };
  }, [ref, on]);
}
