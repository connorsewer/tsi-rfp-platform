"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A `narrow="stack"` workbench's list, folded while an item is open. A pane narrower than 48rem would
 * stack the whole queue above the item, so the item's words and its decision start below the fold. Folded, the queue is
 * one line ("Show the list · 76") and the item's own step line ("To review · 1 of 76") keeps Previous and Next.
 * A wide pane always shows the list beside the item. The host keys it on the open item, so the list folds again after a step.
 */
export function WorkbenchFold({ fold, count, children }: { fold: boolean; count: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!fold) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="hidden min-h-11 items-center gap-1.5 border-t border-border px-(--gutter) text-left text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring @max-3xl/bench:flex"
      >
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        {open ? "Hide the list" : `Show the list · ${count}`}
      </button>
      <div id={id} className={cn("contents", !open && "@max-3xl/bench:hidden")}>
        {children}
      </div>
    </>
  );
}
