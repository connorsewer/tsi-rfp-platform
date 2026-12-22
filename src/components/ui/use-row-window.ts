"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** components.md: virtualize past about 200 rows. */
export const WINDOW_AFTER = 200;
/** Rows drawn before the scroller is known, so a long list never draws whole. */
const FIRST_DRAW = 60;

/** The nearest box that scrolls the rows. A box that scrolls only sideways also computes `overflow-y: auto` and grows with
 * its rows (a table on a phone), so a box counts only once the first draw is taller than it. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const y = getComputedStyle(at).overflowY;
    if ((y === "auto" || y === "scroll") && at.scrollHeight > at.clientHeight) return at;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

export interface RowWindow {
  bodyRef: React.RefObject<HTMLTableSectionElement | null>;
  /** Past `after` rows: only rows near the screen are on the page. */
  windowed: boolean;
  indexes: number[];
  padTop: number;
  padBottom: number;
  /** Each drawn row's ref, beside its index as `data-index`; undefined while no row is placed, so rows need no index. */
  measure: ((el: Element | null) => void) | undefined;
  reveal: (index: number) => void;
}

/** A table body past `after` rows draws only those near the screen, with an empty row of the right height each side. */
export function useRowWindow({ count, keyAt, after = WINDOW_AFTER, estimate = 44, overscan = 12 }: { count: number; keyAt: (index: number) => string; after?: number; estimate?: number; overscan?: number }): RowWindow {
  const on = count > after;
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState({ margin: 0, header: 0 });

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!on || !body) return;
    const box = scrollerOf(body);
    setScroller(box);
    if (!box) return;
    const measure = () => {
      const margin = body.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      const header = (body.parentElement as HTMLTableElement | null)?.tHead?.offsetHeight ?? 0;
      setPlace((prev) => (Math.abs(prev.margin - margin) > 1 || prev.header !== header ? { margin, header } : prev));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    if (body.parentElement) ro.observe(body.parentElement);
    return () => ro.disconnect();
  }, [on]);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller,
    estimateSize: () => estimate,
    getItemKey: keyAt,
    overscan,
    scrollMargin: place.margin,
    scrollPaddingStart: place.header,
    enabled: on && !!scroller,
  });

  const placed = on && scroller ? virtualizer.getVirtualItems() : null;
  // Until it has measured its scroller it places no rows: the first draw stays, or its rows draw again and lose a press.
  const live = !!placed?.length;
  const items = live ? placed : null;
  const indexes = items ? items.map((i) => i.index) : Array.from({ length: on ? Math.min(count, FIRST_DRAW) : count }, (_, i) => i);
  const padTop = items?.length ? items[0].start - place.margin : 0;
  const padBottom = items?.length ? virtualizer.getTotalSize() - (items[items.length - 1].end - place.margin) : 0;

  const reveal = useCallback(
    (index: number) => {
      if (index < 0) return;
      if (live) virtualizer.scrollToIndex(index, { align: "auto" });
      else bodyRef.current?.rows[index]?.scrollIntoView({ block: "nearest" });
    },
    [live, virtualizer],
  );

  return { bodyRef, windowed: on, indexes, padTop, padBottom, measure: live ? virtualizer.measureElement : undefined, reveal };
}
