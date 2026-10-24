"use client";

import { useState } from "react";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { sameStanding, trustLine, usualTrust } from "@/lib/review/source-trust";

export interface PillSource {
  rank: number;
  title: string;
  trust_status: string;
  excerpt: string;
}

const numbers = (ranks: number[]) => (ranks.length === 1 ? `${ranks[0]}` : `${ranks.slice(0, -1).join(", ")} and ${ranks[ranks.length - 1]}`);

/**
 * A citation on the expert's page (the expert page brief): superscript numbers on the claim, the way a
 * paper cites, that open their sources in a sheet from the bottom. One marker's sources are one control
 * ("4,5"), so on a phone two numbers side by side never take each other's tap. The sources are also
 * listed after the answer, so the numbers are a shortcut, never the only way in.
 */
export function SourcePill({ sources }: { sources: PillSource[] }) {
  const [open, setOpen] = useState(false);
  const ranks = sources.map((s) => s.rank);
  const many = sources.length > 1;
  // Their standing is said once, in neutral words; a chip marks only a source that differs.
  const usual = usualTrust(sources);
  const line = trustLine(sources);
  return (
    <>
      <sup className="font-sans">
        {/* The numbers read at superscript size; the hit area is at least 44 by 44 px (rule 11). */}
        <button
          type="button"
          aria-label={many ? `Sources ${numbers(ranks)}` : `Source ${sources[0].rank}: ${sources[0].title}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          data-cite=""
          className="relative mx-0.5 rounded-xs px-0.5 text-label-xs font-semibold text-link tabular-nums outline-none after:absolute after:top-1/2 after:left-1/2 after:h-11 after:w-[max(100%,2.75rem)] after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:underline focus-visible:focus-ring"
        >
          {ranks.join(",")}
        </button>
      </sup>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] gap-5 overflow-y-auto px-5 pt-5 pb-8 sm:mx-auto sm:max-w-measure sm:rounded-t-md">
          {(many || line) && (
            <div className="flex flex-col gap-1 pr-10">
              {many && <SheetTitle className="text-title-sm font-semibold">Sources {numbers(ranks)}</SheetTitle>}
              {line && <p className="text-table text-pretty text-muted-foreground">{line}</p>}
            </div>
          )}
          {sources.map((s) => {
            const trust = encode("trust", s.trust_status);
            return (
              <section key={s.rank} className="flex flex-col gap-2">
                <div className="flex items-center gap-2 pr-10">
                  <span className="text-table text-tertiary tabular-nums">Source {s.rank}</span>
                  {!sameStanding(s.trust_status, usual) && <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />}
                </div>
                {many ? (
                  <h3 className="text-body font-semibold text-pretty">{s.title}</h3>
                ) : (
                  <SheetTitle className="text-title-sm font-semibold text-pretty">{s.title}</SheetTitle>
                )}
                <p className="text-body leading-6 text-pretty whitespace-pre-line text-muted-foreground">{s.excerpt}</p>
              </section>
            );
          })}
        </SheetContent>
      </Sheet>
    </>
  );
}
