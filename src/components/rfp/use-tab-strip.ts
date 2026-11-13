"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * A row of tabs that may scroll sideways on a phone (the stage bar and the Lite bar, D-516). It keeps
 * the tab on screen (`aria-current="page"`) scrolled into view, says which edges still hide tabs (for
 * the edge fades), and measures one underline that slides to the tab on screen. Until the underline is
 * measured, the tab draws its own, so the first paint never lacks one; the slide starts from the second move.
 * `key` changes whenever the tabs may have moved: the page, its query, or how far a bar folds.
 */
export function useTabStrip(key: string) {
  const navRef = useRef<HTMLElement>(null);
  const [line, setLine] = useState<{ left: number; width: number; moved: boolean } | null>(null);
  const [fade, setFade] = useState({ start: false, end: false });
  useEffect(() => {
    const nav = navRef.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = tab.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2;
  }, [key]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const tab = nav.querySelector<HTMLElement>('[aria-current="page"]');
      setLine((prev) => (tab ? { left: tab.offsetLeft, width: tab.offsetWidth, moved: !!prev } : null));
      const start = nav.scrollLeft > 1;
      const end = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
      setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    if (nav.parentElement) ro.observe(nav.parentElement);
    nav.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      nav.removeEventListener("scroll", measure);
    };
  }, [key]);
  return { navRef, line, fade };
}

/** The edge fades for a strip whose tabs run past one edge or both. */
export function fadeMask(fade: { start: boolean; end: boolean }): string | false {
  if (fade.end && !fade.start) return "[mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]";
  if (fade.start && !fade.end) return "[mask-image:linear-gradient(to_left,black_calc(100%-16px),transparent)]";
  if (fade.start && fade.end) return "[mask-image:linear-gradient(to_right,transparent,black_16px,black_calc(100%-16px),transparent)]";
  return false;
}
