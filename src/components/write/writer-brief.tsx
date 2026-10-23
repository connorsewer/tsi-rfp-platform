import { cn } from "@/lib/utils";
import { NotebookPen } from "lucide-react";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import type { WriterBrief } from "@/lib/write/brief";
import { TextLink } from "@/components/tsi/text-link";

const HEAD = "text-meta font-semibold text-secondary-text";

/**
 * Writer view W1: the brief at the top of the Document's outline, and beside a writer's acts on Today. Who the bid is for and when
 * it is due, the notes every answer follows and the win themes, so nobody opens Triage or Plan
 * to learn what the bid is. Each part links to where it is edited.
 */
export function WriterBriefCard({
  brief,
  due = true,
  yours = null,
  bare = false,
  inline = false,
  lead,
  className,
}: {
  brief: WriterBrief;
  /** Off where the page already shows the deadline (Today's head). */
  due?: boolean;
  /** The person's own questions on the Document, so the brief says what to do first. */
  yours?: { count: number; undrafted: number } | null;
  /** In the Document's outline rail, a plain block with its own heading; everywhere else a card with a band. */
  bare?: boolean;
  /** D-7: one quiet line (who is on it, the notes, the themes) with a link to each, above the page when there is no outline rail. */
  inline?: boolean;
  /** Inline only: the page's own count ("82 not drafted"), first on the one counts line. */
  lead?: React.ReactNode;
  className?: string;
}) {
  const facts = [brief.bid_as ? `${brief.buyer} · bid as ${brief.bid_as}` : brief.buyer, due && `Due ${brief.due}`, brief.owner && `Deal owner ${brief.owner}`].filter((f): f is string => !!f);
  const assigned = yours && (
    <>
      Assigned to you: {yours.count}
      {yours.undrafted ? `, ${yours.undrafted} not drafted` : yours.count === 1 ? ", drafted" : ", all drafted"}
    </>
  );
  // In the card, the due date is already on the page (the RFP header, Today's head); the client isn't, so it stays.
  const cardFacts = [brief.bid_as ? `${brief.buyer} · bid as ${brief.bid_as}` : brief.buyer, brief.owner && `Deal owner ${brief.owner}`].filter((f): f is string => !!f);
  const lines = (list: string[]) => list.map((f) => (
    <span key={f} className="text-pretty text-tertiary">
      {f}
    </span>
  ));
  const body = (
    <>
      {!brief.notes && !brief.themes.length ? (
        // Change 11: with neither set, one empty state says so and links to both.
        <EmptyState
          icon={NotebookPen}
          className="py-0"
          title="No notes for every answer and no win themes yet."
          action={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
              <TextLink href={brief.notes_href}>Add notes</TextLink>
              <TextLink href={brief.themes_href}>Set themes in the plan</TextLink>
            </span>
          }
        />
      ) : (
      <>
      <div className="flex flex-col gap-1">
        <h3 className={HEAD}>Notes for every answer</h3>
        {brief.notes ? <p className="line-clamp-6 text-pretty whitespace-pre-line text-secondary-text">{brief.notes}</p> : <EmptyState variant="inline" className="py-0 text-meta" title="None yet." />}
        <TextLink href={brief.notes_href} className="w-fit">
          {brief.notes ? "Edit" : "Add notes"}
        </TextLink>
      </div>
      <div className="flex flex-col gap-1">
        <h3 className={HEAD}>
          Win themes{brief.themes_from === "drafted" && <span className="font-normal text-tertiary"> · drafted, not yet saved</span>}
        </h3>
        {brief.themes.length ? (
          <ul className="flex flex-col gap-1">
            {brief.themes.map((t) => (
              <li key={t} className="flex gap-1.5 text-pretty text-secondary-text">
                <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-tertiary" />
                {t}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState variant="inline" className="py-0 text-meta" title="None yet." />
        )}
        <TextLink href={brief.themes_href} className="w-fit">
          {brief.themes_from === "kickoff" ? "Edit in the plan" : "Set them in the plan"}
        </TextLink>
      </div>
      </>
      )}
    </>
  );
  if (inline) {
    // Design MUST 2: the counts on one muted line, the two edits on a quiet link row under it.
    const themes = brief.themes.length;
    return (
      <div className={cn("flex flex-col gap-1 text-meta", className)}>
        <p className="min-w-0 text-pretty text-tertiary tabular-nums">
          {lead && <>{lead} · </>}
          {assigned && <>{assigned} · </>}
          <span>{brief.notes ? `Notes: ${brief.notes.split("\n")[0]}` : "No notes for every answer"}</span>
          {" · "}
          {themes ? `${themes} win ${themes === 1 ? "theme" : "themes"}` : "No win themes"}
        </p>
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <TextLink href={brief.notes_href}>{brief.notes ? "Edit notes" : "Add notes"}</TextLink>
          <TextLink href={brief.themes_href}>{themes ? "Edit themes in the plan" : "Set themes in the plan"}</TextLink>
        </p>
      </div>
    );
  }
  if (!bare)
    return (
      <Card id="brief-card-h" title="The brief" meta={assigned} className={className} bodyClassName="flex flex-col gap-3 p-4 text-meta">
        {cardFacts.length > 0 && <div className="flex flex-col gap-0.5">{lines(cardFacts)}</div>}
        {body}
      </Card>
    );
  return (
    <section aria-labelledby="brief-h" className={cn("flex flex-col gap-3 text-meta", className)}>
      <div className="flex flex-col gap-0.5">
        <h2 id="brief-h" className="text-table font-semibold">
          The brief
        </h2>
        {assigned && <span className="text-pretty text-secondary-text">{assigned}</span>}
        {lines(facts)}
      </div>
      {body}
    </section>
  );
}
