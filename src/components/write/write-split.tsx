"use client";

import { ChevronLeft } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { cn } from "@/lib/utils";

const BAR = "flex h-10 shrink-0 items-center gap-1 border-b border-border bg-surface px-3 text-table text-link outline-none focus-visible:focus-ring focus-visible:-outline-offset-2 @min-[640px]:hidden";

/** Audit IX-01, D-100: the list says when it's moving to another answer, so the answer pane can show it's waiting. */
const MovingContext = createContext<(moving: boolean) => void>(() => {});
export const useSetMoving = () => useContext(MovingContext);

/**
 * Write's list and answer side by side, or stacked on a narrow screen (design audit UI-08):
 * under 640 px the answer shows first and the list opens in its place. Picking a question
 * closes the list again. From 760 px the list grows with the screen, 300 to 420 px (audit RF-11).
 */
export function WriteSplit({ list, current, children }: { list: React.ReactNode; current: string | null; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setOpen(false);
  }

  return (
    <MovingContext.Provider value={setMoving}>
    <div className="grid h-full min-h-0 grid-cols-1 @min-[640px]:grid-cols-[256px_minmax(0,1fr)] @min-[760px]:grid-cols-[clamp(300px,24cqw,420px)_minmax(0,1fr)]">
      <div className={cn("flex min-h-0 flex-col @max-[639px]:hidden", open && "@max-[639px]:flex")}>
        <button type="button" onClick={() => setOpen(false)} className={BAR}>
          <ChevronLeft aria-hidden className="size-4" />
          Back to the answer
        </button>
        <div className="min-h-0 flex-1">{list}</div>
      </div>
      {/* The answer on screen dims once the next one has taken longer than a moment to arrive. */}
      <div
        aria-busy={moving || undefined}
        className={cn("flex min-h-0 min-w-0 flex-col transition-opacity duration-(--dur-2)", moving && "opacity-60 delay-150", open && "@max-[639px]:hidden")}
      >
        <button type="button" onClick={() => setOpen(true)} className={BAR}>
          <ChevronLeft aria-hidden className="size-4" />
          All questions
        </button>
        {children}
      </div>
    </div>
    </MovingContext.Provider>
  );
}
