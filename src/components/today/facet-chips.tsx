"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { cn } from "@/lib/utils";
import { HIT_Y } from "@/components/ui/hit-area";

export interface FacetChip {
  key: string;
  label: string;
  count: number;
  href: string;
  on: boolean;
}

/**
 * Today's filter chips. DESIGN.md rule 16: the row fits on one line in the pane; where it would
 * wrap, it is a select naming the current choice and its count. The row's own width is kept from
 * when it last showed, so a wider pane brings the chips back. Until it has measured, and while the first chip is the one on, the row shows its
 * first line only, so the queue below never moves when the row folds into the select.
 */
export function FacetChips({ chips, label }: { chips: FacetChip[]; label: string }) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const natural = useRef(0);
  const [fits, setFits] = useState(true);
  const [measured, setMeasured] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const check = () => {
      const row = el.querySelector<HTMLElement>("nav");
      if (row) natural.current = oneLine(row);
      setFits(natural.current <= el.clientWidth + 1);
      setMeasured(true);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    el.querySelectorAll<HTMLElement>("nav > *").forEach((chip) => ro.observe(chip));
    return () => ro.disconnect();
  }, [chips.length, fits]);
  const current = chips.find((c) => c.on) ?? chips[0];
  // Until measured, one line only: the server cannot know the pane's width, and a wrapped row that then folded
  // into the select moved the whole queue up on every load (0.15 of layout shift on a phone). Only while the first
  // chip is the one on, so the current filter always shows, and a chip that has focus brings the rest back.
  const clip = !measured && !!chips[0]?.on;

  return (
    <div ref={box} data-slot="fit" data-measured={measured || undefined} className="mt-2 min-w-0">
      {fits ? (
        <nav aria-label={label} className={cn("flex flex-wrap gap-1", clip && "max-h-6 overflow-hidden focus-within:max-h-none")}>
          {chips.map((f) => (
            <Link
              key={f.key || "all"}
              href={f.href}
              scroll={false}
              replace
              aria-current={f.on ? "page" : undefined}
              className={cn(
                // max-w-full: a chip as long as a buyer's name truncates at the pane's edge instead of pushing the page sideways.
                // HIT_Y: 44 px tall to a finger (layout.md › Hit areas); the row is one line once measured, so the areas never overlap.
                HIT_Y,
                "inline-flex h-6 max-w-full min-w-0 shrink-0 items-center gap-1 rounded-full border px-2 text-control whitespace-nowrap outline-none transition-colors duration-(--dur-1) ease-out-ui focus-visible:focus-ring",
                f.on ? "border-border-strong bg-surface font-medium text-foreground" : "border-border text-muted-foreground hover:border-border-strong hover:text-foreground",
              )}
            >
              <span className="min-w-0 truncate">{f.label}</span>
              <span className="font-normal text-tertiary tabular-nums">{f.count}</span>
            </Link>
          ))}
        </nav>
      ) : (
        <ChoiceSelect
          aria-label={label}
          value={valueOf(current?.key ?? "")}
          onValueChange={(k) => {
            const to = chips.find((c) => valueOf(c.key) === k);
            if (to) router.replace(to.href, { scroll: false });
          }}
          options={chips.map((c) => ({ value: valueOf(c.key), label: `${c.label} · ${c.count}` }))}
          className="w-fit max-w-full min-w-40"
        />
      )}
    </div>
  );
}

/** The chips' width on one line. They wrap until the page has measured them, so nothing is ever cut. */
function oneLine(row: HTMLElement): number {
  const chips = [...row.children] as HTMLElement[];
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  return chips.reduce((sum, c) => sum + c.scrollWidth, 0) + gap * Math.max(0, chips.length - 1);
}

/** The "All" chip's key is empty, which a select reads as nothing chosen. */
const valueOf = (key: string) => key || "all";
