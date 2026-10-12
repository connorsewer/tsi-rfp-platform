import Link from "next/link";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import type { DoneItem, RfpOverview } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";

/**
 * D-193 section 6. Next up: the RFP's open acts across its people, in Today's order, each a link to
 * the page that owns it; the viewer's own carry the rail's blue dot and say "yours" (C9). Overdue and
 * today are neutral bold. Done: the milestones on the record, newest first, one dot shape.
 */
export function NextAndDone({ next, done, rfpId }: { next: RfpOverview["next"]; done: DoneItem[]; rfpId: string }) {
  const hasNext = next.items.length > 0 || !!next.waiting;
  if (!hasNext && !done.length) return null;
  return (
    <div className="grid gap-8 @4xl:grid-cols-2">
      {hasNext && (
        <section aria-labelledby="ov-next" className="flex min-w-0 flex-col gap-2">
          <h2 id="ov-next" className="text-table font-semibold">
            Next up
          </h2>
          <ul className="flex flex-col divide-y divide-border">
            {next.items.map((a) => (
              <li key={a.id}>
                <Link
                  href={a.href}
                  aria-label={`${a.title}${a.yours ? ", yours" : ""}. ${a.when}. ${a.where}`}
                  className="-mx-2 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 rounded-sm px-2 py-2 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring @max-md:grid-cols-1"
                >
                  <span className={cn("text-meta whitespace-nowrap tabular-nums", a.now ? "font-semibold text-foreground" : "text-muted-foreground")}>{a.when}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5 text-table">
                      {a.yours && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-activity" />}
                      <span className="truncate">{a.title}</span>
                    </span>
                    <span className="truncate text-meta text-muted-foreground">{[a.detail, a.where].filter(Boolean).join(" · ")}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {next.waiting && (
            <p className="text-meta text-muted-foreground">
              Waiting on others: <TextLink href={`/rfps/${rfpId}/review`}>{next.waiting}</TextLink>
            </p>
          )}
          {next.more > 0 && (
            <TextLink href="/today" className="w-fit text-table">
              {next.more} more open {next.more === 1 ? "item" : "items"} on Today
            </TextLink>
          )}
        </section>
      )}
      {done.length > 0 && (
        <section aria-labelledby="ov-done" className="flex min-w-0 flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="ov-done" className="text-table font-semibold">
              Done
            </h2>
            <TextLink href={`/rfps/${rfpId}/timeline`} className="text-table">
              All activity
            </TextLink>
          </div>
          <ol className="relative flex flex-col pl-4 before:absolute before:top-3 before:bottom-3 before:left-[3px] before:w-px before:bg-border-strong">
            {done.map((d) => (
              <li key={d.sequence} className="relative flex items-baseline justify-between gap-3 py-1.5">
                <span aria-hidden className="absolute top-[11px] -left-4 size-[7px] rounded-full border-[1.5px] border-tertiary bg-surface" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-table">{d.what}</span>
                  <span className="truncate text-meta text-muted-foreground">{d.who}</span>
                </span>
                <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{monthDay(d.at)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
