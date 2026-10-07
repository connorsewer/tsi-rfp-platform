"use client";

import { useState, type ReactNode } from "react";
import { SPRING } from "@/lib/shell/motion";
import { cn } from "@/lib/utils";

/**
 * True once `value` differs from what it was when the component mounted. Motion marks a change
 * the person just made, not every page view (audit 2 P10, IN-10). A row that scrolls back into
 * a virtual list remounts and stays still.
 */
export function useChanged(value: unknown): boolean {
  const [first] = useState(value);
  return first !== value;
}

/** Classes for a mark that just appeared: a small fade and scale into place. Durations are 0 under reduced motion. */
export const POP = cn(
  "animate-in fade-in zoom-in-95 duration-(--dur-3)",
  SPRING,
);

/**
 * Settles a record into place when it was written moments ago, like the approval banner after
 * Approve. Opening an older approval paints it still.
 */
export function Settle({ at, children }: { at: string; children: ReactNode }) {
  const [fresh] = useState(() => Date.now() - new Date(at).getTime() < 10_000);
  return (
    <div
      className={cn(
        fresh && "animate-in fade-in slide-in-from-bottom-1 duration-(--dur-3)",
        fresh && SPRING,
      )}
    >
      {children}
    </div>
  );
}
