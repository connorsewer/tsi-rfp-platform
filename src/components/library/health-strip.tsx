import Link from "next/link";
import { Meter } from "@/components/tsi/meter";
import type { LibraryHealth } from "@/lib/library/load";
import { countGrouped } from "@/lib/format/count";
import { fmt } from "./labels";

function Stat({ label, figure, of, share, note }: { label: string; figure: React.ReactNode; of?: number; share?: number | null; note?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-figure font-semibold tabular-nums @max-xl:text-title-sm">{figure}</span>
        {of !== undefined && <span className="text-table text-muted-foreground tabular-nums @max-xl:text-meta">of {fmt(of)}</span>}
        {share != null && of ? <Meter value={share} max={1} label={`${label}: ${Math.round(share * 100)}% of the library`} barClassName="w-14 self-center" className="@max-xl:hidden" /> : null}
        {note && <span className="w-full truncate text-meta text-tertiary @max-xl:hidden">{note}</span>}
      </dd>
    </div>
  );
}

/**
 * content-home.md HealthStrip. Live counts over the whole library, never a snapshot.
 * A figure the data can't support says "Not computed" and why; it never shows a fake zero.
 */
export function HealthStrip({ health: h }: { health: LibraryHealth }) {
  const staleComputable = h.withReviewDates > 0 || h.stale > 0;
  const share = (n: number) => (h.total ? n / h.total : 0);
  return (
    <dl aria-label="Library health" className="grid grid-cols-4 gap-x-8 gap-y-4 @max-xl:gap-x-3">
      <Stat label="Approved" figure={fmt(h.approved)} of={h.total} share={share(h.approved)} />
      <Stat
        label="With an owner"
        figure={fmt(h.owned)}
        of={h.total}
        share={share(h.owned)}
        note={
          h.suggestedOwners ? (
            <Link href="/content/owners" className="text-link underline-offset-2 hover:underline focus-visible:focus-ring">
              {fmt(h.suggestedOwners)} suggested from the SME map
            </Link>
          ) : undefined
        }
      />
      <Stat
        label="Ever reviewed"
        figure={fmt(h.reviewed)}
        of={h.total}
        share={share(h.reviewed)}
        note={h.medianDaysSinceReview === null ? undefined : `Median ${countGrouped(h.medianDaysSinceReview, "day")} since review`}
      />
      <Stat
        label="Stale"
        figure={staleComputable ? fmt(h.stale) : <span className="text-body font-normal text-muted-foreground">Not computed</span>}
        note={staleComputable ? undefined : "Needs review dates on entries"}
      />
    </dl>
  );
}
