import { Skeleton } from "@/components/ui/skeleton";

/**
 * Audit SH-31. Settings pages are groups, not a table: a rule on the left and its controls on
 * the right, so the placeholder takes that shape instead of the root's table rows.
 */
export default function SettingsLoading() {
  return (
    <div className="@container flex w-full max-w-split flex-col gap-6" aria-busy="true" aria-label="Loading settings">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-72 max-w-full" />
        <Skeleton className="mt-2 h-8 w-80 max-w-full" />
      </div>
      <div className="flex flex-col">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-x-10 gap-y-3 border-t border-border py-6 first:border-t-0 first:pt-0 @2xl:grid-cols-[13rem_minmax(0,1fr)]">
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-44 max-w-full" />
            </div>
            <div className="flex flex-col gap-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8" style={{ width: `${60 + i * 12}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
