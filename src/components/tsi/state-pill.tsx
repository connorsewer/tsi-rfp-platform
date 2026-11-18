import { cn } from "@/lib/utils";
import { label } from "@/components/rfp/labels";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * Workflow state (lifecycle, response status, SME status, job status): a neutral
 * pill with a dot. `mine` turns it blue: the next act is the viewer's.
 */
export function StatePill({ state, mine, done, className, children }: { state?: string | null; mine?: boolean; done?: boolean; className?: string; children?: React.ReactNode }) {
  if (!state && !children) return <span className="text-muted-foreground">Not set</span>;
  const closed = done ?? (typeof state === "string" && (state.endsWith("_closed") || isApprovedStatus(state)));
  return (
    <span
      className={cn(
        // max-w-full: in a narrow column the words end in an ellipsis inside the pill instead of running out of it.
        "inline-flex h-5 max-w-full min-w-0 items-center gap-1.5 rounded-full px-[7px] text-meta whitespace-nowrap",
        mine ? "bg-surface-selected text-link" : "bg-tag text-tag-foreground",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", mine ? "bg-activity" : closed ? "bg-fill-strong" : "bg-tertiary")} />
      <span className="min-w-0 truncate">{children ?? label(state)}</span>
    </span>
  );
}

/** Tier, LOB and similar facets: flat tags. */
export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-[18px] items-center rounded-xs bg-tag px-[5px] text-label-xs font-medium whitespace-nowrap text-tag-foreground", className)}>{children}</span>
  );
}
