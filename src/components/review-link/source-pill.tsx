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
 * Audit E-03. A citation on the reviewer's phone: a thumb-sized target that opens the
 * source in a sheet from the bottom, instead of an 18 px link into a closed list.
 */
export function SourcePill({ source }: { source: PillSource }) {
  const [open, setOpen] = useState(false);
  const trust = encode("trust", source.trust_status);
  return (
    <>
      {/* Design audit B17: the page's and Ask's one citation pill. On the expert's phone its hit area reaches 12 px above and below, a 44 px target. */}
      <CitePill label={`Source ${source.rank}: ${source.title}`} pressed={open} onPress={() => setOpen(true)} className="after:-inset-y-3">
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
