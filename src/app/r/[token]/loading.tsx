import { Skeleton } from "@/components/ui/skeleton";

/**
 * Design audit B17: the expert's packet is phone-first and has no app frame, so it waits as its
 * own narrow column of cards, not the desktop table skeleton.
 */
export default function PacketLoading() {
  return (
    <div className="mx-auto flex max-w-measure flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 sm:pt-10" aria-busy="true" aria-label="Loading your review request">
      <Skeleton className="h-4 w-40" />
      {[0, 1].map((card) => (
        <div key={card} className="flex flex-col gap-2.5 rounded-md border border-border bg-surface p-5">
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-4/5" />
        </div>
      ))}
    </div>
  );
}
