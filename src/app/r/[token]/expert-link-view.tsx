import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { Card } from "@/components/tsi/card";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { weekdayMonthDay } from "@/lib/format/date";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import {
  deskEntries,
  deskHeader,
  deskLapsed,
  type DeskEntry,
  type DeskRow,
} from "@/lib/review/expert-desk";
import { resolveReviewLink } from "@/lib/review/review-links";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { eq } from "drizzle-orm";
import { ReviewEntry } from "./entry-view";
import { Frame, Notice, firstName, isPast } from "./frame";

/**
 * D-212. An expert's one link for one RFP: every question and answer review routed to them on it,
 * with the way into each and back. `?entry=<id>` opens one on the usual page, with the way back to
 * this list and on to the next. It is the credential for exactly what is routed to this person on
 * this RFP and nothing else; each answer is recorded through that item's own request, as them.
 */
export function ExpertLinkPage({
  db,
  desk,
  token,
  entry,
}: {
  db: Db;
  desk: DeskRow;
  token: string;
  entry: string | null;
}) {
  const requester = firstName(actorName(desk.created_by));
  if (desk.status === "revoked") {
    return (
      <Frame>
        <Notice title="This link was replaced.">
          Ask {requester} for the new one.
        </Notice>
      </Frame>
    );
  }
  if (deskLapsed(desk)) {
    return (
      <Frame>
        <Notice title="This link has expired.">
          It stopped working on {formatDateTime(desk.expires_at)}. Ask{" "}
          {requester} for a new one.
        </Notice>
      </Frame>
    );
  }
  const entries = deskEntries(db, desk, token);
  const picked = entry
    ? entries.find((e) => e.path.endsWith(`?entry=${entry}`))
    : undefined;
  if (picked) {
    const link = resolveReviewLink(db, picked.token);
    if (link.state !== "unknown")
      return (
        <ReviewEntry
          db={db}
          token={picked.token}
          link={link}
          nav={{ packet: token, entries, index: picked.index, expert: true }}
        />
      );
  }
  return (
    <ExpertList db={db} desk={desk} entries={entries} requester={requester} />
  );
}

const waiting = (e: DeskEntry) => e.link.state === "open" && !e.link.superseded;

function stateOf(e: DeskEntry): string {
  if (e.link.state === "completed") return "Done";
  if (e.link.state === "expired") return "Expired";
  if (e.link.state !== "unknown" && e.link.superseded) return "Changed since";
  return e.due_at
    ? `${isPast(e.due_at) ? "Was due" : "Due"} ${weekdayMonthDay(e.due_at)}`
    : "Waiting";
}

function ExpertList({
  db,
  desk,
  entries,
  requester,
}: {
  db: Db;
  desk: DeskRow;
  entries: DeskEntry[];
  requester: string;
}) {
  const rfp = db
    .select({
      name: rfp_opportunities.rfp_name,
      due: rfp_opportunities.submission_deadline,
      zone: rfp_opportunities.submission_timezone,
    })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, desk.rfp_id))
    .get();
  const name = deskHeader(db, desk) ?? "the named reviewer";
  const todo = entries.filter(waiting);
  const rest = entries.filter((e) => !waiting(e));
  const row = (e: DeskEntry) => (
    <li
      key={e.token}
      className="flex flex-col gap-1 px-4 py-3 text-body sm:flex-row sm:items-center sm:gap-3"
    >
      <span className="min-w-0 flex-1">
        <a href={e.path} className={cn(LINK_ALONE, "line-clamp-2")}>
          {e.title}
        </a>
        <span className="block text-meta text-muted-foreground">
          {e.kind === "question" ? "Question" : "Answer to check"}
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 text-meta sm:text-body",
          waiting(e) ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {stateOf(e)}
      </span>
    </li>
  );
  return (
    <Frame>
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {todo.length
            ? `${requester} at TSI has ${todo.length === 1 ? "1 thing" : `${todo.length} things`} for you`
            : `Your link from ${requester} at TSI`}
        </h1>
        <p className="text-body text-muted-foreground">
          For {firstName(name)} · {rfp?.name ?? "this RFP"}
          {rfp?.due
            ? ` · RFP due ${formatDeadlineTime(rfp.due, rfp.zone)}`
            : ""}
        </p>
        <p className="text-meta text-pretty text-tertiary">
          Open each one and reply in your own words. No account is needed. Only{" "}
          {requester} sees your replies, and nothing here reaches the buyer. New
          ones appear here as they come, so keep this link.
        </p>
      </header>
      {todo.length > 0 ? (
        <Card id="todo-h" title="Waiting for you" meta={todo.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {todo.map(row)}
          </ol>
        </Card>
      ) : (
        <Notice level={2} title="Nothing is waiting for you.">
          {requester} will add anything new here.
        </Notice>
      )}
      {rest.length > 0 && (
        <Card id="rest-h" title="Done or closed" meta={rest.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {rest.map(row)}
          </ol>
        </Card>
      )}
    </Frame>
  );
}
