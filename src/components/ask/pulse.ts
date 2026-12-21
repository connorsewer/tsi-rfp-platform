"use client";

import { useEffect, type RefObject } from "react";

/**
 * DESIGN.md Motion, one pulse per screen. While a pulse (Ask's working line or its moving mark) can be seen, the
 * page root carries `data-pulsing`, and the job tray's spinner and any loading skeleton hold still (globals.css).
 * A pulse that cannot be seen, in a dock tab gone behind (hidden) or scrolled away, does not count.
 *
 * This takes the place of a `body:has([data-pulse])` rule: with that rule the browser restyles the whole page on
 * every key typed anywhere on it (lib/design/has-scope.test.ts).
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
