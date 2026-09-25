import { weekdayMonthDay } from "@/lib/format/date";
import type { Metadata } from "next";
import { formatDateTime, formatDeadline, formatDeadlineTime } from "@/components/rfp/dates";
import { ChevronRight } from "lucide-react";
import { SourcePill } from "@/components/review-link/source-pill";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichBlocks } from "@/components/tsi/rich-text";
import { countVerdicts, encode } from "@/components/tsi/governance-map";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { mapCitationMarkers, stripMarkers } from "@/components/write/citations";
import { ReviewLinkForm } from "@/components/review-link/review-form";
import { getDb } from "@/lib/domain/db";
import { plainText } from "@/lib/text/rich";
import { REVIEWER_ACTION_LABEL, resolveReviewLink, type ReviewerAction } from "@/lib/review/review-links";
import { expertQuestionFor, reviewPacketFor } from "@/lib/review/review-packet";
import type { ReviewRequestRow } from "@/lib/review/review-links";
import { ExpertAnswerForm } from "@/components/review-link/expert-answer-form";
import { RECHECK_ASK, packetEntries, parseChildToken, type PacketEntry } from "@/lib/library/recheck-packets";
import { actorName } from "@/lib/shell/people";
import { recordExpertAnswerAction, recordReviewAction } from "./actions";

export const dynamic = "force-dynamic";
// The token is the credential: keep it out of search indexes and out of Referer headers.
export const metadata: Metadata = { title: "Review request · TSI", description: "A review request from TSI.", robots: { index: false, follow: false }, referrer: "no-referrer" };

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-measure flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 sm:pt-10">
      <p className="flex items-center gap-2 text-body">
        <span className="font-semibold tracking-wide text-foreground">TSI</span>
        <span aria-hidden className="h-3.5 w-px bg-border-strong" />
        <span className="text-muted-foreground">Review request</span>
      </p>
      {children}
      <footer className="border-t border-border pt-4 text-meta text-tertiary">Your review goes only to the person who asked. Nothing here is sent anywhere else.</footer>
    </div>
  );
}

function Notice({ title, children, level = 1 }: { title: string; children?: React.ReactNode; level?: 1 | 2 }) {
  const H = level === 1 ? "h1" : "h2";
  return (
    <section className="rounded-md border border-border bg-surface p-5">
      <H className="text-title-sm font-semibold">{title}</H>
      {children && <div className="mt-1.5 text-body text-muted-foreground">{children}</div>}
    </section>
  );
}

/**
 * D-133. An expert's first touch: what this link is and what happens after they reply, in one
 * line under the ask, so nobody wonders whether the buyer sees it or whether they need an account.
 */
function FirstTouch({ who, kind }: { who: string; kind: "review" | "question" }) {
  return (
    <p className="text-meta text-pretty text-tertiary">
      {kind === "review" ? "Read the answer and its sources, then record what you think." : "Answer in your own words; a sentence or two is plenty."} No account is needed. Only {who} sees your reply, nothing here reaches the buyer, and the link closes once you&rsquo;ve replied.
    </p>
  );
}

const isPast = (iso: string | null) => !!iso && new Date(iso).getTime() < Date.now();

/** "Danielle (Dani) Smathers" goes by Dani. */
const firstName = (name: string) => /\(([^)]+)\)/.exec(name)?.[1].trim().split(/\s+/)[0] ?? name.trim().split(/\s+/)[0];

/** "Thu, Sep 25" on TSI's clock: the day a reviewer plans around. */

/**
 * docs/ui/pages/sme-packet.md and D-018. One reviewer, one item at one version. The link
 * is the credential; it can't browse anything else and it's spent once the review is recorded.
 */
export default async function ReviewLinkPage({ params }: PageProps<"/r/[token]">) {
  const { token } = await params;
  const db = getDb();
  const link = resolveReviewLink(db, token);

  if (link.state === "unknown") {
    // D-029: a recheck packet's own link lists its entries; each opens the usual review below.
    const entries = packetEntries(db, token);
    if (entries.length) return <PacketIndex db={db} entries={entries} />;
    return (
      <Frame>
        <Notice title="This review link doesn't match an open request.">Ask the person who sent it.</Notice>
      </Frame>
    );
  }

  const { request } = link;
  if (request.target_type === "sme_question" && (link.state === "open" || link.state === "completed")) return <ExpertQuestion db={db} token={token} request={request} done={link.state === "completed"} />;
  const packet = reviewPacketFor(db, request);
  const reviewer = packet.reviewer?.name ?? "the named reviewer";

  if (link.state === "revoked") {
    return (
      <Frame>
        <Notice title="This link was withdrawn.">Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }
  if (link.state === "expired") {
    return (
      <Frame>
        <Notice title="This link has expired.">It stopped working on {formatDateTime(request.expires_at)}. Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }

  const answer = packet.answer;
  const counts = countVerdicts(answer?.flags ?? []);
  const pills = new Map(packet.sources.map((s) => [s.content_item_id, s]));
  const shownLength = answer ? stripMarkers(plainText(answer.text)).length : 0;
  const overdue = request.status === "open" && isPast(request.due_at);
  const requester = actorName(request.requested_by);
  const library = request.target_type === "content_item";

  const child = parseChildToken(token);
  const siblings = child ? packetEntries(db, child.packet) : [];
  const done = siblings.filter((e) => e.link.state === "completed").length;
  // E-05: after recording, the next open entry in the packet is one tap away.
  const next = child ? (siblings.find((e) => e.index > child.index && e.link.state === "open" && !e.link.superseded) ?? siblings.find((e) => e.link.state === "open" && !e.link.superseded && e.index !== child.index)) : undefined;

  return (
    <Frame>
      {link.state === "completed" && (
        <section role="status" className="flex flex-col gap-2 rounded-md border border-border bg-gov-supports-bg p-5">
          <h2 className="text-title-sm font-semibold">
            Thanks, {firstName(reviewer)}. {firstName(requester)} sees this now.
          </h2>
          <p className="text-body text-muted-foreground">
            You recorded &ldquo;{REVIEWER_ACTION_LABEL[request.action as ReviewerAction] ?? "Reviewed"}&rdquo; on {formatDateTime(request.completed_at)}.
            {request.conditions ? ` Conditions: ${request.conditions}.` : ""} If you need to change it, ask {firstName(requester)} for a new link.
          </p>
          {siblings.length > 1 &&
            (next ? (
              <a href={`/r/${next.token}`} className="inline-flex min-h-11 items-center self-start rounded-sm bg-primary px-4 text-body font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring">
                Next: {next.title} ({next.index} of {siblings.length})
              </a>
            ) : (
              <p className="text-body">That was the last one. All {siblings.length} are done.</p>
            ))}
        </section>
      )}
      {siblings.length > 1 && (
        <a href={`/r/${child!.packet}`} className="self-start rounded-xs text-body text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring">
          Back to your {request.requested_action?.startsWith(RECHECK_ASK) ? "recheck packet" : "review list"} ({done} of {siblings.length} done)
        </a>
      )}
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {requester} at TSI asked you to {library ? "check a library answer" : "check an answer"}
          {request.due_at ? ` by ${weekdayMonthDay(request.due_at)}` : ""}
        </h1>
        <p className="text-body text-muted-foreground">
          {packet.rfp ? packet.rfp.rfp_name : (answer?.title ?? "Library entry")}
          {packet.rfp?.submission_deadline ? ` · RFP due ${formatDeadlineTime(packet.rfp.submission_deadline, packet.rfp.submission_timezone)}` : ""}
        </p>
        {overdue && <p className="text-body text-attention">This was due {formatDeadline(request.due_at, null)}. The form stays open.</p>}
        {link.state !== "completed" && <FirstTouch who={firstName(requester)} kind="review" />}
      </header>

      {request.requested_action && (
        <section aria-labelledby="ask-h" className="flex flex-col gap-1">
          <h2 id="ask-h" className="text-title-sm font-semibold">
            What {firstName(requester)} needs from you
          </h2>
          <p className="text-reading text-pretty whitespace-pre-line">{request.requested_action}</p>
        </section>
      )}

      {packet.requirement && (
        <section aria-labelledby="q-h" className="flex flex-col gap-1">
          <h2 id="q-h" className="text-title-sm font-semibold">
            The buyer&rsquo;s question{packet.requirement.label ? ` · ${packet.requirement.label}` : ""}
          </h2>
          <p className="text-reading text-pretty whitespace-pre-line">{packet.requirement.text}</p>
        </section>
      )}

      {answer ? (
        <section aria-labelledby="a-h" className="flex flex-col gap-3">
          <h2 id="a-h" className="text-title-sm font-semibold">
            {request.target_type === "response_item" ? "Our proposed answer" : "The library answer"}
          </h2>
          <div className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4 text-reading text-pretty sm:p-5">
            {/* D-060: bold, italic and lists read as formatting; markers inside each run of words. */}
            <RichBlocks
              text={answer.text}
              blockClassName=""
              leaf={(words, key) =>
                mapCitationMarkers(words, packet.sources).map((s, j) =>
                  s.kind === "text" ? (
                    <span key={`${key}-${j}`}>{s.text}</span>
                  ) : (
                    <span key={`${key}-${j}`} className="whitespace-nowrap">
                      {s.targets.map((t) => {
                        const source = pills.get(t.content_item_id);
                        return t.rank !== null && source ? (
                          <SourcePill key={t.content_item_id} source={source} />
                        ) : (
                          <span key={t.content_item_id} className="mx-px text-label-xs text-tertiary italic">
                            source
                          </span>
                        );
                      })}
                    </span>
                  ),
                )
              }
            />
          </div>
          {packet.characterLimit ? (
            <p className={shownLength > packet.characterLimit ? "text-table text-gov-contradicts" : "text-table text-muted-foreground"}>
              {shownLength.toLocaleString()} of {packet.characterLimit.toLocaleString()} characters allowed
            </p>
          ) : null}
          {answer.flags.some((f) => f.verdict === "blocked" || f.verdict === "red") && (
            <div className="flex flex-col gap-2">
              <p className="flex items-center gap-2 text-table font-semibold">
                Our checks flagged <VerdictRollup blocked={counts.blocked} contradicts={counts.contradicts} />
              </p>
              <ul className="flex flex-col gap-1.5 text-table">
                {answer.flags
                  .filter((f) => f.verdict === "blocked" || f.verdict === "red")
                  .map((f, i) => (
                    <li key={i} className="text-pretty text-muted-foreground">
                      <span className="text-foreground">&ldquo;{stripMarkers(f.claim_text)}&rdquo;</span> {f.detail}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {packet.sources.length > 0 ? (
            <details className="group rounded-md border border-border bg-surface">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-4 text-body font-medium outline-none hover:bg-surface-hover focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90" />
                What the answer is based on ({packet.sources.length})
              </summary>
              <ol className="flex flex-col divide-y divide-border border-t border-border">
                {packet.sources.map((s) => {
                  const trust = encode("trust", s.trust_status);
                  return (
                    <li key={s.content_item_id} id={`source-${s.rank}`} className="flex flex-col gap-1.5 px-4 py-3 text-table">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-tertiary tabular-nums">{s.rank}</span>
                        {/* A chip only where a source differs: approved is the norm. */}
                        {s.trust_status !== "approved_trusted" && <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />}
                      </span>
                      <span className="font-semibold text-pretty">{s.title}</span>
                      <span className="line-clamp-6 text-pretty whitespace-pre-line text-muted-foreground">{s.excerpt}</span>
                    </li>
                  );
                })}
              </ol>
            </details>
          ) : (
            request.target_type === "response_item" && <p className="text-table text-muted-foreground">No source was recorded for this answer.</p>
          )}
        </section>
      ) : (
        <Notice level={2} title="The item behind this link is gone.">
          Ask {firstName(requester)} for a new link.
        </Notice>
      )}

      {link.state === "completed" ? null : link.superseded ? (
        <Notice level={2} title={`This ${library ? "entry" : "answer"} changed after the link was made.`}>
          Ask {firstName(requester)} for a link to the new version.
        </Notice>
      ) : answer ? (
        <section className="border-t border-border pt-6">
          <ReviewLinkForm
            reviewerName={reviewer}
            answerText={answer.text}
            sources={packet.sources.map((x) => ({ content_item_id: x.content_item_id, rank: x.rank }))}
            domains={packet.domains}
            unsupportedFirst={packet.sources.length === 0 && request.target_type === "response_item"}
            isLibraryItem={library}
            record={recordReviewAction.bind(null, token)}
          />
        </section>
      ) : null}
    </Frame>
  );
}

/**
 * Audit E-01. An expert's question link: the ask first, then the buyer's question and the answer
 * so far for context, then one field for their answer. Recording spends the link.
 */
function ExpertQuestion({ db, token, request, done }: { db: ReturnType<typeof getDb>; token: string; request: ReviewRequestRow; done: boolean }) {
  const p = expertQuestionFor(db, request);
  const requester = actorName(request.requested_by);
  const who = firstName(p.reviewer?.name ?? "there");
  const overdue = !done && isPast(request.due_at);
  if (!p.question) {
    return (
      <Frame>
        <Notice title="The question behind this link is gone.">Ask {firstName(requester)} for a new link.</Notice>
      </Frame>
    );
  }
  return (
    <Frame>
      {done && (
        <section role="status" className="flex flex-col gap-2 rounded-md border border-border bg-gov-supports-bg p-5">
          <h2 className="text-title-sm font-semibold">
            Thanks, {who}. {firstName(requester)} sees your answer now.
          </h2>
          {p.question.answer_text && <p className="text-body whitespace-pre-line text-pretty text-muted-foreground">&ldquo;{p.question.answer_text}&rdquo;</p>}
          <p className="text-body text-muted-foreground">
            Recorded {formatDateTime(request.completed_at)}. If you need to add something, ask {firstName(requester)} for a new link.
          </p>
        </section>
      )}
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {requester} at TSI has a question for you{request.due_at ? `, by ${weekdayMonthDay(request.due_at)}` : ""}
        </h1>
        {p.rfp && (
          <p className="text-body text-muted-foreground">
            For {p.rfp.rfp_name}
            {p.rfp.submission_deadline ? ` · RFP due ${formatDeadlineTime(p.rfp.submission_deadline, p.rfp.submission_timezone)}` : ""}
          </p>
        )}
        {overdue && <p className="text-body text-attention">This was due {formatDeadline(request.due_at, null)}. The form stays open.</p>}
        {!done && <FirstTouch who={firstName(requester)} kind="question" />}
      </header>

      <section aria-labelledby="ask-h" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4 sm:p-5">
        <h2 id="ask-h" className="text-title-sm font-semibold text-pretty">
          {p.question.subject}
        </h2>
        <p className="text-reading whitespace-pre-line text-pretty">{p.question.body}</p>
      </section>

      {p.requirement && (
        <section aria-labelledby="q-h" className="flex flex-col gap-1">
          <h2 id="q-h" className="text-title-sm font-semibold">
            The buyer&rsquo;s question{p.requirement.label ? ` · ${p.requirement.label}` : ""}
          </h2>
          <p className="text-reading whitespace-pre-line text-pretty">{p.requirement.text}</p>
        </section>
      )}

      {p.draft && (
        <details className="group rounded-md border border-border bg-surface">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-4 text-body font-medium outline-none hover:bg-surface-hover focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90" />
            Our answer so far (version {p.draft.version})
          </summary>
          <div className="flex flex-col gap-4 border-t border-border p-4 text-reading text-pretty">
            <RichBlocks text={stripMarkers(p.draft.text)} blockClassName="" />
          </div>
        </details>
      )}

      {!done && (
        <section className="border-t border-border pt-6">
          <ExpertAnswerForm firstName={who} record={recordExpertAnswerAction.bind(null, token)} />
        </section>
      )}
    </Frame>
  );
}

/** D-029. The packet link: who it's for, and each entry with whether it's done. */
function PacketIndex({ db, entries }: { db: ReturnType<typeof getDb>; entries: PacketEntry[] }) {
  const first = entries[0].link;
  const request = first.state === "unknown" ? null : first.request;
  const reviewer = request ? (reviewPacketFor(db, request).reviewer?.name ?? "the named reviewer") : "the named reviewer";
  const done = entries.filter((e) => e.link.state === "completed").length;
  const due = request?.due_at ? formatDeadline(request.due_at, null) : null;
  const state = (e: PacketEntry) =>
    e.link.state === "completed" ? "Done" : e.link.state === "expired" ? "Expired" : e.link.state === "revoked" ? "Withdrawn" : e.link.state !== "unknown" && e.link.superseded ? "Changed since" : "To review";
  // D-048: a packet sent from the Library in bulk carries the sender's ask instead of the recheck wording.
  const recheck = !request || request.requested_action?.startsWith(RECHECK_ASK);
  const ask = request?.requested_action?.replace(/\s*It is \d+ of \d+ in this review\.$/, "");
  return (
    <Frame>
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-semibold text-pretty">{recheck ? "Your library recheck" : "Your library review"}</h1>
        <p className="text-body text-muted-foreground">
          For {reviewer} · {done} of {entries.length} done{due ? ` · due ${due}` : ""}
        </p>
      </header>
      <p className="text-reading text-pretty">
        {recheck
          ? "These library answers are due for their periodic recheck. Open each one: approve it if it still holds, or edit it if something changed. Each takes a minute."
          : `${ask ? `${ask} ` : ""}Open each one: approve it if it holds, or edit it if something needs to change.`}
      </p>
      <ol className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
        {entries.map((e) => (
          <li key={e.index} className="flex items-center gap-3 px-4 py-3 text-body">
            <span className="w-5 shrink-0 text-tertiary tabular-nums">{e.index}</span>
            <a href={`/r/${e.token}`} className="min-w-0 flex-1 truncate rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {e.title}
            </a>
            <span className={state(e) === "Done" ? "text-foreground" : "text-muted-foreground"}>{state(e)}</span>
          </li>
        ))}
      </ol>
    </Frame>
  );
}
