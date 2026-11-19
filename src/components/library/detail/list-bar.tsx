import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "@/components/ui/link";
import { buttonVariants } from "@/components/ui/button";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cleanupListWords } from "@/lib/library/cleanup-lists";
import type { ListPlace, ListStep } from "@/lib/library/list-place";
import { entryHref } from "@/lib/library/reading";
import { fmt } from "@/lib/library/labels";

/**
 * D-258 part 4. An entry opened from a cleanup list says where it sits and steps to the entry
 * either side, so a list is worked here as well as in the Library's preview. Once its flag is
 * settled it says so, and Next opens the entry that took its place.
 */
export function ListBar({ place }: { place: ListPlace }) {
  const href = (s: ListStep) => entryHref(s.id, [], { list: place.list, at: s.at, sort: place.sort, grouped: place.grouped, next: s.after });
  const back = `/content?list=${encodeURIComponent(place.list)}${place.sort ? `&sort=${place.sort}` : ""}`;
  return (
    <nav aria-label="Cleanup list" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-surface-subtle px-4 py-2 text-table">
      <Link href={back} className={LINK_ALONE}>
        {cleanupListWords([place.list])}
      </Link>
      <span role="status" className="text-muted-foreground tabular-nums">
        {place.at !== null ? `entry ${fmt(place.at + 1)} of ${fmt(place.total)}` : place.total ? `Resolved, removed from the list · ${fmt(place.total)} left` : "Resolved · the list is done"}
      </span>
      <span className="ml-auto flex items-center gap-2">
        {place.prev && (
          <Link href={href(place.prev)} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            <ChevronLeft aria-hidden />
            Previous
          </Link>
        )}
        {place.next && (
          <Link href={href(place.next)} className={buttonVariants({ variant: place.at === null ? "default" : "secondary", size: "sm" })}>
            Next
            <ChevronRight aria-hidden />
          </Link>
        )}
      </span>
    </nav>
  );
}
