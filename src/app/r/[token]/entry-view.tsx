import { LeadInNote } from "@/components/write/lead-in-note";
import { dueWords } from "@/lib/review/due-choice";
import { ownWords, VERDICT_LABEL } from "@/lib/review/verdict-words";
import { ownStatementWords, sentLine } from "@/lib/review/statement-words";
import { CheckedStatements } from "@/components/review-link/checked-statements";
import { weekdayMonthDay } from "@/lib/format/date";
import {
  formatDateTime,
  formatDeadline,
  formatDeadlineTime,
} from "@/components/rfp/dates";
import { ChevronRight } from "lucide-react";
import { MarkedAnswer } from "@/components/review-link/marked-answer";
import { ReplyBar } from "@/components/review-link/reply-bar";
import { aboutMinutes, minutesToReply, wordCount } from "@/lib/review/time-promise";
import { sameStanding, trustLine, usualTrust } from "@/lib/review/source-trust";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichBlocks } from "@/components/tsi/rich-text";
import { encode } from "@/components/tsi/governance-map";
import { stripMarkers, stripMarkersKeepLines } from "@/components/write/citations";
import { ReviewLinkForm } from "@/components/review-link/review-form";
import { ExpertAnswerForm, type AnswerFile } from "@/components/review-link/expert-answer-form";
import { fileReading, fileScope, gateFileScope } from "@/lib/review/expert-file-link";
import type { Db } from "@/lib/domain/db";
import { plainText } from "@/lib/text/rich";
import {
  REVIEWER_ACTION_LABEL,
  type FoundLink,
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
  sendFileAction,
  sendGateFilesAction,
  recordReviewAction,
  replyOnLinkAction,
} from "./actions";
import { LinkComments } from "@/components/review-link/link-comments";
import { threadsOnLink, type LinkThread } from "@/lib/comments/link";
import { IntakeRouteView } from "./intake-route-view";
import { FormError } from "@/components/tsi/form-error";
import { GoNoGoLinkView } from "./go-no-go-view";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

/** A longer excerpt is cut at six lines and opens whole; a shorter one is never cut, so no cut goes without the control. */
const LONG_EXCERPT = 400;

export type { FoundLink } from "@/lib/review/review-links";

/** Where an entry sits in its packet, when it was opened from the packet's own link (D-125). */
export interface PacketNav {
  packet: string;
  entries: PacketEntry[];
  index: number;
  /** D-212: opened from an expert's one link, which lists their questions for the RFP and grows as more arrive. */
  expert?: boolean;
  /** D-341: the list's own address when it is not the packet's link, as on an expert's page read inside Signet. */
  home?: string;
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

/**
 * D-133 and the expert page brief. An expert's first touch, in one line under the promise: the RFP, the
 * buyer's due date while it's ahead, and the two facts that stop anyone wondering, that no account is
 * needed and who sees the reply. Nothing here reaches the buyer.
 */
function PromiseLine({
  who,
  rfp,
  replyBy,
}: {
  who: string;
  rfp: { rfp_name: string; submission_deadline: string | null; submission_timezone: string | null } | null;
  replyBy: string | null;
}) {
  const facts = [
    replyBy ? `Reply by ${dueWords(replyBy)}` : null,
    rfp?.rfp_name ?? null,
    rfp?.submission_deadline && !isPast(rfp.submission_deadline)
      ? `RFP due ${formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone)}`
      : null,
    "No account needed",
    `Only ${who} sees your reply`,
  ].filter((f): f is string => !!f);
  return (
    <p className="text-table text-pretty text-muted-foreground">{facts.join(" · ")}</p>
  );
}

/** Back to the packet's list, with how many are done. */
function BackToList({ nav, recheck }: { nav: PacketNav; recheck: boolean }) {
  const done = nav.entries.filter((e) => e.link.state === "completed").length;
  const waiting = nav.entries.filter(
    (e) => e.link.state === "open" && !e.link.superseded,
  ).length;
  return (
    <a
      href={nav.home ?? `/r/${nav.packet}`}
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
  locked = null,
  file = null,
}: {
  db: Db;
  token: string;
  link: FoundLink;
  nav?: PacketNav;
  /** D-341: why this browser may not answer here; the page shows without its answer boxes. */
  locked?: string | null;
  /** D-337: the file the expert sent on this page, from `?file=`, to show Signet's reading of it. */
  file?: string | null;
}) {
  const { request } = link;
  if (request.target_type === "intake_event")
    return (
      <IntakeRouteView
        db={db}
        token={token}
        request={request}
        state={link.state}
        locked={!!locked}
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
        locked={!!locked}
        file={file}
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
  if (link.state === "closed") {
    return (
      <Frame>
        {back}
        {/* D-612: the RFP closed after this was sent, so nothing more is recorded on it. */}
        <Notice title="This RFP is closed.">
          Nothing more is needed here. Thank you. If you still want to tell the
          team something, reply to the message that sent you this link.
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
  const shownLength = answer ? stripMarkers(plainText(answer.text)).length : 0;
  const overdue = request.status === "open" && isPast(request.due_at);
  const requester = actorName(request.requested_by);
  const library = request.target_type === "content_item";
  // D-204: the team's open comments on this question, and the checks' notes, sit above the words to confirm.
  const threads: LinkThread[] = library ? [] : threadsOnLink(db, request);
  const canReply = link.state === "open" && !locked;
  const flaggedNow = !!answer?.flags.some(
    (f) => f.verdict === "blocked" || f.verdict === "red",
  );
  // D-253: a blocked claim stands, so nothing on the link approves; the requester clears it in Signet.
  const usual = usualTrust(packet.sources);
  const blocked = library ? 0 : (answer?.flags.filter((f) => f.verdict === "blocked").length ?? 0);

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
        {/* The expert page brief: who asked, for what, and how long it takes, then the facts in one line. */}
        <h1 className="text-title font-semibold text-pretty">
          {requester} asked you to {library ? "check a library answer" : "check an answer"}
          {answer && link.state !== "completed" && <span className="whitespace-nowrap"> · {aboutMinutes(minutesToReply("review", wordCount(stripMarkers(plainText(answer.text)))))}</span>}
        </h1>
        <PromiseLine
          who={firstName(requester)}
          rfp={packet.rfp}
          replyBy={link.state === "completed" ? null : request.due_at}
        />
        {overdue && (
          <p className="text-body text-attention">
            This was due {formatDeadline(request.due_at, null)}. The form stays
            open.
          </p>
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

      {threads.length > 0 && (
        <section aria-labelledby="notes-h" className="flex flex-col gap-3">
          <h2 id="notes-h" className="text-title-sm font-semibold">
            Comments from the team
          </h2>
          <LinkComments
            threads={threads}
            replyingAs={packet.reviewer?.name ?? null}
            reply={canReply ? replyOnLinkAction.bind(null, token) : undefined}
          />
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
            {/* D-060: bold, italic and lists read as formatting. The brief: flags on the exact words, citations as superscript numbers. */}
            <MarkedAnswer text={answer.text} flags={answer.flags} sources={packet.sources} />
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
            // The brief: the sources follow the answer, open, so each superscript number has its place.
            <Card id="sources-h" title="Sources" meta={packet.sources.length}>
              {/* Design on #778: the sources' standing is said once, in neutral words; a chip marks only a source that differs. */}
              {trustLine(packet.sources) && (
                <p className="border-b border-divider px-4 py-2.5 text-table text-pretty text-muted-foreground">{trustLine(packet.sources)}</p>
              )}
              <ol className="flex flex-col divide-y divide-divider">
                {packet.sources.map((s) => {
                  const trust = encode("trust", s.trust_status);
                  return (
                    <li
                      key={s.content_item_id}
                      id={`source-${s.rank}`}
                      className="grid grid-cols-[1.5rem_1fr] gap-x-1 px-4 py-3 text-table"
                    >
                      <span className="text-tertiary tabular-nums">{s.rank}</span>
                      <span className="flex min-w-0 flex-col items-start gap-1.5">
                        <span className="font-semibold text-pretty">{s.title}</span>
                        {/* A chip only where a source differs from the rest. */}
                        {!sameStanding(s.trust_status, usual) && (
                          <GovernanceChip
                            family={trust.family}
                            label={trust.label}
                            icon={trust.icon}
                          />
                        )}
                        {/* A source the answer does not cite has no sheet to read the rest in, so a long one opens in place. */}
                        <span className={cn("text-pretty whitespace-pre-line text-muted-foreground", s.excerpt.length > LONG_EXCERPT && "line-clamp-6 has-[~details[open]]:line-clamp-none")}>
                          {s.excerpt}
                        </span>
                        {s.excerpt.length > LONG_EXCERPT && (
                          <details className="group/more">
                            <summary className={cn(LINK_ALONE, "inline-flex min-h-11 cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden")}>
                              <span className="group-open/more:hidden">Show all of source {s.rank}</span>
                              <span className="hidden group-open/more:inline">Show less of source {s.rank}</span>
                            </summary>
                          </details>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ol>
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
      ) : answer && !locked ? (
        // The brief: the reply is pinned to the bottom from the first view, the page's one primary.
        <ReplyBar
          line={
            blocked
              ? `${blocked === 1 ? "One statement in this answer is" : `${blocked} statements in this answer are`} not supported by TSI's records. ${firstName(requester)} must fix ${blocked === 1 ? "it" : "them"} before anyone can approve the answer.`
              : "Is this answer correct?"
          }
          act={blocked ? "Say what to change" : "Review this answer"}
          title={blocked ? "Say what to change" : "Is this answer correct?"}
        >
          <ReviewLinkForm
            heading={false}
            startWrong={!!blocked}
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
            flagged={flaggedNow}
            blocked={!!blocked}
            clearedBy={firstName(requester)}
            isLibraryItem={library}
            drafterWords={answer.untouched_ai}
            record={recordReviewAction.bind(null, token)}
          />
        </ReplyBar>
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
  locked,
  file,
}: {
  db: Db;
  token: string;
  request: ReviewRequestRow;
  done: boolean;
  nav?: PacketNav;
  locked: boolean;
  file: string | null;
}) {
  const p = expertQuestionFor(db, request);
  const requester = actorName(request.requested_by);
  const who = firstName(p.reviewer?.name ?? "there");
  const overdue = !done && isPast(request.due_at);
  const threads = threadsOnLink(db, request);
  const back = nav ? <BackToList nav={nav} recheck={false} /> : null;
  const attached = done ? undefined : answerFile(db, token, file);
  const checked = p.question?.statements.filter((s) => s.answer) ?? [];
  const words = p.question ? ownStatementWords(ownWords(p.question.answer_text, p.question.verdict), p.question.statements) : "";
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
          {/* D-338: the choices on the statements, then their own words without the lines the choices added. */}
          {checked.length > 0 && (
            <>
              <p className="text-body font-semibold">{sentLine(checked.map((s) => s.answer!))}</p>
              <CheckedStatements rows={p.question.statements} />
            </>
          )}
          {words && (
            <p className="text-body whitespace-pre-line text-pretty text-muted-foreground">
              &ldquo;{words}&rdquo;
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
          {requester} has a question for you
          {!done && <span className="whitespace-nowrap"> · {aboutMinutes(minutesToReply(p.question.gate ? "gate" : "question"))}</span>}
        </h1>
        <PromiseLine
          who={firstName(requester)}
          rfp={p.rfp}
          replyBy={done ? null : request.due_at}
        />
        {overdue && request.due_at && (
          <p className="text-body text-attention">
            This was due {weekdayMonthDay(request.due_at)}. The form stays open.
          </p>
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
            reply={done || locked ? undefined : replyOnLinkAction.bind(null, token)}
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
            <RichBlocks text={stripMarkersKeepLines(p.draft.text)} blockClassName="" />
          </div>
        </details>
      )}

      {!done && !locked && (
        // The brief: the reply is pinned to the bottom from the first view, the page's one primary.
        <ReplyBar
          defaultOpen={!!attached?.reading && !attached.reading.sent}
          line={p.question.gate ? "Can TSI meet this? Choose one, then say why if it is a no." : attached?.reading && !attached.reading.sent ? "Your file is ready to send." : p.question.statements.length ? "Choose Yes, No or Change on each statement." : attached ? "Answer in your own words, or send a file." : "Answer in your own words; a sentence or two is plenty."}
          act={attached?.reading && !attached.reading.sent ? "Review and send" : "Answer"}
          title={`Your reply to ${firstName(requester)}`}
        >
          <ExpertAnswerForm
            firstName={who}
            gate={p.question.gate}
            record={recordExpertAnswerAction.bind(null, token)}
            file={attached}
            statements={p.question.statements}
            lists={p.question.choices}
          />
        </ReplyBar>
      )}
    </Frame>
  );
}

/**
 * D-337: the file parts of a question's reply, when this link can take files (open, RFP not moot).
 * D-337b1: on a gate they are supporting files, kept and never read, sent with the verdict.
 */
function answerFile(db: Db, token: string, file: string | null): AnswerFile | undefined {
  const ids = file ? file.split(",") : [];
  const upload = `/r/${encodeURIComponent(token)}/upload`;
  const gate = gateFileScope(db, token);
  if (!("ok" in gate)) return { gate: true, reading: ids.length ? fileReading(db, gate, ids) : null, upload: `${upload}?for=gate`, send: sendGateFilesAction.bind(null, token) };
  const scope = fileScope(db, token);
  if ("ok" in scope || !scope.questions.length) return undefined;
  return { reading: ids.length ? fileReading(db, scope, ids) : null, upload, send: sendFileAction.bind(null, token, null) };
}
