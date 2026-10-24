import { LeadInNote } from "@/components/write/lead-in-note";
import { ownWords, VERDICT_LABEL } from "@/lib/review/verdict-words";
import { expertDetail } from "@/lib/governance/expert-text";
import { weekdayMonthDay } from "@/lib/format/date";
import {
  formatDateTime,
  formatDeadline,
  formatDeadlineTime,
} from "@/components/rfp/dates";
import { ChevronRight } from "lucide-react";
import { SourcePill } from "@/components/review-link/source-pill";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichBlocks } from "@/components/tsi/rich-text";
import { countVerdicts, encode, rollupEntries, rollupName } from "@/components/tsi/governance-map";
import { mapCitationMarkers, stripMarkers } from "@/components/write/citations";
import { ReviewLinkForm } from "@/components/review-link/review-form";
import { ExpertAnswerForm } from "@/components/review-link/expert-answer-form";
import type { Db } from "@/lib/domain/db";
import { plainText } from "@/lib/text/rich";
import {
  REVIEWER_ACTION_LABEL,
  type LinkState,
  type ReviewerAction,
  type ReviewRequestRow,
} from "@/lib/review/review-links";
import { expertQuestionFor, reviewPacketFor } from "@/lib/review/review-packet";
import {
  RECHECK_ASK,
  packetEntryPath,
  type PacketEntry,
} from "@/lib/library/recheck-packets";
import { actorName } from "@/lib/shell/people";
import { Card } from "@/components/tsi/card";
import { Frame, Notice, firstName, isPast } from "./frame";
import {
  recordExpertAnswerAction,
  recordReviewAction,
  replyOnLinkAction,
} from "./actions";
import { LinkComments } from "@/components/review-link/link-comments";
import { threadsOnLink, type LinkThread } from "@/lib/comments/link";
import { IntakeRouteView } from "./intake-route-view";
import { FormError } from "@/components/tsi/form-error";
import { GoNoGoLinkView } from "./go-no-go-view";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

export type FoundLink = Exclude<LinkState, { state: "unknown" }>;

/** Where an entry sits in its packet, when it was opened from the packet's own link (D-125). */
export interface PacketNav {
  packet: string;
  entries: PacketEntry[];
  index: number;
  /** D-212: opened from an expert's one link, which lists their questions for the RFP and grows as more arrive. */
  expert?: boolean;
}

const entryPath = (nav: PacketNav, e: PacketEntry) =>
  e.path ?? packetEntryPath(nav.packet, e.index);

/** The next entry still waiting, after this one and then from the top. */
function nextOpen(nav: PacketNav | undefined) {
  if (!nav) return undefined;
  const open = (e: PacketEntry) =>
    e.link.state === "open" && !e.link.superseded;
  return (
    nav.entries.find((e) => e.index > nav.index && open(e)) ??
    nav.entries.find((e) => open(e) && e.index !== nav.index)
  );
}

/** After recording, the next waiting entry is one tap away; at the end, the count says so. */
function NextEntry({
  nav,
  next,
}: {
  nav: PacketNav;
  next: PacketEntry | undefined;
}) {
  if (nav.entries.length < 2) return null;
  return next ? (
    <a
      href={entryPath(nav, next)}
      className="inline-flex min-h-11 max-w-full items-center gap-1 self-start rounded-sm bg-primary px-4 text-body font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring"
    >
      <span className="truncate">Next: {next.title}</span>
      <span className="shrink-0">
        ({next.index} of {nav.entries.length})
      </span>
    </a>
  ) : (
    <p className="text-body">
      {nav.expert
        ? "That was the last one waiting."
        : `That was the last one. All ${nav.entries.length} are done.`}
    </p>
  );
}

/** Back to the packet's list, with how many are done. */
/**
 * D-133. An expert's first touch: what this link is and what happens after they reply, in one
 * line under the ask, so nobody wonders whether the buyer sees it or whether they need an account.
 */
function FirstTouch({
  who,
  kind,
  list,
}: {
  who: string;
  kind: "review" | "question" | "gate";
  list?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {/* S-13: what to do is body size; the facts about privacy and the link follow as a short list. */}
      <p className="text-body text-foreground">
        {kind === "review"
          ? "Read the answer and its sources, then record what you think."
          : kind === "gate"
            ? "Pick one, then say why if it's a no."
            : "Answer in your own words; a sentence or two is plenty."}
      </p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-table text-pretty text-muted-foreground">
        <li>No account is needed.</li>
        <li>Only {who} sees your reply; nothing here reaches the buyer.</li>
        <li>{list ? "This one closes" : "The link closes"} once you&rsquo;ve replied.</li>
      </ul>
    </div>
  );
}

function BackToList({ nav, recheck }: { nav: PacketNav; recheck: boolean }) {
  const done = nav.entries.filter((e) => e.link.state === "completed").length;
  const waiting = nav.entries.filter(
    (e) => e.link.state === "open" && !e.link.superseded,
  ).length;
  return (
    <a
      href={`/r/${nav.packet}`}
      className={cn(LINK_INLINE, "self-start text-body")}
    >
      Back to{" "}
      {nav.expert
        ? "your questions"
        : recheck
          ? "your recheck packet"
          : "your review list"}{" "}
      (
      {nav.expert
        ? `${waiting} waiting`
        : `${done} of ${nav.entries.length} done`}
      )
    </a>
  );
}

/**
 * docs/ui/pages/sme-packet.md and D-018. One reviewer, one item at one version. The link
 * is the credential; it can't browse anything else and it's spent once the review is recorded.
 * `token` is always the entry's own token: the form records through it, whichever URL showed it.
 * `nav` is set only when the entry was opened from its packet's link (`/r/<packet>?entry=<i>`).
 */
export function ReviewEntry({
  db,
  token,
  link,
  nav,
}: {
  db: Db;
  token: string;
  link: FoundLink;
  nav?: PacketNav;
}) {
  const { request } = link;
  if (request.target_type === "intake_event")
    return (
      <IntakeRouteView
        db={db}
        token={token}
        request={request}
        state={link.state}
      />
    );
  if (request.target_type === "go_no_go_summary")
    return <GoNoGoLinkView db={db} link={link} />;
  if (
    request.target_type === "sme_question" &&
    (link.state === "open" || link.state === "completed")
  )
    return (
      <ExpertQuestion
        db={db}
        token={token}
        request={request}
        done={link.state === "completed"}
        nav={nav}
      />
    );
  const packet = reviewPacketFor(db, request);
  const reviewer = packet.reviewer?.name ?? "the named reviewer";
  const back = nav ? (
    <BackToList
      nav={nav}
      recheck={!!request.requested_action?.startsWith(RECHECK_ASK)}
    />
  ) : null;

  if (link.state === "revoked") {
    return (
      <Frame>
        {back}
        <Notice title="This link was withdrawn.">
          Ask the person who sent it for a new one.
        </Notice>
      </Frame>
    );
  }
  if (link.state === "expired") {
    return (
      <Frame>
        {back}
        <Notice title="This link has expired.">
          It stopped working on {formatDateTime(request.expires_at)}. Ask the
          person who sent it for a new one.
        </Notice>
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
  // D-204: the team's open comments on this question, and the checks' notes, sit above the words to confirm.
  const threads: LinkThread[] = library ? [] : threadsOnLink(db, request);
  const canReply = link.state === "open";
  const flaggedNow = !!answer?.flags.some(
    (f) => f.verdict === "blocked" || f.verdict === "red",
  );

  // After recording, the next open entry in the packet is one tap away.
  const next = nextOpen(nav);

  return (
    <Frame>
      {link.state === "completed" && (
        <Card
          as="div"
          attrs={{ role: "status" }}
          bodyClassName="flex flex-col gap-2 p-5"
        >
          <h2 className="text-title-sm font-semibold">
            Thanks, {firstName(reviewer)}. {firstName(requester)} sees this now.
          </h2>
          <p className="text-body text-muted-foreground">
            You recorded &ldquo;
            {REVIEWER_ACTION_LABEL[request.action as ReviewerAction] ??
              "Reviewed"}
            &rdquo; on {formatDateTime(request.completed_at)}.
            {request.conditions ? ` Conditions: ${request.conditions}.` : ""} If
            you need to change it, ask {firstName(requester)} for a new link.
          </p>
          {nav && <NextEntry nav={nav} next={next} />}
        </Card>
      )}
      {back}
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {requester} at TSI asked you to{" "}
          {library ? "check a library answer" : "check an answer"}
          {request.due_at ? ` by ${weekdayMonthDay(request.due_at)}` : ""}
        </h1>
        <p className="text-body text-muted-foreground">
          {packet.rfp
            ? packet.rfp.rfp_name
            : (answer?.title ?? "Library entry")}
          {packet.rfp?.submission_deadline
            ? ` · RFP due ${formatDeadlineTime(packet.rfp.submission_deadline, packet.rfp.submission_timezone)}`
            : ""}
        </p>
        {overdue && (
          <p className="text-body text-attention">
            This was due {formatDeadline(request.due_at, null)}. The form stays
            open.
          </p>
        )}
        {link.state !== "completed" && (
          <FirstTouch
            who={firstName(requester)}
            kind="review"
            list={nav?.expert}
          />
        )}
      </header>

      {request.requested_action && (
        <section aria-labelledby="ask-h" className="flex flex-col gap-1">
          <h2 id="ask-h" className="text-title-sm font-semibold">
            What {firstName(requester)} needs from you
          </h2>
          <p className="text-body text-pretty whitespace-pre-line">
            {request.requested_action}
          </p>
        </section>
      )}

      {packet.requirement && (
        <section aria-labelledby="q-h" className="flex flex-col gap-1">
          <h2 id="q-h" className="text-title-sm font-semibold">
            The buyer&rsquo;s question
            {packet.requirement.label ? ` · ${packet.requirement.label}` : ""}
          </h2>
          <LeadInNote rows={packet.requirement.lead_in} open className="mb-2" />
          <p className="font-reading text-reading text-pretty whitespace-pre-line">
            {packet.requirement.text}
          </p>
        </section>
      )}

      {answer && (flaggedNow || threads.length > 0) && (
        <section
          aria-labelledby={threads.length ? "notes-h" : undefined}
          aria-label={threads.length ? undefined : "Notes from our checks"}
          className="flex flex-col gap-3"
        >
          {threads.length > 0 && (
            <h2 id="notes-h" className="text-title-sm font-semibold">
              Comments from the team
            </h2>
          )}
          {threads.length > 0 && (
            <LinkComments
              threads={threads}
              replyingAs={packet.reviewer?.name ?? null}
              reply={canReply ? replyOnLinkAction.bind(null, token) : undefined}
            />
          )}
          {flaggedNow && (
            <div className="flex flex-col gap-2">
              <p className="flex flex-wrap items-center gap-2 text-table font-semibold">
                Our checks flagged
                {/* S-13: each count says its word, so the chip and its sentence below match. */}
                {rollupEntries({ blocked: counts.blocked, contradicts: counts.contradicts }).map(({ family, count }) => (
                  <GovernanceChip key={family} family={family} label={rollupName({ [family]: count })} />
                ))}
              </p>
              <ul className="flex flex-col gap-1.5 text-table">
                {answer.flags
                  .filter((f) => f.verdict === "blocked" || f.verdict === "red")
                  .map((f, i) => {
                    const claim = stripMarkers(f.claim_text);
                    const detail = expertDetail(f.detail);
                    // Change 15: a detail that opens on the words it flags already quotes them, so the claim isn't said twice.
                    return (
                      <li key={i} className="text-pretty text-muted-foreground">
                        {!/^["“]/.test(detail) && (
                          <>
                            <span className="text-foreground">
                              &ldquo;{claim}&rdquo;
                            </span>{" "}
                          </>
                        )}
                        {detail}
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}
        </section>
      )}

      {answer ? (
        <div className="flex flex-col gap-3">
          <Card
            id="a-h"
            title={
              request.target_type === "response_item"
                ? "Our proposed answer"
                : "The library answer"
            }
            bodyClassName="flex flex-col gap-4 p-4 font-reading text-reading text-pretty sm:p-5"
          >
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
                          <span
                            key={t.content_item_id}
                            className="mx-px text-label-xs text-tertiary italic"
                          >
                            source
                          </span>
                        );
                      })}
                    </span>
                  ),
                )
              }
            />
          </Card>
          {packet.characterLimit ? (
            shownLength > packet.characterLimit ? (
              <FormError quiet>
                {shownLength.toLocaleString()} of{" "}
                {packet.characterLimit.toLocaleString()} characters allowed
              </FormError>
            ) : (
              <p className="text-table text-muted-foreground">
                {shownLength.toLocaleString()} of{" "}
                {packet.characterLimit.toLocaleString()} characters allowed
              </p>
            )
          ) : null}
          {packet.sources.length > 0 ? (
            <Card as="div">
              <details className="group">
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-body font-medium outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
                  <ChevronRight
                    aria-hidden
                    className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90"
                  />
                  What the answer is based on ({packet.sources.length})
                </summary>
                <ol className="flex flex-col divide-y divide-divider border-t border-divider">
                  {packet.sources.map((s) => {
                    const trust = encode("trust", s.trust_status);
                    return (
                      <li
                        key={s.content_item_id}
                        id={`source-${s.rank}`}
                        className="flex flex-col gap-1.5 px-4 py-3 text-table"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-tertiary tabular-nums">
                            {s.rank}
                          </span>
                          {/* A chip only where a source differs: approved is the norm. */}
                          {s.trust_status !== "approved_trusted" && (
                            <GovernanceChip
                              family={trust.family}
                              label={trust.label}
                              icon={trust.icon}
                            />
                          )}
                        </span>
                        <span className="font-semibold text-pretty">
                          {s.title}
                        </span>
                        <span className="line-clamp-6 text-pretty whitespace-pre-line text-muted-foreground">
                          {s.excerpt}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </details>
            </Card>
          ) : (
            request.target_type === "response_item" && (
              <p className="text-table text-muted-foreground">
                No source was recorded for this answer.
              </p>
            )
          )}
        </div>
      ) : (
        <Notice level={2} title="The item behind this link is gone.">
          Ask {firstName(requester)} for a new link.
        </Notice>
      )}

      {link.state === "completed" ? null : link.superseded ? (
        <Notice
          level={2}
          title={`This ${library ? "entry" : "answer"} changed after the link was made.`}
        >
          Ask {firstName(requester)} for a link to the new version.
        </Notice>
      ) : answer ? (
        <section className="border-t border-border pt-6">
          <ReviewLinkForm
            reviewerName={reviewer}
            answerText={answer.text}
            sources={packet.sources.map((x) => ({
              content_item_id: x.content_item_id,
              rank: x.rank,
            }))}
            domains={packet.domains}
            unsupportedFirst={
              packet.sources.length === 0 &&
              request.target_type === "response_item"
            }
            flagged={answer.flags.some(
              (f) => f.verdict === "blocked" || f.verdict === "red",
            )}
            blocked={!library && answer.flags.some((f) => f.verdict === "blocked")}
            clearedBy={firstName(requester)}
            isLibraryItem={library}
            drafterWords={answer.untouched_ai}
            record={recordReviewAction.bind(null, token)}
          />
        </section>
      ) : null}
    </Frame>
  );
}

/**
 * An expert's question link: the ask first, then the buyer's question and the answer
 * so far for context, then one field for their answer. Recording spends the link.
 */
function ExpertQuestion({
  db,
  token,
  request,
  done,
  nav,
}: {
  db: Db;
  token: string;
  request: ReviewRequestRow;
  done: boolean;
  nav?: PacketNav;
}) {
  const p = expertQuestionFor(db, request);
  const requester = actorName(request.requested_by);
  const who = firstName(p.reviewer?.name ?? "there");
  const overdue = !done && isPast(request.due_at);
  const threads = threadsOnLink(db, request);
  const back = nav ? <BackToList nav={nav} recheck={false} /> : null;
  if (!p.question) {
    return (
      <Frame>
        {back}
        <Notice title="The question behind this link is gone.">
          Ask {firstName(requester)} for a new link.
        </Notice>
      </Frame>
    );
  }
  return (
    <Frame>
      {done && (
        <Card
          as="div"
          attrs={{ role: "status" }}
          bodyClassName="flex flex-col gap-2 p-5"
        >
          <h2 className="text-title-sm font-semibold">
            Thanks, {who}. {firstName(requester)} sees your answer now.
          </h2>
          {p.question.verdict && (
            <p className="text-body font-semibold">{VERDICT_LABEL[p.question.verdict]}.</p>
          )}
          {ownWords(p.question.answer_text, p.question.verdict) && (
            <p className="text-body whitespace-pre-line text-pretty text-muted-foreground">
              &ldquo;{ownWords(p.question.answer_text, p.question.verdict)}&rdquo;
            </p>
          )}
          <p className="text-body text-muted-foreground">
            Recorded {formatDateTime(request.completed_at)}. If you need to add
            something, ask {firstName(requester)}
            {nav ? "" : " for a new link"}.
          </p>
          {nav && <NextEntry nav={nav} next={nextOpen(nav)} />}
        </Card>
      )}
      {back}
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {requester} at TSI has a question for you
          {request.due_at ? `, by ${weekdayMonthDay(request.due_at)}` : ""}
        </h1>
        {p.rfp && (
          <p className="text-body text-muted-foreground">
            For {p.rfp.rfp_name}
            {p.rfp.submission_deadline
              ? ` · RFP due ${formatDeadlineTime(p.rfp.submission_deadline, p.rfp.submission_timezone)}`
              : ""}
          </p>
        )}
        {overdue && request.due_at && (
          <p className="text-body text-attention">
            This was due {weekdayMonthDay(request.due_at)}. The form stays open.
          </p>
        )}
        {!done && (
          <FirstTouch
            who={firstName(requester)}
            kind={p.question.gate ? "gate" : "question"}
            list={nav?.expert}
          />
        )}
      </header>

      <Card
        id="ask-h"
        title={p.question.subject}
        meta={
          p.question.updated_at
            ? `Updated ${formatDeadlineTime(p.question.updated_at, null)}`
            : undefined
        }
        bodyClassName="p-4 sm:p-5"
      >
        <p className="font-reading text-reading whitespace-pre-line text-pretty">
          {p.question.body}
        </p>
      </Card>

      {/* A gate's question already quotes the RFP's words (D-271), so they aren't shown twice. */}
      {p.requirement && p.question.gate && <LeadInNote rows={p.requirement.lead_in} open />}
      {p.requirement && !p.question.gate && (
        <section aria-labelledby="q-h" className="flex flex-col gap-1">
          <h2 id="q-h" className="text-title-sm font-semibold">
            The buyer&rsquo;s question
            {p.requirement.label ? ` · ${p.requirement.label}` : ""}
          </h2>
          <LeadInNote rows={p.requirement.lead_in} open className="mb-2" />
          <p className="font-reading text-reading whitespace-pre-line text-pretty">
            {p.requirement.text}
          </p>
        </section>
      )}

      {threads.length > 0 && (
        <section aria-labelledby="c-h" className="flex flex-col gap-3">
          <h2 id="c-h" className="text-title-sm font-semibold">
            Comments from the team
          </h2>
          <LinkComments
            threads={threads}
            replyingAs={p.reviewer?.name ?? null}
            reply={done ? undefined : replyOnLinkAction.bind(null, token)}
          />
        </section>
      )}

      {p.draft && (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-body font-medium outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90"
            />
            Our answer so far (version {p.draft.version})
          </summary>
          <div className="flex flex-col gap-4 border-t border-divider p-4 font-reading text-reading text-pretty">
            <RichBlocks text={stripMarkers(p.draft.text)} blockClassName="" />
          </div>
        </details>
      )}

      {!done && (
        <section className="border-t border-border pt-6">
          <ExpertAnswerForm
            firstName={who}
            gate={p.question.gate}
            record={recordExpertAnswerAction.bind(null, token)}
          />
        </section>
      )}
    </Frame>
  );
}
