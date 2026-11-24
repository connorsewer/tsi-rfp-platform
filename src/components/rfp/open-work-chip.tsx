"use client";

import { usePathname } from "next/navigation";
import { useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { TextLink } from "@/components/tsi/text-link";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";
import { names } from "./chain-line";

/** One open-work line as the chip's drawer shows it (`OpenLine`, without what only the server reads). */
export interface ChipLine {
  key: string;
  words: string;
  can: boolean;
  when: string | null;
  place: { href: string; words: string } | null;
}

export interface OpenWorkView {
  count: number;
  groups: { key: string; words: string; lines: ChipLine[] }[];
}

/**
 * D-481 step 3 (Design canvas, 18 Nov): the header's "7 open" chip, from drafting to the send. It opens the
 * drawer, which lists the RFP's open work in the Overview's two groups, the same list for everyone. A line
 * that can start has its press; one that cannot says what it waits for, with no press. A press never
 * links to the page on screen. With nothing open the chip reads "Ready to send".
 */
export function OpenWorkChip({ rfpName, open }: { rfpName: string; open: OpenWorkView }) {
  const [shown, setShown] = useState(false);
  const pathname = usePathname();
  if (open.count === 0) return <GovernanceChip family="supports" label="Ready to send" className="shrink-0" />;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`${open.count} ${open.count === 1 ? "thing is" : "things are"} open on this RFP. Show them.`}
        onClick={() => setShown(true)}
        data-open-work
        className={cn(HIT_Y, "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2 text-control outline-none hover:bg-surface-hover focus-visible:focus-ring")}
      >
        <span aria-hidden className="size-2 rounded-full bg-ink" />
        {open.count} open
      </button>
      <Sheet open={shown} onOpenChange={setShown}>
        <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4 pr-12">
            <SheetTitle className="text-title-sm font-semibold">
              {open.count} open on {rfpName}
            </SheetTitle>
            <SheetDescription className="sr-only">The same list for everyone on this RFP.</SheetDescription>
          </SheetHeader>
          {open.groups.map((g) => (
            <section key={g.key} aria-labelledby={`ow-${g.key}`} className="border-b border-border px-5 py-4 last:border-b-0">
              <h3 id={`ow-${g.key}`} className="mb-2 text-meta font-semibold text-muted-foreground">
                {g.words}
              </h3>
              <ul className="flex flex-col divide-y divide-divider">
                {g.lines.map((l) => (
                  <li key={l.key} data-line={l.key} className="flex flex-col items-start gap-1 py-2.5">
                    <span className={cn("text-table text-pretty", l.can ? "text-foreground" : "text-muted-foreground")}>
                      {l.words}
                      {l.when && <span className="block text-meta font-normal text-muted-foreground">{l.when}</span>}
                    </span>
                    {l.place && !names(l.place.href, pathname) && (
                      <TextLink href={l.place.href} onClick={() => setShown(false)} className="inline-flex items-center text-table pointer-coarse:min-h-11">
                        {l.place.words}
                      </TextLink>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** D-481 step 3: a stage's or a Lite tab's open-work lines, as a small count after its label. A zero is never drawn. */
export function OpenCount({ n }: { n: number | undefined }) {
  if (!n) return null;
  return (
    <span data-open-count className="inline-grid h-5 min-w-5 place-items-center rounded-full border border-border bg-surface-subtle px-1.5 text-label-xs font-semibold text-muted-foreground tabular-nums">
      {n}
      <span className="sr-only"> open</span>
    </span>
  );
}
