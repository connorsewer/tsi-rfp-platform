import { Cpu } from "lucide-react";
import Link from "@/components/ui/link";
import { buttonVariants } from "@/components/ui/button";
import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import type { DoneItem, NextItem, RfpOverview } from "@/lib/rfp/overview";
import { openLead, type OpenLead, type OpenLine } from "@/lib/rfp/open-work-lines";
import { cn } from "@/lib/utils";

/** The viewer's first own act on this RFP, in Today's order: the "Your move" card. */
export function yourMove(next: RfpOverview["next"]): NextItem | null {
  return next.items.find((a) => a.yours) ?? null;
}

/** D-481, D-618: what leads Overview. The person's own move (the header chip's act) first; without one, open work's next line. */
export function overviewLead(next: RfpOverview["next"], closed: boolean, open: { lines: readonly OpenLine[]; next: OpenLine | null } | null, viewer: ReadonlySet<string>): { move: NextItem | null; lead: OpenLead | null } {
  const move = closed ? null : yourMove(next);
  return { move, lead: open && !move ? openLead(open.lines, open.next, viewer) : null };
}

/**
 * The lead's sub-line: when the act is due, then its detail. The RFP header owns the deadline (DESIGN rule 6), so an
 * act with no due date of its own leaves the date out rather than print "No deadline" under a header that has one.
 * D-332: late reads in the app's one way ("Late 7 days"), as words: the header's chip is this page's late mark.
 */
export function leadSub(item: Pick<NextItem, "when" | "detail">): string | null {
  const when = item.when === "No deadline" ? null : item.when;
  const line = [when, item.detail].filter(Boolean).join(" · ");
  return line ? line[0].toUpperCase() + line.slice(1) : null;
}

/**
 * DESIGN.md rule 3 (D-292, PR 4): the page's lead, the answer to "what needs me here?". The person's move leads at the
 * `lead` role, the largest type on the page (above the RFP's 22 px name), with its one primary act; blue marks it as theirs and the button
 * stays ink. With no move of theirs the RFP's next open act leads, quiet, with a link; closed, the outcome does, signed.
 * The rest of their queue is Today's (app-map): the lead says how many more wait on this RFP and links there.
 */
export function Lead({ label, title, sub, act, more = 0, yours }: { label: string; title: React.ReactNode; sub?: React.ReactNode; act?: { label: string; href: string; primary: boolean }; more?: number; yours: boolean }) {
  return (
    <section aria-labelledby="ov-lead" data-lead className="flex min-w-0 flex-col gap-2 pb-2">
      <p className={cn("flex items-center gap-2 text-meta font-semibold", yours ? "text-blue-text" : "text-muted-foreground")}>
        {yours && <span aria-hidden className="size-1.5 rounded-full bg-activity" />}
        {label}
      </p>
      <h2 id="ov-lead" className="max-w-[40ch] text-lead-sm font-semibold text-balance @xl:text-lead">
        {title}
      </h2>
      {sub && <p className="max-w-measure text-body text-pretty text-muted-foreground">{sub}</p>}
      {act &&
        (act.primary ? (
          // The act's own button, named by the act's page; on a phone it takes the width and 44 px (rule 11).
          <Link href={act.href} className={cn(buttonVariants(), "mt-2 h-auto min-h-9 w-fit py-1.5 whitespace-normal @max-xl:min-h-11 @max-xl:w-full")}>
            {act.label}
          </Link>
        ) : (
          <TextLink href={act.href} className="mt-1 w-fit text-table">
            {act.label}
          </TextLink>
        ))}
      {more > 0 && (
        <p className="text-meta text-muted-foreground">
          {more} more of yours on this RFP · <TextLink href="/today">Today</TextLink>
        </p>
      )}
    </section>
  );
}

/** D-193 section 6. Recent activity: the milestones on the record, newest first, each signed by who did it, in a card (rule 4, D-299). */
export function RecentActivity({ done, rfpId }: { done: DoneItem[]; rfpId: string }) {
  if (!done.length) return null;
  return (
    <Card id="ov-done" title="Recent activity" meta={<TextLink href={`/rfps/${rfpId}/timeline`}>All activity</TextLink>} bodyClassName="p-4">
      <ol className="flex flex-col gap-3">
        {done.map((d) => (
          <li key={d.sequence} className="flex items-start gap-2.5">
            {d.actorId ? (
              <Avatar name={d.who} id={d.actorId} size="md" decorative />
            ) : (
              <span aria-hidden className="inline-grid size-[22px] shrink-0 place-items-center rounded-full bg-surface-hover text-muted-foreground">
                <Cpu className="size-3" />
              </span>
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-table text-pretty">{d.what}</span>
              <span className="truncate text-meta text-muted-foreground">
                {d.who} · <span className="tabular-nums">{monthDay(d.at)}</span>
              </span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
