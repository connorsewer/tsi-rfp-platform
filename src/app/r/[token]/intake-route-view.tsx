import { weekdayMonthDay } from "@/lib/format/date";
import { formatDateTime } from "@/components/rfp/dates";
import { RouteAnswerForm } from "@/components/review-link/route-answer-form";
import type { Db } from "@/lib/domain/db";
import { ROUTE_ANSWER_LABEL, routeBrief, routeStatus, type RouteAnswer } from "@/lib/intake/route-link";
import type { ReviewRequestRow } from "@/lib/review/review-links";
import { actorName } from "@/lib/shell/people";
import { people } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { Frame, Notice, firstName, isPast } from "./frame";
import { recordRouteAnswerAction } from "./actions";

const LINK = "rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring";

/**
 * D-176. A routed intake item, for the person it went to: everything the team knows about it,
 * the files, and one question. No account; the link is the credential and closes once answered.
 */
export function IntakeRouteView({ db, token, request, state }: { db: Db; token: string; request: ReviewRequestRow; state: "open" | "completed" | "revoked" | "expired" }) {
  const requester = actorName(request.requested_by);
  const from = firstName(requester);
  if (state === "revoked") {
    return (
      <Frame>
        <Notice title="This link was replaced or withdrawn.">Ask {from} for the newest one.</Notice>
      </Frame>
    );
  }
  if (state === "expired") {
    return (
      <Frame>
        <Notice title="This link has expired.">It stopped working on {formatDateTime(request.expires_at)}. Ask {from} for a new one.</Notice>
      </Frame>
    );
  }
  const brief = routeBrief(db, request.target_id);
  if (!brief) {
    return (
      <Frame>
        <Notice title="The item behind this link is gone.">Ask {from} about it.</Notice>
      </Frame>
    );
  }
  const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, request.reviewer_person_id)).get()?.name ?? "there";
  const done = state === "completed";
  const facts = ([
    ["Buyer", brief.buyer],
    ["Came from", brief.where],
    ["Solicitation", brief.solicitation],
    ["Responses due", brief.due],
    ["Notice", brief.notice_url ? <a href={brief.notice_url} target="_blank" rel="noreferrer" className={LINK}>Open the buyer&rsquo;s notice</a> : null],
    ["Our read", brief.read],
    ["Past bids like this", brief.fit],
  ] as Array<[string, React.ReactNode]>).filter((f) => !!f[1]);
  const note = routeStatus(db, request.target_id)?.reason ?? null;
  return (
    <Frame>
      {done && (
        <section role="status" className="flex flex-col gap-2 rounded-md border border-border bg-surface-subtle p-5">
          <h2 className="text-title-sm font-semibold">
            Thanks, {firstName(person)}. {from} has your answer.
          </h2>
          <p className="text-body text-muted-foreground">
            You said &ldquo;{ROUTE_ANSWER_LABEL[request.action as RouteAnswer] ?? "answered"}&rdquo; on {formatDateTime(request.completed_at)}
            {request.reason ? `: ${request.reason}` : "."} If something changes, tell {from} directly.
          </p>
        </section>
      )}
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {requester} at TSI routed an opportunity to you{request.due_at && !done ? `, for an answer by ${weekdayMonthDay(request.due_at)}` : ""}
        </h1>
        {!done && isPast(request.due_at) && <p className="text-body text-attention">This was due {weekdayMonthDay(request.due_at!)}. You can still answer.</p>}
        {!done && (
          <p className="text-meta text-pretty text-tertiary">
            Read what we know, then say whether TSI should pursue it. No account is needed. Only the TSI team sees your answer, nothing here reaches the buyer, and the link closes once you&rsquo;ve answered.
          </p>
        )}
      </header>

      {note && (
        <section aria-labelledby="note-h" className="flex flex-col gap-1">
          <h2 id="note-h" className="text-title-sm font-semibold">
            From {from}
          </h2>
          <p className="text-reading text-pretty whitespace-pre-line">{note}</p>
        </section>
      )}

      <section aria-labelledby="what-h" className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4 sm:p-5">
        <h2 id="what-h" className="text-title-sm font-semibold text-pretty">
          {brief.subject}
        </h2>
        {facts.length > 0 && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-table text-muted-foreground">{k}</dt>
                <dd className="mb-2 text-body text-pretty sm:mb-0">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {(brief.files.length > 0 || brief.portal_documents.length > 0) && (
        <section aria-labelledby="files-h" className="flex flex-col gap-2">
          <h2 id="files-h" className="text-title-sm font-semibold">
            Files
          </h2>
          <ul className="flex flex-col gap-1.5 text-body">
            {brief.files.map((f) => (
              <li key={f.checksum}>
                <a href={`/r/${token}/file/${f.checksum}`} target="_blank" rel="noreferrer" className={LINK}>
                  {f.name}
                </a>
              </li>
            ))}
            {brief.portal_documents.map((d) => (
              <li key={d.url}>
                <a href={d.url} target="_blank" rel="noreferrer" className={LINK}>
                  {d.label}
                </a>{" "}
                <span className="text-muted-foreground">(on the buyer&rsquo;s portal)</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {brief.notes && (
        <details className="rounded-md border border-border bg-surface">
          <summary className="flex min-h-11 cursor-pointer items-center rounded-md px-4 text-body outline-none hover:bg-surface-hover focus-visible:focus-ring">The notice as it came in</summary>
          <p className="px-4 pb-4 text-body whitespace-pre-line text-pretty">{brief.notes}</p>
        </details>
      )}

      {!done && <RouteAnswerForm firstName={firstName(person)} record={recordRouteAnswerAction.bind(null, token)} />}
    </Frame>
  );
}
