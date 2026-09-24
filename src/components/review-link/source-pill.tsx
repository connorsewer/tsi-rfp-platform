"use client";

import { useState } from "react";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

export interface PillSource {
  rank: number;
  title: string;
  trust_status: string;
  excerpt: string;
}

/**
 * Audit E-03. A citation on the reviewer's phone: a thumb-sized target that opens the
 * source in a sheet from the bottom, instead of an 18 px link into a closed list.
 */
export function SourcePill({ source }: { source: PillSource }) {
  const [open, setOpen] = useState(false);
  const trust = encode("trust", source.trust_status);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Source ${source.rank}: ${source.title}`}
        className="relative mx-px inline-flex h-6 min-w-6 items-center justify-center rounded-xs border border-border-strong bg-surface px-1.5 align-middle text-[12px] text-muted-foreground after:absolute after:-inset-2.5 after:content-[''] hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus"
      >
        {source.rank}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] gap-3 overflow-y-auto px-5 pt-5 pb-8 sm:mx-auto sm:max-w-[68ch] sm:rounded-t-md">
          <div className="flex items-center gap-2 pr-10">
            <span className="text-[13px] text-tertiary tabular-nums">Source {source.rank}</span>
            <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />
          </div>
          <SheetTitle className="text-[16px] font-semibold text-pretty">{source.title}</SheetTitle>
          <p className="text-[14px] leading-6 text-pretty whitespace-pre-line text-muted-foreground">{source.excerpt}</p>
        </SheetContent>
      </Sheet>
    </>
  );
}
