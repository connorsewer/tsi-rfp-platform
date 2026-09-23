import Link from "next/link";
import type { LibraryHealth } from "@/lib/library/load";
import { fmt, plural } from "./labels";

function pct(part: number, whole: number): string {
  if (!whole || !part) return "0%";
  const p = (100 * part) / whole;
  return `${p < 1 ? p.toFixed(1) : Math.round(p)}%`;
}

function Figure({ label, children, share, note, action }: { label: string; children: React.ReactNode; share: number | null; note: string; action?: React.ReactNode }) {
  return (
    <div className="min-w-0 border-border px-3.5 py-2.5 not-last:border-r">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 flex h-[34px] items-baseline gap-1 truncate text-[28px] leading-[34px] font-semibold tracking-[-0.015em] tabular-nums">{children}</div>
      {/* Neutral meter: a quantity, not a verdict. Hidden from AT; the figure says it. */}
      <div aria-hidden className="mt-1.5 mb-1 h-1 overflow-hidden rounded-full bg-gray-100">
        {share !== null && <i className="block h-full bg-gray-700" style={{ width: `${share > 0 ? Math.max(share * 100, 1) : 0}%` }} />}
      </div>
      <div className="truncate text-xs text-tertiary" title={note}>
        {action ?? note}
      </div>
    </div>
  );
}

const Of = ({ total }: { total: number }) => <small className="text-[13px] font-normal tracking-normal text-muted-foreground">of {fmt(total)}</small>;
const NotComputed = () => <span className="text-[15px] font-normal tracking-normal text-muted-foreground">Not computed</span>;

/**
 * content-home.md HealthStrip. Live counts over the whole library, never a snapshot.
 * A figure the data can't support says "Not computed" and why; it never shows a fake zero.
 */
export function HealthStrip({ health: h }: { health: LibraryHealth }) {
  const staleComputable = h.withReviewDates > 0 || h.stale > 0;
  return (
    <section aria-label="Library health" className="grid grid-cols-4 rounded-md border border-border bg-surface">
      <Figure label="Approved" share={h.total ? h.approved / h.total : 0} note={h.approved ? `${pct(h.approved, h.total)} of the library` : "Nothing approved yet"}>
        {fmt(h.approved)} <Of total={h.total} />
      </Figure>
      <Figure
        label="With an owner"
        share={h.total ? h.owned / h.total : 0}
        note={h.owned ? `${pct(h.owned, h.total)} of the library` : "No owners named yet"}
        action={
          h.suggestedOwners ? (
            <Link href="/content/owners" className="text-link underline-offset-2 hover:underline">
              {fmt(h.suggestedOwners)} suggested from the SME map
            </Link>
          ) : undefined
        }
      >
        {fmt(h.owned)} <Of total={h.total} />
      </Figure>
      <Figure
        label="Ever reviewed"
        share={h.total ? h.reviewed / h.total : 0}
        note={h.medianDaysSinceReview === null ? "Nobody has reviewed an item yet" : `Median ${plural(h.medianDaysSinceReview, "day")} since review`}
      >
        {fmt(h.reviewed)} <small className="text-[13px] font-normal tracking-normal text-muted-foreground">{h.reviewed === 1 ? "item" : "items"}</small>
      </Figure>
      <Figure
        label="Stale"
        share={staleComputable && h.total ? h.stale / h.total : null}
        note={staleComputable ? (h.withReviewDates ? `${plural(h.withReviewDates, "item")} with review dates` : "Marked stale by a reviewer") : "Needs review dates on items"}
      >
        {staleComputable ? fmt(h.stale) : <NotComputed />}
      </Figure>
    </section>
  );
}
