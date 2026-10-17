"use client";

import { useState } from "react";
import { CitePill } from "@/components/evidence/cite-pill";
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
 * A citation on the reviewer's phone: a thumb-sized target that opens the
 * source in a sheet from the bottom, instead of an 18 px link into a closed list.
 */
export function SourcePill({ source }: { source: PillSource }) {
  const [open, setOpen] = useState(false);
  const trust = encode("trust", source.trust_status);
  return (
    <>
      {/* The page's and Ask's one citation pill. On the expert's page its hit area is 44 by 44 px (rule 20); the 12 px margin each side keeps neighbours' targets from overlapping. */}
      <CitePill label={`Source ${source.rank}: ${source.title}`} pressed={open} onPress={() => setOpen(true)} className="mx-3 after:-inset-x-3 after:-inset-y-3.5">
        {source.rank}
      </CitePill>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] gap-3 overflow-y-auto px-5 pt-5 pb-8 sm:mx-auto sm:max-w-measure sm:rounded-t-md">
          <div className="flex items-center gap-2 pr-10">
            <span className="text-table text-tertiary tabular-nums">Source {source.rank}</span>
            <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />
          </div>
          <SheetTitle className="text-title-sm font-semibold text-pretty">{source.title}</SheetTitle>
          <p className="text-body leading-6 text-pretty whitespace-pre-line text-muted-foreground">{source.excerpt}</p>
        </SheetContent>
      </Sheet>
    </>
  );
}
