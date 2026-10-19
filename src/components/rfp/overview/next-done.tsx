import { Cpu } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import type { DoneItem, NextItem, RfpOverview } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";

/** The viewer's first own act on this RFP, in Today's order: the "Your move" card. */
export function yourMove(next: RfpOverview["next"]): NextItem | null {
  return next.items.find((a) => a.yours) ?? null;
}

/**
 * DESIGN.md rule 3 (D-206): on Overview the person's move may also stand as a card at the top of the
 * side column, with the act's button. Blue marks it as theirs; the button is ink, never blue. The rest
 * of their queue is Today's (app-map): the card says how many more wait on this RFP and links there.
 */
export function YourMove({ move, more = 0, id = "ov-move" }: { move: NextItem; more?: number; id?: string }) {
  return (
    // A card with no band: its heading is the blue "Your move" label.
    <Card attrs={{ "aria-labelledby": id }} bodyClassName="flex flex-col gap-2 p-4">
      <h2 id={id} className="flex items-center gap-2 text-meta font-semibold text-blue-text">
        <span aria-hidden className="size-1.5 rounded-full bg-activity" />
        Your move
      </h2>
      <p className="text-meta text-pretty text-muted-foreground">{[move.when, move.detail].filter(Boolean).join(" · ")}</p>
      {/* The act's own button: its words are the act's. */}
      <Link href={move.href} className={cn(buttonVariants({ size: "sm" }), "mt-1 h-auto min-h-7 w-fit py-1 whitespace-normal")}>
        {move.title}
      </Link>
      {more > 0 && (
        <p className="text-meta text-muted-foreground">
          {more} more of yours on this RFP · <TextLink href="/today">Today</TextLink>
        </p>
      )}
    </Card>
  );
}

/** D-193 section 6. Recent activity: the milestones on the record, newest first, each signed by who did it. */
export function RecentActivity({ done, rfpId }: { done: DoneItem[]; rfpId: string }) {
  if (!done.length) return null;
  return (
    <Card id="ov-done" title="Recent activity" meta={<TextLink href={`/rfps/${rfpId}/timeline`}>All activity</TextLink>}>
      <ol className="flex flex-col divide-y divide-divider">
        {done.map((d) => (
          <li key={d.sequence} className="flex items-start gap-2.5 px-4 py-2.5">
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
