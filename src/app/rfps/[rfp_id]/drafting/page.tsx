import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { GovernanceChip, TrustChip, type Verdict } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { DraftButton } from "@/components/draft/draft-button";
import { AutoRefresh } from "@/components/extract/auto-refresh";
import { ActionForm, CopyButton } from "@/components/review/review-forms";
import { Input } from "@/components/ui/input";
import { VersionPicker } from "@/components/draft/version-picker";
import { getDb } from "@/lib/domain/db";
import { requirements, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import { draftVersions, openQuestionsFor } from "@/lib/draft/draft";
import { DRAFTS_PER_CLICK, estimatedDraftCostUsd, latestDraftingJob } from "@/lib/draft/batch";
import { isJobLive } from "@/lib/extract/jobs";
import { ownedDomains, smeQuestionsFor } from "@/lib/review/sme";
import { routingFor } from "@/lib/draft/confidence";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { policy } from "@/config/policy";
import { GovernancePanel } from "@/components/governance/governance-panel";
import { draftOneAnswer, draftRemainingAnswers } from "./actions";
import { runGovernanceChecks } from "./governance-actions";
import { approveQuestionDispatch, draftQuestion, recordQuestionAnswer } from "../review/actions";

export const metadata = { title: "Drafting · TSI RFX platform" };
export const dynamic = "force-dynamic";

const LABEL = "text-xs font-semibold uppercase text-muted-foreground";

/** Worst verdict wins: one red citation is what a reviewer needs to see first. */
const WORST: Verdict[] = ["blocked", "red", "amber", "green"];
function worstVerdict(flags: GovernanceFlag[]): Verdict | null {
  for (const verdict of WORST) if (flags.some((f) => f.verdict === verdict)) return verdict;
  return null;
}

/** The model writes `[<content_item_id>; <content_item_id>]`. Show the rank instead. */
const CITATION = /\[([0-9a-f]{8}-[0-9a-f-]{27}(?:\s*[;,]\s*[0-9a-f]{8}-[0-9a-f-]{27})*)\]/g;
function withCitations(text: string, rankById: Map<string, number>) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(CITATION)) {
    out.push(text.slice(last, match.index));
    const ranks = match[1]
      .split(/[;,]/)
      .map((id) => rankById.get(id.trim()))
      .filter((rank) => rank !== undefined);
    out.push(
      ranks.length > 0 ? (
        <sup key={match.index} className="ml-0.5 rounded-sm bg-muted px-1 text-[11px] font-semibold tabular-nums text-accent-strong">
          {ranks.join(", ")}
          <span className="sr-only"> cited from source {ranks.join(" and ")} in the frozen set</span>
        </sup>
      ) : (
        <sup key={match.index} className="ml-0.5 text-[11px] font-semibold text-gov-red">
          uncited
        </sup>
      ),
    );
    last = match.index + match[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export default async function DraftingPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  const basePath = `/rfps/${rfp_id}/drafting`;

  const questions = await db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => r.kind === "question");
  const drafts = await db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all();

  // Latest version per requirement, for the list's status chips.
  const latest = new Map<string, typeof response_items.$inferSelect>();
  for (const d of drafts) if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);

  const selected = questions.find((r) => r.requirement_id === query.requirement) ?? questions.find((r) => latest.has(r.requirement_id)) ?? questions[0];
  const versions = selected ? draftVersions(db, rfp_id, selected.requirement_id) : [];
  const item = versions.find((v) => String(v.version) === query.version) ?? versions[0];

  const frozen = item?.retrieval_snapshot_id ? frozenSourcesFor(db, item.retrieval_snapshot_id) : null;
  const rankById = new Map((frozen?.used ?? []).map((s) => [s.content_item_id, s.rank] as const));
  const citationFlags = (item?.governance_flags ?? []).filter((f) => f.kind === "citation_check");
  const routing = item?.confidence_profile ? routingFor(item.confidence_profile, policy, { claims: item.claims.length }) : null;
  const openQuestions = item ? openQuestionsFor(db, item.ai_run_id) : [];

  const remaining = questions.length - latest.size;
  const perDraft = await estimatedDraftCostUsd(db, rfp_id);
  const job = latestDraftingJob(db, rfp_id);
  const drafting = isJobLive(job);
  // Questions asked before any draft exists (nothing relevant in the library).
  const smeQuestions = selected && !item ? smeQuestionsFor(db, rfp_id).filter((q) => q.requirement_id === selected.requirement_id && !q.response_item_id) : [];
  const domains = selected && !item ? ownedDomains(db) : [];

  return (
    <>
      <PageHeader
        title="Drafting"
        lede="Each answer is written from a frozen set of library sources and nothing else. Every claim is read back against the source it cites. Nothing here approves anything. That happens in review."
        actions={
          <DraftButton
            rfpId={rfp_id}
            run={draftRemainingAnswers}
            variant="outline"
            label="Draft all remaining"
            busyLabel="Starting…"
            disabled={remaining === 0 || drafting}
            hint={
              remaining === 0
                ? "Every question has a draft."
                : `${remaining} without a draft${perDraft ? ` · about $${(perDraft * Math.min(remaining, DRAFTS_PER_CLICK)).toFixed(2)} for the next ${DRAFTS_PER_CLICK}` : ""}`
            }
          />
        }
      />

      <AutoRefresh active={drafting} />
      {drafting && job && (
        <p className="mb-4 text-sm text-muted-foreground" role="status">
          Drafting in the background: {job.progress_message ?? "starting"} ({Math.round(job.progress * 100)}%). This page updates on its own.
        </p>
      )}
      {job?.status === "failed" && (
        <p className="mb-4 text-sm text-gov-red" role="status">
          Last run stopped: {job.error}
        </p>
      )}

      {questions.length === 0 ? (
        <Panel>
          <EmptyState
            title="No questions to answer yet"
            body="Run extraction on the extraction tab. Every requirement it reads as a question appears here, ready to draft."
            action={
              <Link className="text-accent-strong underline underline-offset-2" href={`/rfps/${rfp_id}/extraction`}>
                Open extraction
              </Link>
            }
          />
        </Panel>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(17rem,21rem)_minmax(0,1fr)] lg:items-start">
          {/* Left: every question, its draft status, and what to do next. */}
          <Panel className="max-h-[42rem] overflow-y-auto" scrollLabel="Question requirements">
            <div className="sticky top-0 border-b border-border bg-card px-4 py-3">
              <h2 className="text-sm font-semibold">
                {latest.size} of {questions.length} drafted
              </h2>
            </div>
            <ul>
              {questions.map((requirement) => {
                const draft = latest.get(requirement.requirement_id);
                const isSelected = requirement.requirement_id === selected?.requirement_id;
                return (
                  <li key={requirement.requirement_id} className="border-b border-border last:border-0">
                    <Link
                      href={`${basePath}?requirement=${requirement.requirement_id}`}
                      aria-current={isSelected ? "true" : undefined}
                      className={`flex flex-col gap-1.5 px-4 py-3 hover:bg-muted focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${isSelected ? "bg-muted" : ""}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-muted-foreground">{requirement.source_label ?? `#${requirement.ordinal + 1}`}</span>
                        {draft ? (
                          <GovernanceChip verdict={draft.status === "needs_domain_review" ? "amber" : "green"}>
                            {label(draft.status)} v{draft.version}
                          </GovernanceChip>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not drafted</span>
                        )}
                      </span>
                      <span className="line-clamp-2 text-pretty text-sm">{requirement.requirement_text}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Panel>

          {/* Right: the selected requirement, its sources, its draft and its flags. */}
          <div className="grid gap-5">
            {selected && (
              <Panel className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={LABEL}>{selected.source_label ?? `Requirement #${selected.ordinal + 1}`}</p>
                    <p className="mt-1 max-w-3xl text-pretty text-[15px]">{selected.requirement_text}</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {label(selected.response_type)}
                      {selected.character_limit ? ` · ${selected.character_limit} character limit` : ""}
                      {selected.answer_slot ? ` · ${selected.answer_slot.sheet} ${selected.answer_slot.cell}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <DraftButton
                      rfpId={rfp_id}
                      requirementId={selected.requirement_id}
                      run={draftOneAnswer}
                      label={item ? "Draft this answer again" : "Draft this answer"}
                      busyLabel="Retrieving and drafting…"
                      variant={item ? "outline" : "default"}
                    />
                    {item && <VersionPicker basePath={basePath} requirementId={selected.requirement_id} versions={versions} current={item.version} />}
                  </div>
                </div>
              </Panel>
            )}

            {!item ? (
              <>
                <Panel>
                  <EmptyState
                    title="No draft for this question yet"
                    body="Drafting retrieves the library answers that match, freezes that set, and writes from it. You see the sources it used before you read a word of the draft. When nothing in the library is relevant, ask an expert below instead."
                  />
                </Panel>
                {selected && (
                  <Panel className="p-5">
                    <h2 className="text-base font-semibold">Ask an expert</h2>
                    <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                      One model call writes the question. Nothing sends: approving the dispatch records who approved it and hands you the body to send yourself.
                    </p>
                    <ActionForm
                      className="mt-3 flex flex-wrap items-end gap-3"
                      action={draftQuestion.bind(null, rfp_id)}
                      submitLabel="Draft SME question"
                      busyLabel="Drafting…"
                    >
                      <input type="hidden" name="requirement_id" value={selected.requirement_id} />
                      <span className="flex min-w-64 flex-1 flex-col gap-1">
                        <label htmlFor="sme-open-question" className="text-xs font-medium text-muted-foreground">What do you need to know?</label>
                        <Input id="sme-open-question" name="open_question" required aria-required="true" autoComplete="off" />
                      </span>
                      <span className="flex flex-col gap-1">
                        <label htmlFor="sme-domain" className="text-xs font-medium text-muted-foreground">Routes to the owner of</label>
                        <select
                          id="sme-domain"
                          name="domain"
                          defaultValue=""
                          className="h-9 rounded-md border border-border bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        >
                          <option value="">Pick a domain</option>
                          {domains.map((domain) => (
                            <option key={domain} value={domain}>{label(domain)}</option>
                          ))}
                        </select>
                      </span>
                    </ActionForm>
                    {smeQuestions.length > 0 && (
                      <ul className="mt-5 flex flex-col gap-5">
                        {smeQuestions.map((question) => (
                          <li key={question.sme_question_id} className="border-t border-border pt-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <h3 className="text-sm font-semibold">{question.subject}</h3>
                              <GovernanceChip verdict={question.status === "answered" ? "green" : "amber"}>{label(question.status)}</GovernanceChip>
                            </div>
                            <pre className="mt-2 max-w-3xl whitespace-pre-wrap text-pretty font-sans text-sm leading-relaxed">{question.body}</pre>
                            <div className="mt-3 flex flex-wrap items-center gap-3">
                              <CopyButton text={`${question.subject}\n\n${question.body}`} name={label(question.domain)} />
                              {question.status === "pending_dispatch_approval" && (
                                <ActionForm className="flex items-center gap-3" action={approveQuestionDispatch.bind(null, rfp_id)} submitLabel="Approve dispatch" busyLabel="Approving…" variant="default">
                                  <input type="hidden" name="sme_question_id" value={question.sme_question_id} />
                                </ActionForm>
                              )}
                            </div>
                            {question.answer_text ? (
                              <p className="mt-3 max-w-3xl text-pretty text-sm leading-relaxed">{question.answer_text}</p>
                            ) : (
                              question.status !== "pending_dispatch_approval" && (
                                <ActionForm className="mt-3 flex flex-wrap items-end gap-3" action={recordQuestionAnswer.bind(null, rfp_id)} submitLabel="Record answer" busyLabel="Recording…">
                                  <input type="hidden" name="sme_question_id" value={question.sme_question_id} />
                                  <span className="flex min-w-64 flex-1 flex-col gap-1">
                                    <label htmlFor={`answer-${question.sme_question_id}`} className="text-xs font-medium text-muted-foreground">What the SME said</label>
                                    <Input id={`answer-${question.sme_question_id}`} name="answer_text" autoComplete="off" />
                                  </span>
                                </ActionForm>
                              )
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Panel>
                )}
              </>
            ) : (
              <>
                {frozen && (
                  <Panel className="p-5">
                    <h2 className="text-base font-semibold">Sources the drafter could see</h2>
                    <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                      Frozen before the draft was written. Nothing outside this set could be cited.
                      {frozen.stale.length > 0 && ` ${frozen.stale.length} retrieved item${frozen.stale.length === 1 ? " was" : "s were"} left out because the library text changed since.`}
                    </p>
                    <ol className="mt-3 flex flex-col gap-2">
                      {frozen.used.map((source) => (
                        <li key={source.content_item_id} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="w-5 shrink-0 text-right font-semibold tabular-nums text-muted-foreground">{source.rank}</span>
                          <span className="min-w-0 flex-1 truncate">{source.title}</span>
                          <span className="tabular-nums text-muted-foreground">used {source.usage_count ?? 0} times</span>
                          <TrustChip status={source.trust_status} />
                        </li>
                      ))}
                      {frozen.stale.map((source) => (
                        <li key={source.content_item_id} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                          <span className="w-5 shrink-0 text-right tabular-nums">{source.rank}</span>
                          <span className="min-w-0 flex-1 truncate line-through">{source.title}</span>
                          <GovernanceChip verdict="amber" explain="The library text changed after the snapshot was frozen, so this item was not given to the drafter.">
                            {source.missing ? "Gone from the library" : "Changed since"}
                          </GovernanceChip>
                        </li>
                      ))}
                    </ol>
                  </Panel>
                )}

                <Panel className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-base font-semibold">Draft, version {item.version}</h2>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {item.response_text.length} characters
                      {selected?.character_limit && item.response_text.length > selected.character_limit ? " (over the limit)" : ""}
                    </span>
                  </div>
                  <div className="mt-3 flex max-w-3xl flex-col gap-3 text-pretty text-[15px] leading-relaxed">
                    {item.response_text.split(/\n{2,}/).map((paragraph, i) => (
                      <p key={i}>{withCitations(paragraph, rankById)}</p>
                    ))}
                  </div>

                  {/*
                    ponytail: claims are listed under the draft rather than highlighted inline —
                    a claim is the model's paraphrase of a sentence, not a substring of it, so
                    there is no honest span to mark. Each claim carries its own citation verdict.
                  */}
                  <h3 className="mt-6 text-sm font-semibold">Claims, each read back against the source it cites</h3>
                  {item.claims.length === 0 ? (
                    <p className="mt-2 text-sm text-muted-foreground">The drafter made no citable claim.</p>
                  ) : (
                    <ul className="mt-3 flex flex-col gap-4">
                      {item.claims.map((claim, i) => {
                        const flags = citationFlags.filter((f) => f.claim_text === claim.claim_text);
                        const verdict = worstVerdict(flags);
                        return (
                          <li key={i} className="border-t border-border pt-3 first:border-0 first:pt-0">
                            <div className="flex flex-wrap items-center gap-2">
                              {verdict ? (
                                <GovernanceChip verdict={verdict} explain={flags.map((f) => f.detail).join(" ")}>
                                  {verdict === "green" ? "Supported" : verdict === "red" ? "Contradicted" : "Read it yourself"}
                                </GovernanceChip>
                              ) : (
                                <span className="text-xs text-muted-foreground">Not checked</span>
                              )}
                              <span className="text-xs text-muted-foreground">{label(claim.support_class)}</span>
                              {claim.source_ids.map((id) => (
                                <span key={id} className="text-xs tabular-nums text-muted-foreground">
                                  source {rankById.get(id) ?? "outside the set"}
                                </span>
                              ))}
                            </div>
                            <p className="mt-1.5 max-w-3xl text-pretty text-sm">{claim.claim_text}</p>
                            {flags.map((flag, j) => (
                              <p key={j} className="mt-1 max-w-3xl text-pretty text-xs text-muted-foreground">
                                {flag.detail}
                              </p>
                            ))}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Panel>

                <Panel className="p-5">
                  <h2 className="text-base font-semibold">Confidence and where this goes next</h2>
                  {item.confidence_profile ? (
                    <>
                      <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {(
                          [
                            ["Source support", item.claims.length === 0 ? null : item.confidence_profile.source_support],
                            ["Requirement coverage", item.confidence_profile.requirement_coverage],
                            ["Freshness", item.confidence_profile.freshness],
                            ["Promise risk", item.confidence_profile.promise_risk],
                            ["Overall", item.confidence_profile.overall],
                          ] as const
                        ).map(([name, value]) => (
                          <div key={name} className="flex flex-col gap-1">
                            <dt className={LABEL}>{name}</dt>
                            <dd>
                              {value === null ? <span className="text-sm text-muted-foreground">No claims to check</span> : <ConfidenceBand value={value} name={name} />}
                            </dd>
                          </div>
                        ))}
                      </dl>
                      <p className="mt-4 text-sm">
                        {routing && routing.required_reviews.length > 0 ? (
                          <>
                            This draft needs {routing.required_reviews.map((r) => label(r).toLowerCase()).join(", ")} before anyone approves it.
                          </>
                        ) : (
                          "No threshold was missed. A person still reads it before it is approved."
                        )}
                      </p>
                      {routing && routing.reasons.length > 0 && (
                        <ul className="mt-2 flex flex-col gap-1 text-sm text-muted-foreground">
                          {routing.reasons.map((reason) => (
                            <li key={reason.review}>
                              {label(reason.review)}: {reason.because}
                            </li>
                          ))}
                        </ul>
                      )}
                      {item.required_domain_reviews.length > 0 && (
                        <p className="mt-2 text-sm text-muted-foreground">Domains named: {item.required_domain_reviews.map((d) => label(d)).join(", ")}.</p>
                      )}
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-muted-foreground">This version carries no confidence profile.</p>
                  )}

                </Panel>

                <GovernancePanel rfpId={rfp_id} responseItemId={item.response_item_id} flags={item.governance_flags} riskScore={item.risk_score} runChecks={runGovernanceChecks} />

                {(item.unsupported_inferences.length > 0 || openQuestions.length > 0) && (
                  <Panel className="p-5">
                    <h2 className="text-base font-semibold">What the sources do not say</h2>
                    {item.unsupported_inferences.length > 0 && (
                      <>
                        <h3 className={`mt-3 ${LABEL}`}>Unsupported inferences</h3>
                        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                          {item.unsupported_inferences.map((inference, i) => (
                            <li key={i} className="flex gap-2">
                              <GovernanceChip verdict="amber">Unsupported</GovernanceChip>
                              <span className="text-pretty">{inference}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {openQuestions.length > 0 && (
                      <>
                        <h3 className={`mt-4 ${LABEL}`}>Open questions</h3>
                        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                          {openQuestions.map((question, i) => (
                            <li key={i} className="flex flex-wrap items-baseline gap-2">
                              <span className="text-pretty">{question}</span>
                              <Link
                                className="text-accent-strong underline decoration-accent-strong/40 underline-offset-2 hover:decoration-accent-strong"
                                href={`/rfps/${rfp_id}/review?requirement=${selected?.requirement_id}&question=${encodeURIComponent(question)}#sme`}
                                aria-label={`Ask an SME about: ${question}`}
                              >
                                Ask an SME
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </Panel>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
