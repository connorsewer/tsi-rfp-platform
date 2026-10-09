import Link from "next/link";
import type { LibraryHealth } from "@/lib/library/load";
import { fmt } from "./labels";
import { Tip } from "@/components/tsi/tip";

// LI-10: a 24 px hit area around a one-line link (WCAG 2.5.8) without changing how it looks.
const LINK = "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] rounded-xs text-foreground underline-offset-2 hover:underline focus-visible:focus-ring";

/**
 * content-home.md HealthStrip, as one quiet line since audit 2 (LI-06): four tiles and their
 * meters pushed the table below the fold. Live counts over the whole library. LI-07: the gaps
 * are framed as Insights frames them ("with no owner", not "with an owner 0 of 78"). A figure
 * the data can't support is left out rather than shown as a fake zero.
 */
export function HealthStrip({ health: h, tail }: { health: LibraryHealth; tail?: React.ReactNode }) {
  const staleComputable = h.withReviewDates > 0 || h.stale > 0;
  const unowned = h.total - h.owned;
  const never = h.total - h.reviewed;
  const parts: React.ReactNode[] = [
    <Link key="approved" href="/content?trust=approved_trusted,approved_with_conditions" className={LINK}>
      {fmt(h.approved)} of {fmt(h.total)} approved
    </Link>,
    unowned > 0 ? (
      <span key="owner">
        {fmt(unowned)} with no owner
        {h.suggestedOwners ? (
          <>
            {" ("}
            <Link href="/content/owners" className="prose-link focus-visible:focus-ring">
              {fmt(h.suggestedOwners)} suggested
            </Link>
            {")"}
          </>
        ) : null}
      </span>
    ) : null,
    never > 0 ? <span key="never">{fmt(never)} never reviewed</span> : null,
    h.factsToCheck ? (
      <Tip key="facts" text={"Registry facts due for their owner's check or with no owner"}><Link href="/content/facts" className={LINK}>
        {fmt(h.factsToCheck)} {h.factsToCheck === 1 ? "fact" : "facts"} to check
      </Link></Tip>
    ) : null,
    staleComputable && h.stale > 0 ? (
      <Link key="stale" href="/content?trust=stale" className={LINK}>
        {fmt(h.stale)} stale
      </Link>
    ) : null,
  ].filter(Boolean);
  return (
    <div aria-label="Library health" className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-table text-muted-foreground tabular-nums">
      {parts.map((p, i) => (
        <span key={i} className="contents">
          {i > 0 && <span aria-hidden>·</span>}
          {p}
        </span>
      ))}
      {/* Beauty pass P7: the AI cleanup item ends the line (it brings its own dot, and renders nothing when there is nothing to run). */}
      {tail}
    </div>
  );
}
