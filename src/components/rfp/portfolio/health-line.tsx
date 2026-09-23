import Link from "next/link";
import { fmt } from "@/components/library/labels";
import type { LibraryHealth } from "@/lib/library/load";

/** rfps-portfolio.md compact HealthStrip: the same numbers as /content, on one line, no meters. */
export function HealthLine({ health: h }: { health: LibraryHealth }) {
  const staleComputable = h.withReviewDates > 0 || h.stale > 0;
  return (
    <section aria-label="Library health" className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-surface px-3 py-2 text-[13px]">
      <span className="font-medium">Library health</span>
      <span className="text-muted-foreground">
        {fmt(h.approved)} of {fmt(h.total)} approved · {fmt(h.owned)} with an owner · {staleComputable ? `${fmt(h.stale)} stale` : "stale not computed"} · {fmt(h.reviewNeeded)} to review
      </span>
      <Link href="/content" className="ml-auto text-link underline-offset-2 hover:underline">
        Open Library
      </Link>
    </section>
  );
}
