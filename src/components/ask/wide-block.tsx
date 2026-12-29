"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { timeOfDay } from "@/lib/format/date";
import type { TableBlock } from "@/lib/ask/block-shape";
import { TableBlockView } from "./blocks/table-block";

/** A drawn table opened wide: the same rows, nothing read again. No live region of its own: "Copied." goes through the panel's. */

export interface Wide {
  block: TableBlock;
  asked_at: string;
  /** For focus on the way back. */
  opener: HTMLElement | null;
  settle: boolean;
}

export function WideBlock({ wide, zone, back, say, onEscape, onBack }: { wide: Wide; zone: string; back: "page" | "conversation"; say: (line: string) => void; onEscape: () => void; onBack: () => void }) {
  const root = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backButton.current?.focus({ preventScroll: true });
    // Blur keeps its duration under reduced motion (DESIGN.md:386).
    if (wide.settle) root.current?.animate([{ opacity: 0.4, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0px)" }], { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }, [wide]);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    onEscape();
  };
  return (
    <section ref={root} aria-label={`${wide.block.title}, opened wide`} onKeyDown={key} className="flex h-full min-w-0 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
        <Button ref={backButton} type="button" variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden />
          {back === "page" ? "Back to the page" : "Back to the conversation"}
        </Button>
        <p className="min-w-0 truncate text-meta text-tertiary">From your question at {timeOfDay(wide.asked_at, zone)}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <TableBlockView block={wide.block} say={say} wide />
      </div>
    </section>
  );
}
