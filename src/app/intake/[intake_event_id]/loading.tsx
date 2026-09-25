import { Skeleton } from "@/components/ui/skeleton";

/**
 * Audit SH-31. Intake detail is list-detail: the queue on the left, one item on the right.
 * The placeholder keeps that shape so the page doesn't jump from a table to a split.
 */
export default function IntakeDetailLoading() {
  return (
    <div data-bleed className="flex h-full min-h-0" aria-busy="true" aria-label="Loading this intake item">
      <aside className="hidden w-[360px] shrink-0 flex-col border-r border-border @3xl:flex">
        <div className="px-4 pt-4 pb-2">
          <Skeleton className="h-5 w-20" />
        </div>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex flex-col gap-1.5 border-b border-border px-4 py-2.5">
            <Skeleton className="h-3.5" style={{ width: `${60 + ((i * 17) % 30)}%` }} />
            <Skeleton className="h-3 w-2/5" />
          </div>
        ))}
      </aside>
      <div className="min-h-0 flex-1 px-6 pt-5">
        <div className="flex max-w-measure flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-5 w-40" />
          </div>
          <div className="flex flex-col gap-2">
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-4/5" />
          </div>
        </div>
      </div>
    </div>
  );
}
