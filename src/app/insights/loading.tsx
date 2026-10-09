import { Skeleton } from "@/components/ui/skeleton";

/** Design audit B17: Insights waits in its own shape, four figures over two charts, not a table. */
export default function InsightsLoading() {
  return (
    <div className="flex w-full max-w-wide flex-col gap-8" aria-busy="true" aria-label="Loading insights">
      <Skeleton className="h-6 w-32" />
      <div className="grid grid-cols-2 gap-6 border-y border-border py-5 @4xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-36 max-w-full" />
          </div>
        ))}
      </div>
      <div className="grid gap-10 @4xl:grid-cols-2">
        {[0, 1].map((chart) => (
          <div key={chart} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-64 max-w-full" />
            </div>
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="grid grid-cols-[7rem_1fr] items-center gap-4">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-2.5" style={{ width: `${90 - ((i * 23) % 60)}%` }} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
