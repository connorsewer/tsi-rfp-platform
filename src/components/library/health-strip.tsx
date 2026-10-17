import Link from "next/link";
import type { LibraryHealth } from "@/lib/library/load";
import { libraryProgress } from "@/lib/library/progress";
import { fmt } from "./labels";

// A 24 px hit area around a one-line link (WCAG 2.5.8) without changing how it looks.
const LINK = "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] rounded-xs text-foreground underline-offset-2 hover:underline focus-visible:focus-ring";

/**
 * content-home.md HealthStrip, as one quiet line: approved, unreviewed, stale. A figure the data
 * can't support is left out rather than shown as a fake zero.
 */
export function HealthStrip({ health: h, unreviewed, tail }: { health: LibraryHealth; /** Entries still at "Unreviewed" (the trust facet's own count). */ unreviewed: number; tail?: React.ReactNode }) {
  const staleComputable = h.withReviewDates > 0 || h.stale > 0;
  // L-5: one count line, once. The owner and tagging norms, the Facts tab's "to check" and the cleanup act live elsewhere.
  // X-11: approved and stale come from the one library-progress selector, the same numbers Insights shows.
  const progress = libraryProgress(h);
  const parts: React.ReactNode[] = [
    <Link key="approved" href="/content?trust=approved_trusted,approved_with_conditions" className={LINK}>
      {fmt(progress.approved)} approved
    </Link>,
    unreviewed > 0 ? (
      <Link key="unreviewed" href="/content?trust=imported_unreviewed" className={LINK}>
        {fmt(unreviewed)} unreviewed
      </Link>
    ) : null,
    staleComputable && h.stale > 0 ? (
      <Link key="stale" href="/content?trust=stale" className={LINK}>
        {fmt(progress.stale)} stale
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
      {/* The AI cleanup item ends the line (it brings its own dot, and renders nothing when there is nothing to run). */}
      {tail}
    </div>
  );
}
