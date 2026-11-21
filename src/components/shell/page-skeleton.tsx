import { Skeleton } from "@/components/ui/skeleton";

/**
 * A quiet placeholder while a page's data loads, in the shape of the page it
 * stands in for: the header (title, one line of facts) and table rows under a header row.
 * No spinner, no card.
 */
export function PageSkeleton({ rows = 6, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    // A role lets the skeleton carry its label: axe refuses aria-label on a plain div, and the RFP header can be read while this still streams.
    <div role="status" className="flex w-full max-w-content-max flex-col gap-6" aria-busy="true" aria-label={label}>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="flex flex-col border-t border-border">
        <div className="h-row-head border-b border-border bg-surface-subtle" />
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex flex-col gap-1.5 border-b border-border px-(--cell-px) py-2.5">
            <Skeleton className="h-3.5" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
            <Skeleton className="h-3 w-2/5" />
          </div>
        ))}
      </div>
    </div>
  );
}
