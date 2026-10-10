import type { FitText } from "@/lib/radar/fit";
import { COUNTED_OUTCOMES } from "@/lib/outcomes/loss-themes";
import { cn } from "@/lib/utils";

/** What the counts include, for the cell's title: the same words the similar-bids list uses. */
const FIT_SCOPE = `${COUNTED_OUTCOMES} Read from TSI's own records; no model.`;

/**
 * Opportunity radar (docs/design/opportunity-radar.md): one quiet line where triage happens,
 * on Intake. Decide doesn't show it: its similar-bids list is the same read in full (D-109).
 * Neutral text only. A track record is not a governance verdict, so it takes no verdict color.
 * No tooltip on the line (design audit B17): what the counts include is on screen in Decide's track record.
 */
export function FitLine({ fit, className }: { fit: FitText | null; className?: string }) {
  if (!fit) return null;
  return (
    <p className={cn("text-meta text-pretty text-muted-foreground", className)}>
      <span className="text-foreground">Past bids like this:</span> {fit.full}.
    </p>
  );
}

/** The table-cell form: the closest group's count on one line, the whole read on hover. */
export function FitCell({ fit, className }: { fit: FitText | null; className?: string }) {
  if (!fit) return null;
  return (
    <span className={cn("block truncate text-meta text-muted-foreground", className)} title={`${fit.full}. ${FIT_SCOPE}`}>
      Past bids: {fit.short}
    </span>
  );
}
