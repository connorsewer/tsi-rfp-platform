import Link from "next/link";
import { label } from "@/components/rfp/labels";
import type { IntakeEventRow } from "@/lib/intake/intake";

const CHIP = "inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-xs font-semibold whitespace-nowrap";

/**
 * Classification as the system read it. An unreachable provider is its own state,
 * said in words rather than left looking like a low-confidence answer.
 */
export function ClassificationChip({ classification, unavailable }: { classification: string; unavailable?: boolean }) {
  if (unavailable) {
    return <span className={`${CHIP} border-gov-amber/35 bg-gov-amber-tint text-gov-amber`}>Unavailable, review manually</span>;
  }
  if (classification === "unclassified") {
    return <span className={`${CHIP} border-border bg-muted text-muted-foreground`}>Not classified yet</span>;
  }
  const tone =
    classification === "obvious_non_fit"
      ? "border-border bg-muted text-muted-foreground"
      : classification === "duplicate_candidate" || classification === "unclear" || classification === "needs_owner_review"
        ? "border-gov-amber/35 bg-gov-amber-tint text-gov-amber"
        : "border-accent/40 bg-accent/10 text-foreground";
  return <span className={`${CHIP} ${tone}`}>{label(classification)}</span>;
}

/** Deterministic, so it says so: no model decided this. */
export function DuplicateFlag({ duplicateOf }: { duplicateOf: string | null }) {
  if (!duplicateOf) return null;
  return (
    <Link
      href={`/intake/${duplicateOf}`}
      className={`${CHIP} border-gov-amber/35 bg-gov-amber-tint text-gov-amber underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring`}
    >
      Duplicate candidate
    </Link>
  );
}

/** The queue's one call to action per row. */
export function ReviewNeeded({ row }: { row: Pick<IntakeEventRow, "intake_event_id" | "review_outcome" | "human_review_required"> }) {
  if (row.review_outcome) {
    return (
      <span className="text-sm text-muted-foreground">
        {label(row.review_outcome)}
        <Link
          href={`/intake/${row.intake_event_id}`}
          className="mt-0.5 block text-xs text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          View
        </Link>
      </span>
    );
  }
  return (
    <Link
      href={`/intake/${row.intake_event_id}`}
      className="inline-flex h-9 items-center rounded-sm border border-input bg-card px-3 text-sm font-semibold outline-offset-2 hover:border-accent hover:text-accent-strong focus-visible:outline-2 focus-visible:outline-ring"
    >
      Review
      <span className="sr-only"> this intake event</span>
    </Link>
  );
}
