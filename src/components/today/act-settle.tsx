"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { recordedJustNow } from "@/components/tsi/human-act";
import { SPRING } from "@/lib/shell/motion";
import { cn } from "@/lib/utils";

/**
 * Audit 2 P10 and IX-15. After a record, the next act settles into the pane and focus moves to
 * its heading, so the move reads as the result of the record and a keyboard or screen-reader
 * user lands on what's next instead of the page body. Opening an act with J/K or a click paints
 * it still and leaves focus where it was.
 */
export function ActSettle({ children }: { children: ReactNode }) {
  const [fresh] = useState(recordedJustNow);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fresh) return;
    const heading = ref.current?.querySelector<HTMLElement>("h2");
    if (!heading || ref.current?.contains(document.activeElement)) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [fresh]);
  return (
    <div ref={ref} className={cn("flex min-h-0 flex-1 flex-col [&_h2:focus]:outline-none", fresh && "animate-in fade-in slide-in-from-bottom-1 duration-(--dur-3)", fresh && SPRING)}>
      {children}
    </div>
  );
}
