import { Skeleton } from "@/components/ui/skeleton";

/** Design audit B17: an entry waits in its own shape, the answer beside its facts, not the Library's table. */
export default function EntryLoading() {
  return (
    <div className="flex w-full max-w-wide flex-col gap-6" aria-busy="true" aria-label="Loading this entry">
      <div className="flex flex-col gap-2 border-b border-border pb-6">
        <Skeleton className="h-6 w-2/3 max-w-xl" />
        <Skeleton className="h-3.5 w-40" />
      </div>
      <div className="grid gap-10 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Skeleton className="h-control w-16" />
            <Skeleton className="h-control w-28" />
          </div>
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-4" style={{ width: `${96 - ((i * 13) % 30)}%` }} />
          ))}
        </div>
        <div className="flex flex-col gap-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="grid grid-cols-[6rem_1fr] gap-3">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-24" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
