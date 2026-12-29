import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";
import Link from "@/components/ui/link";
import type { LibraryHealth } from "@/lib/library/load";
import { reviewCount, type LibraryReviewProgress } from "@/lib/library/progress";

// WCAG 2.5.8 without changing how it looks.
const LINK = "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] rounded-xs text-foreground underline-offset-2 hover:underline focus-visible:focus-ring";

/** content-home.md HealthStrip. A figure the data can't support is left out, not a fake zero. Same count as Today and
 * To review (`libraryReviewProgress`). */
export function HealthStrip({ health: h, progress, tail, inline = false }: { health: LibraryHealth; progress: LibraryReviewProgress; tail?: React.ReactNode; inline?: boolean }) {
  const staleComputable = h.withReviewDates > 0 || progress.stale > 0;
  const parts: React.ReactNode[] = [
    <Link key="approved" href="/content?trust=approved_trusted,approved_with_conditions" className={LINK}>
      {reviewCount(progress.approved, "approved")}
    </Link>,
    // Named so the line adds up to Today's and To review's.
    progress.inReview > 0 ? (
      <Link key="in-review" href="/content?trust=review_needed" className={LINK}>
        {reviewCount(progress.inReview, "inReview")}
      </Link>
    ) : null,
    progress.unreviewed > 0 ? (
      <Link key="unreviewed" href="/content?trust=imported_unreviewed" className={LINK}>
        {reviewCount(progress.unreviewed, "unreviewed")}
      </Link>
    ) : null,
    staleComputable && progress.stale > 0 ? (
      <Link key="stale" href="/content?trust=stale" className={LINK}>
        {reviewCount(progress.stale, "stale")}
      </Link>
    ) : null,
  ].filter(Boolean);
  // X-9 (PR 6b).
  if (inline)
    return (
      <>
        {parts.map((p, i) => (
          <span key={i} className="contents">
            {" · "}
            {p}
          </span>
        ))}
        {tail}
      </>
    );
  return (
    <div aria-label="Library health" className={cn(ROLE.count, "flex flex-wrap items-baseline gap-x-1.5 gap-y-1")}>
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
