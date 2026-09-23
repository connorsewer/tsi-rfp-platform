import Link from "next/link";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { GovernanceChip, type Verdict } from "@/components/rfp/chips";
import { formatDeadline, dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState, TabBar, Panel } from "@/components/rfp/page-header";
import { ActionForm, CopyButton } from "@/components/review/review-forms";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { people, requirements, response_items } from "@/lib/domain/schema";
import { reviewRequestsFor } from "@/lib/review/review-links";
import { ReviewLinksPanel } from "@/components/write/review-links-panel";
import { withdrawReviewLink } from "../drafting/review-link-actions";
import { triageQueue } from "@/lib/review/triage";
import { openQuestionsFor } from "@/lib/draft/draft";
import { ownedDomains, smeQuestionsFor } from "@/lib/review/sme";
import { reviewMentionsDomain, reviewerPacket, reviewersWithPackets } from "@/lib/review/packets";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { approveAnswer, approveQuestionDispatch, draftQuestion, recordQuestionAnswer, saveEdit, sendAnswerBack } from "./actions";

export const metadata = { title: "Review · TSI RFX platform" };
export const dynamic = "force-dynamic";

const LABEL = "text-xs font-semibold uppercase text-muted-foreground";
const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-sm";

/** Where an SME question sits, said in a colour and in words. */
const SME_TONE: Record<string, Verdict> = {
  pending_dispatch_approval: "amber",
  awaiting_response: "amber",
  overdue: "red",
  answered: "green",
};

export default async function ReviewPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  const basePath = `/rfps/${rfp_id}/review`;

  const queue = triageQueue(db, rfp_id);
  const selected =
    queue.find((row) => row.response_item.response_item_id === query.item) ?? queue.find((row) => row.requirement.requirement_id === query.requirement) ?? queue[0];

  const item = selected?.response_item;
  const blocked = (item?.governance_flags ?? []).filter((f) => f.verdict === "blocked");
  const questions = smeQuestionsFor(db, rfp_id).filter((q) => !item || q.response_item_id === item.response_item_id);
  const openQuestions = item ? openQuestionsFor(db, item.ai_run_id) : [];
  const domains = ownedDomains(db);
  const suggestedDomain = domains.find((d) => (item?.required_domain_reviews ?? []).some((review) => reviewMentionsDomain(review, d)));

  const answerLabels = new Map(
    db
      .select({ id: response_items.response_item_id, label: requirements.source_label })
      .from(response_items)
      .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
      .where(eq(response_items.rfp_id, rfp_id))
      .all()
      .map((r) => [r.id, r.label ?? "Answer"] as const),
  );
  const linkRows = reviewRequestsFor(db, rfp_id).map((r) => ({ ...r, answerLabel: answerLabels.get(r.target_id) ?? "Library item" }));

  const packetsView = query.view === "packets";
  const reviewers = packetsView ? reviewersWithPackets(db, rfp_id) : [];
  const packetPersonId = query.person ?? reviewers[0]?.person_id;
  const packet = packetsView && packetPersonId ? reviewerPacket(db, rfp_id, packetPersonId) : null;
  const names = new Map(
    db
      .select()
      .from(people)
      .all()
      .map((p) => [p.person_id, p] as const),
  );

  return (
    <>
      <TabBar
        title="Review"
        help={"Edits keep the old version. A question to an expert is drafted here and sent by a person, never by this app."}
        actions={
          <nav aria-label="Review views" className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
            {[
              { href: basePath, name: "Triage queue", on: !packetsView },
              {
                href: `${basePath}?view=packets`,
                name: "Reviewer packets",
                on: packetsView,
              },
            ].map((tab) => (
              <Link
                key={tab.name}
                href={tab.href}
                aria-current={tab.on ? "page" : undefined}
                className={`rounded-sm px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${tab.on ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {tab.name}
              </Link>
            ))}
          </nav>
        }
      />

      <ReviewLinksPanel rows={linkRows} withdraw={withdrawReviewLink.bind(null, rfp_id)} />

      {packetsView ? (
        reviewers.length === 0 ? (
          <Panel>
            <EmptyState
              title="No answer has asked for a reviewer yet"
              body="A packet appears once a draft names a domain that someone owns. Draft an answer first."
              action={
                <Link className="text-accent-strong underline underline-offset-2" href={`/rfps/${rfp_id}/drafting`}>
                  Open drafting
                </Link>
              }
            />
          </Panel>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(15rem,18rem)_minmax(0,1fr)] lg:items-start">
            <Panel>
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">{reviewers.length} people have items</h2>
                <p className="mt-1 text-xs text-muted-foreground">A packet holds their domains and nothing else.</p>
              </div>
              <ul>
                {reviewers.map((reviewer) => (
                  <li key={reviewer.person_id} className="border-b border-border last:border-0">
                    <Link
                      href={`${basePath}?view=packets&person=${reviewer.person_id}`}
                      aria-current={reviewer.person_id === packetPersonId ? "true" : undefined}
                      className={`flex items-center justify-between gap-2 px-4 py-3 hover:bg-muted focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${reviewer.person_id === packetPersonId ? "bg-muted" : ""}`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{reviewer.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{reviewer.department ?? "No department on file"}</span>
                      </span>
                      <span className="text-sm tabular-nums text-muted-foreground">{reviewer.item_count}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>

            {packet && (
              <div className="grid gap-5">
                <Panel className="p-5">
                  <h2 className="text-base font-semibold">
                    {packet.name}
                    {packet.department ? ` · ${packet.department}` : ""}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {packet.items.length} {packet.items.length === 1 ? "answer" : "answers"} in{" "}
                    {[...new Set(packet.items.flatMap((entry) => entry.matched_domains))].map((d) => label(d)).join(", ")}. {dueInLabel(packet.due_at)}.
                  </p>
                </Panel>
                {packet.items.map((entry) => (
                  <Panel key={entry.response_item.response_item_id} className="p-5">
                    <p className={LABEL}>{entry.requirement.source_label ?? `Requirement #${entry.requirement.ordinal + 1}`}</p>
                    <p className="mt-1 max-w-3xl text-pretty text-[15px]">{entry.requirement.requirement_text}</p>
                    <h3 className={`mt-4 ${LABEL}`}>What you are asked to confirm</h3>
                    <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                      {entry.requested_action.map((action, i) => (
                        <li key={i} className="text-pretty">
                          {/* Routing names come through as enum tokens; the drafter's own asks are sentences. */}
                          {/\s/.test(action) ? action : label(action)}
                        </li>
                      ))}
                    </ul>
                    <h3 className={`mt-4 ${LABEL}`}>The answer as it stands</h3>
                    <p className="mt-2 max-w-3xl text-pretty text-sm leading-relaxed">{entry.response_item.response_text}</p>
                    <h3 className={`mt-4 ${LABEL}`}>Evidence behind it</h3>
                    <ul className="mt-2 flex flex-col gap-1 text-sm text-muted-foreground">
                      {entry.evidence.map((line, i) => (
                        <li key={i} className="text-pretty">
                          {line}
                        </li>
                      ))}
                      {entry.evidence.length === 0 && <li>No source was recorded for this answer.</li>}
                    </ul>
                    <p className="mt-4 text-sm">
                      <Link className="text-accent-strong underline underline-offset-2" href={`${basePath}?item=${entry.response_item.response_item_id}`}>
                        Open in the triage queue
                      </Link>
                    </p>
                  </Panel>
                ))}
              </div>
            )}
          </div>
        )
      ) : queue.length === 0 ? (
        <Panel>
          <EmptyState
            title="Nothing to review yet"
            body="Answers arrive here as soon as they are drafted, worst first. Draft one on the drafting tab."
            action={
              <Link className="text-accent-strong underline underline-offset-2" href={`/rfps/${rfp_id}/drafting`}>
                Open drafting
              </Link>
            }
          />
        </Panel>
      ) : (
        <div className="grid gap-5">
          <Panel className="overflow-x-auto" scrollLabel="Review triage queue">
            <table className="w-full min-w-[60rem] border-collapse">
              <caption className="sr-only">Answers in review order: risk score first, then blocked, red and amber flags, then the weakest confidence</caption>
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className={TH}>
                    Requirement
                  </th>
                  <th scope="col" className={TH}>
                    Status
                  </th>
                  <th scope="col" className={TH}>
                    Risk
                  </th>
                  <th scope="col" className={TH}>
                    Flags
                  </th>
                  <th scope="col" className={TH}>
                    Confidence
                  </th>
                  <th scope="col" className={TH}>
                    Reviews
                  </th>
                  <th scope="col" className={TH}>
                    SME
                  </th>
                </tr>
              </thead>
              <tbody>
                {queue.map((row) => {
                  const on = row.response_item.response_item_id === item?.response_item_id;
                  return (
                    <tr key={row.response_item.response_item_id} className={`border-b border-border last:border-0 hover:bg-muted/60 ${on ? "bg-muted" : ""}`}>
                      <th scope="row" className={`${TD} max-w-sm text-left font-normal`}>
                        <Link
                          href={`${basePath}?item=${row.response_item.response_item_id}`}
                          aria-current={on ? "true" : undefined}
                          className="block rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        >
                          <span className="block text-xs font-semibold text-muted-foreground">{row.requirement.source_label ?? `#${row.requirement.ordinal + 1}`}</span>
                          <span className="mt-0.5 line-clamp-2 text-pretty">{row.requirement.requirement_text}</span>
                        </Link>
                      </th>
                      <td className={TD}>
                        <GovernanceChip verdict={row.response_item.status === "approved" ? "green" : row.response_item.status === "needs_source" ? "red" : "amber"}>
                          {label(row.response_item.status)} v{row.response_item.version}
                        </GovernanceChip>
                      </td>
                      <td className={`${TD} tabular-nums`}>
                        {row.risk_score !== null ? (
                          row.risk_score.toFixed(1)
                        ) : (
                          <span className="text-muted-foreground">
                            Not scored
                            <span className="sr-only">, placed by flag severity {row.derived_risk} of 5</span>
                          </span>
                        )}
                      </td>
                      <td className={TD}>
                        <span className="flex flex-wrap gap-1">
                          {(["blocked", "red", "amber", "green"] as const)
                            .filter((verdict) => row.counts[verdict] > 0)
                            .map((verdict) => (
                              <GovernanceChip key={verdict} verdict={verdict}>
                                {row.counts[verdict]} {verdict}
                              </GovernanceChip>
                            ))}
                          {row.response_item.governance_flags.length === 0 && <span className="text-muted-foreground">Not checked</span>}
                        </span>
                      </td>
                      <td className={TD}>
                        <ConfidenceBand value={row.confidence_overall} name="Overall confidence" />
                      </td>
                      <td className={`${TD} max-w-xs`}>
                        {row.required_reviews.length === 0 ? (
                          <span className="text-muted-foreground">None</span>
                        ) : (
                          <span className="line-clamp-2 text-pretty text-muted-foreground">{row.required_reviews.map((r) => label(r)).join(" · ")}</span>
                        )}
                      </td>
                      <td className={TD}>
                        {row.sme_statuses.length === 0 ? (
                          <span className="text-muted-foreground">None</span>
                        ) : (
                          <span className="flex flex-wrap gap-1">
                            {row.sme_statuses.map((status, i) => (
                              <GovernanceChip key={i} verdict={SME_TONE[status] ?? "amber"}>
                                {label(status)}
                              </GovernanceChip>
                            ))}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>

          {selected && item && (
            <>
              <Panel className="p-5">
                <p className={LABEL}>{selected.requirement.source_label ?? `Requirement #${selected.requirement.ordinal + 1}`}</p>
                <h2 className="mt-1 max-w-3xl text-pretty text-[15px]">{selected.requirement.requirement_text}</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  Version {item.version} · {item.response_text.length} characters · {label(item.status)}
                  {item.owner_approved_by ? ` by ${item.owner_approved_by}` : ""}
                </p>

                <h3 className="mt-5 text-base font-semibold">Edit the answer</h3>
                <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                  Saving writes version {item.version + 1}. Checks run again on the new text, and an approved answer goes back to review. Earlier versions are kept.
                </p>
                <ActionForm
                  className="mt-3 flex flex-col gap-3"
                  action={saveEdit.bind(null, rfp_id)}
                  submitLabel="Save as new version"
                  busyLabel="Saving…"
                  hint={`Saves as ${DEMO_ACTOR_ID}.`}
                >
                  <input type="hidden" name="response_item_id" value={item.response_item_id} />
                  <label htmlFor="response_text" className="sr-only">
                    Answer text
                  </label>
                  <Textarea
                    id="response_text"
                    name="response_text"
                    rows={14}
                    defaultValue={item.response_text}
                    className="max-w-3xl font-normal leading-relaxed"
                    aria-describedby="edit-hint"
                  />
                  <p id="edit-hint" className="sr-only">
                    Editing writes a new version and does not approve the answer.
                  </p>
                </ActionForm>

                <div className="mt-6 grid gap-5 border-t border-border pt-5 md:grid-cols-2">
                  <div>
                    <h3 className="text-base font-semibold">Approve</h3>
                    {blocked.length > 0 ? (
                      <p className="mt-1 max-w-md text-pretty text-sm text-gov-red">
                        {blocked.length} blocked {blocked.length === 1 ? "claim" : "claims"}: {blocked.map((f) => f.detail).join(" ")} Approving over a block is your
                        compliance decision and is recorded with your name.
                      </p>
                    ) : (
                      <p className="mt-1 max-w-md text-pretty text-sm text-muted-foreground">
                        Marks the requirement reviewed. A blocked claim would stop this until you record a reason.
                      </p>
                    )}
                    <ActionForm
                      className="mt-3 flex flex-col gap-2"
                      action={approveAnswer.bind(null, rfp_id)}
                      submitLabel="Approve"
                      busyLabel="Approving…"
                      variant="default"
                      hint={`Approves as ${DEMO_ACTOR_ID}.`}
                    >
                      <input type="hidden" name="response_item_id" value={item.response_item_id} />
                      {blocked.length > 0 && (
                        <>
                          <label htmlFor="override_reason" className="text-sm font-medium">
                            Why are you approving over the block?
                          </label>
                          <Input
                            id="override_reason"
                            name="override_reason"
                            required
                            aria-required="true"
                            placeholder="Compliance cleared this wording on…"
                            autoComplete="off"
                          />
                        </>
                      )}
                    </ActionForm>
                  </div>

                  <div>
                    <h3 className="text-base font-semibold">Send back</h3>
                    <p className="mt-1 max-w-md text-pretty text-sm text-muted-foreground">Returns it to drafting as needs source. The drafter reads your reason.</p>
                    <ActionForm className="mt-3 flex flex-col gap-2" action={sendAnswerBack.bind(null, rfp_id)} submitLabel="Send back" busyLabel="Sending back…">
                      <input type="hidden" name="response_item_id" value={item.response_item_id} />
                      <label htmlFor="reason" className="text-sm font-medium">
                        What is missing?
                      </label>
                      <Input id="reason" name="reason" required aria-required="true" placeholder="No source for the retention claim" autoComplete="off" />
                    </ActionForm>
                  </div>
                </div>
              </Panel>

              {/* The drafting tab links straight here: /rfps/[id]/review#sme */}
              <div id="sme" className="scroll-mt-24">
                <Panel className="p-5">
                  <h2 className="text-base font-semibold">Ask an expert</h2>
                  <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                    Approving the dispatch does not send anything in this demo. It records who approved it, starts the clock, and hands you the body to send yourself. An
                    unanswered question goes overdue and stays open: silence is never approval.
                  </p>

                  <h3 className={`mt-5 ${LABEL}`}>Open questions from the draft</h3>
                  {openQuestions.length === 0 ? (
                    <p className="mt-2 text-sm text-muted-foreground">The drafter left no open question on this answer.</p>
                  ) : (
                    <ul className="mt-3 flex flex-col gap-4">
                      {openQuestions.map((question, i) => (
                        <li key={i} className="border-t border-border pt-3 first:border-0 first:pt-0">
                          <p className="max-w-3xl text-pretty text-sm">{question}</p>
                          <ActionForm
                            className="mt-2 flex flex-wrap items-end gap-3"
                            action={draftQuestion.bind(null, rfp_id)}
                            submitLabel="Draft SME question"
                            busyLabel="Drafting…"
                            hint="One model call. Nothing sends."
                          >
                            <input type="hidden" name="response_item_id" value={item.response_item_id} />
                            <input type="hidden" name="open_question" value={question} />
                            <span className="flex flex-col gap-1">
                              <label htmlFor={`domain-${i}`} className="text-xs font-medium text-muted-foreground">
                                Routes to the owner of
                              </label>
                              <select
                                id={`domain-${i}`}
                                name="domain"
                                defaultValue={suggestedDomain ?? ""}
                                className="h-9 rounded-md border border-border bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                              >
                                <option value="">Pick a domain</option>
                                {domains.map((domain) => (
                                  <option key={domain} value={domain}>
                                    {label(domain)}
                                  </option>
                                ))}
                              </select>
                            </span>
                          </ActionForm>
                        </li>
                      ))}
                    </ul>
                  )}

                  <h3 className={`mt-6 ${LABEL}`}>Questions on this answer</h3>
                  {questions.length === 0 ? (
                    <p className="mt-2 text-sm text-muted-foreground">None drafted yet.</p>
                  ) : (
                    <ul className="mt-3 flex flex-col gap-5">
                      {questions.map((question) => {
                        const person = question.sme_person_id ? names.get(question.sme_person_id) : undefined;
                        return (
                          <li key={question.sme_question_id} className="border-t border-border pt-4 first:border-0 first:pt-0">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <h4 className="text-sm font-semibold">{question.subject}</h4>
                              <span className="flex flex-wrap items-center gap-2">
                                <GovernanceChip verdict={SME_TONE[question.status] ?? "amber"}>{label(question.status)}</GovernanceChip>
                                <span className="text-xs text-muted-foreground">
                                  {question.status === "answered" ? `Answered ${formatDeadline(question.answered_at, null)}` : dueInLabel(question.due_at)}
                                </span>
                              </span>
                            </div>
                            <p className="mt-1 text-sm text-muted-foreground">
                              To {person?.name ?? "Unassigned"}
                              {person?.department ? `, ${person.department}` : ""} · {label(question.domain)}
                            </p>
                            <pre className="mt-3 max-w-3xl whitespace-pre-wrap text-pretty font-sans text-sm leading-relaxed">{question.body}</pre>
                            <div className="mt-3 flex flex-wrap items-center gap-3">
                              <CopyButton text={`${question.subject}\n\n${question.body}`} name={person?.name ?? "the unassigned owner"} />
                              {question.status === "pending_dispatch_approval" && (
                                <ActionForm
                                  className="flex items-center gap-3"
                                  action={approveQuestionDispatch.bind(null, rfp_id)}
                                  submitLabel="Approve dispatch"
                                  busyLabel="Approving…"
                                  variant="default"
                                >
                                  <input type="hidden" name="sme_question_id" value={question.sme_question_id} />
                                </ActionForm>
                              )}
                            </div>
                            {question.answer_text ? (
                              <p className="mt-3 max-w-3xl text-pretty text-sm leading-relaxed">{question.answer_text}</p>
                            ) : (
                              <ActionForm
                                className="mt-3 flex flex-col gap-2"
                                action={recordQuestionAnswer.bind(null, rfp_id)}
                                submitLabel="Record answer"
                                busyLabel="Recording…"
                              >
                                <input type="hidden" name="sme_question_id" value={question.sme_question_id} />
                                <label htmlFor={`answer-${question.sme_question_id}`} className="text-sm font-medium">
                                  What did they say?
                                </label>
                                <Textarea id={`answer-${question.sme_question_id}`} name="answer_text" rows={4} className="max-w-3xl" />
                              </ActionForm>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Panel>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
