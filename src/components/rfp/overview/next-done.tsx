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
 * side column, with the act's button. Blue marks it as theirs; the button is ink, never blue.
 */
export function YourMove({ move, id = "ov-move" }: { move: NextItem; id?: string }) {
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
    </Card>
  );
}

/**
 * D-193 section 6. Next up: the RFP's open acts across its people, in Today's order, each a link to
 * the page that owns it; the viewer's own carry the rail's blue dot and say "yours". Overdue and
 * today are neutral bold. The act in the Your move card isn't listed twice.
 */
export function NextUp({ next, rfpId, skip }: { next: RfpOverview["next"]; rfpId: string; skip?: string | null }) {
  const items = next.items.filter((a) => a.id !== skip);
  if (!items.length && !next.waiting && next.more === 0) return null;
  return (
    <Card id="ov-next" title="Next up">
      {items.length > 0 && (
        <ul className="flex flex-col divide-y divide-divider">
          {items.map((a) => (
            <li key={a.id}>
              <Link
                href={a.href}
                aria-label={`${a.title}${a.yours ? ", yours" : ""}. ${a.when}. ${a.where}`}
                className="flex min-w-0 flex-col gap-0.5 px-4 py-2.5 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2"
              >
                <span className="flex items-center gap-1.5 text-table">
                  {a.yours && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-activity" />}
                  <span className="truncate font-medium">{a.title}</span>
                </span>
                <span className="truncate text-meta text-muted-foreground">
                  <span className={cn("tabular-nums", a.now && "font-semibold text-foreground")}>{a.when}</span>
                  {[a.detail, a.where].filter(Boolean).map((x) => ` · ${x}`)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(next.waiting || next.more > 0) && (
        <div className={cn("flex flex-col gap-1 px-4 py-2.5", items.length > 0 && "border-t border-divider")}>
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
        </div>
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
