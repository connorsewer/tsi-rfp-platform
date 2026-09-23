import { cn } from "@/lib/utils";
import { label } from "@/components/rfp/labels";

/**
 * Workflow state (lifecycle, response status, SME status, job status): a neutral
 * pill with a dot. `mine` turns it blue: the next act is the viewer's.
 */
export function StatePill({ state, mine, done, className, children }: { state?: string | null; mine?: boolean; done?: boolean; className?: string; children?: React.ReactNode }) {
  if (!state && !children) return <span className="text-muted-foreground">Not set</span>;
  const closed = done ?? (typeof state === "string" && (state.endsWith("_closed") || state === "approved" || state === "final"));
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1.5 rounded-full px-[7px] text-xs font-medium whitespace-nowrap",
        mine ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-700",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", mine ? "bg-activity" : closed ? "bg-gray-700" : "bg-gray-400")} />
      {children ?? label(state)}
    </span>
  );
}

/** Tier, LOB and similar facets: flat tags. */
export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-[18px] items-center rounded-xs bg-gray-100 px-[5px] text-[11px] font-medium whitespace-nowrap text-gray-700", className)}>{children}</span>
  );
}
