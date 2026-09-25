import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, requirements, response_items, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { draftVersions, openQuestionsFor } from "@/lib/draft/draft";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { routingFor } from "@/lib/draft/confidence";
import { policy } from "@/config/policy";
import { actorName } from "@/lib/shell/people";
import { encodeFlag } from "@/components/tsi/governance-map";
import { byLabel, labelFixer } from "@/lib/rfp/source-label";
import { filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "./answer-filters";
import { checkedVersions } from "@/lib/governance/run";
import { committingTsi } from "@/lib/review/triage";
import { byRisk } from "@/lib/review/risk-order";

/**
 * WO-UI-07. One read for Write › Answers: the list rows with their latest state,
 * and the selected answer with everything the column and the acts need.
 */

export { ANSWER_FILTERS, filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "./answer-filters";

/** AI plan 3.6: the answers waiting on review, riskiest first; unranked ones keep list order. */
function reviewQueue(rows: AnswerRow[]): AnswerRow[] {
  return rows
    .filter((r) => filterOf(r) === "review")
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (a.row.risk_rank ?? Infinity) - (b.row.risk_rank ?? Infinity) || a.i - b.i)
    .map((x) => x.row);
}

/**
 * Audit W-09. Where Write opens: the riskiest answer waiting for a read (AI plan 3.6), then the
 * first question with no draft, then the first question, inside the filter when one is set.
 */
export function landingRow(rows: AnswerRow[], filter: AnswerFilter, q = ""): AnswerRow | undefined {
  const pool = rows.filter((r) => matchesFilter(r, filter, q));
  const from = pool.length ? pool : rows;
  return reviewQueue(from)[0] ?? from.find((r) => filterOf(r) === "todraft") ?? from[0];
}

/** The next answer after `id` in the filter's review queue, wrapping once; null when none. */
export function nextOpenRow(rows: AnswerRow[], id: string, filter: AnswerFilter, q = ""): AnswerRow | null {
  const queue = reviewQueue(rows.filter((r) => matchesFilter(r, filter, q)));
  const at = queue.findIndex((r) => r.requirement_id === id);
  const ordered = [...queue.slice(at + 1), ...queue.slice(0, Math.max(at, 0))];
  return ordered.find((r) => r.requirement_id !== id) ?? null;
}

/** "4.01" → "Section 4". A label with no dot, or none, groups under "Other". */
export function sectionOf(label: string | null): string {
  const m = label ? /^\s*([A-Za-z]?\d+)[.\-]/.exec(label) : null;
  return m ? `Section ${m[1]}` : "Other";
}

export function answerRows(db: Db, rfpId: string, actorId: string): AnswerRow[] {
  const questions = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfpId), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
  const latest = new Map<string, typeof response_items.$inferSelect>();
  const all = db.select().from(response_items).where(eq(response_items.rfp_id, rfpId)).all();
  for (const d of all) {
    if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);
  }
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const fix = labelFixer(db, rfpId);
  const rank = reviewRanks(db, questions, [...latest.values()], all);
  return byLabel(questions, (q) => fix(q.source_label), (q) => q.ordinal).map((q) => {
    const d = latest.get(q.requirement_id);
    return {
      requirement_id: q.requirement_id,
      label: fix(q.source_label) ?? `#${q.ordinal + 1}`,
      text: q.requirement_text,
      section: sectionOf(q.source_label),
      status: d?.status ?? null,
      version: d?.version ?? null,
      flags: (d?.governance_flags ?? []).map((f) => ({ kind: f.kind, verdict: f.verdict })),
      owner_id: q.proposed_domain_owner_id ?? null,
      owner_name: q.proposed_domain_owner_id ? actorName(q.proposed_domain_owner_id, roster) : null,
      mine: q.proposed_domain_owner_id === actorId || d?.edited_by === actorId || d?.owner_approved_by === actorId,
      flagged: (d?.governance_flags ?? []).some((f) => {
        const family = encodeFlag(f).family;
        return family === "blocked" || family === "contradicts";
      }),
      risk_rank: d ? (rank.get(d.response_item_id) ?? null) : null,
    };
  });
}

/** AI plan 3.6: each answer waiting on review's place in `byRisk`, the order Today reviews in too. */
function reviewRanks(
  db: Db,
  questions: Array<typeof requirements.$inferSelect>,
  latest: Array<typeof response_items.$inferSelect>,
  all: Array<typeof response_items.$inferSelect>,
): Map<string, number> {
  const waiting = latest.filter((d) => filterOf(d) === "review");
  const text = new Map(questions.map((q) => [q.requirement_id, q.requirement_text] as const));
  const ordinal = new Map(questions.map((q) => [q.requirement_id, q.ordinal] as const));
  const binding = committingTsi(db, waiting, (id) => text.get(id) ?? "");
  const checked = checkedVersions(db, waiting.map((d) => d.response_item_id));
  const order = byRisk(
    waiting,
    (d) => ({ flags: d.governance_flags, binding: binding.has(d.response_item_id), risk_score: d.risk_score, checked: checked.has(d.response_item_id) }),
    (a, b) => (ordinal.get(a.requirement_id) ?? 0) - (ordinal.get(b.requirement_id) ?? 0),
  );
  return new Map(order.map((d, i) => [d.response_item_id, i] as const));
}

export interface Approval {
  actor_id: string;
  at: string;
  override_reason: string | null;
  overridden_flags: string[];
}

/** The approval as recorded: the event carries the reason and what it overrode. */
function approvalFor(db: Db, item: typeof response_items.$inferSelect): Approval | null {
  if (!item.owner_approved_by || !item.owner_approved_at) return null;
  const event = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.approved"), eq(workflow_events.related_object_id, item.response_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const meta = (event?.metadata ?? {}) as { override_reason?: string | null; overridden_flags?: string[] };
  return {
    actor_id: event?.actor_id ?? item.owner_approved_by,
    at: event?.event_at ?? item.owner_approved_at,
    override_reason: meta.override_reason ?? null,
    overridden_flags: meta.overridden_flags ?? [],
  };
}

export function answerDetail(db: Db, rfpId: string, requirementId: string, version?: string) {
  const q = db.select().from(requirements).where(eq(requirements.requirement_id, requirementId)).get();
  if (!q || q.rfp_id !== rfpId) return null;
  const versions = draftVersions(db, rfpId, requirementId);
  const item = versions.find((v) => String(v.version) === version) ?? versions[0] ?? null;
  const frozen = item?.retrieval_snapshot_id ? frozenSourcesFor(db, item.retrieval_snapshot_id) : null;
  // How this version's words came to be: the last edit or restore in its history.
  const made = item?.change_history.findLast((h) => h.action === "edited" || h.action === "restored");
  return {
    requirement: {
      requirement_id: q.requirement_id,
      label: labelFixer(db, rfpId)(q.source_label) ?? `#${q.ordinal + 1}`,
      text: q.requirement_text,
      response_type: q.response_type,
      category: q.category,
      mandatory_level: q.mandatory_level,
      answer_slot: q.answer_slot ?? null,
      character_limit: q.character_limit,
      owner_id: q.proposed_domain_owner_id ?? null,
    },
    versions: versions.map((v) => ({ version: v.version, created_at: v.created_at, status: v.status })),
    latestVersion: versions[0]?.version ?? null,
    item: item && {
      response_item_id: item.response_item_id,
      version: item.version,
      status: item.status,
      response_text: item.response_text,
      claims: item.claims,
      flags: item.governance_flags as GovernanceFlag[],
      confidence: item.confidence_profile ?? null,
      unsupported_inferences: item.unsupported_inferences,
      edited_by: item.edited_by,
      created_at: item.created_at,
      ai_run_id: item.ai_run_id,
      risk_score: item.risk_score,
      // Backlog M7: the version whose words a restore brought back, for the answer's header.
      restored_from: made?.action === "restored" ? (made.from_version ?? null) : null,
    },
    /** An older version whose words differ from the latest's, so restoring it writes something new. */
    restorable: !!item && item !== versions[0] && item.response_text !== versions[0].response_text,
    approval: item ? approvalFor(db, item) : null,
    /** Null when the version has no recorded snapshot (old drafts). */
    sourceSet: frozen ? frozen.used.map((s) => ({ content_item_id: s.content_item_id, rank: s.rank, title: s.title, trust_status: s.trust_status })) : null,
    routing: item?.confidence_profile ? routingFor(item.confidence_profile, policy, { claims: item.claims.length }) : null,
    openQuestions: item ? openQuestionsFor(db, item.ai_run_id) : [],
  };
}

export type AnswerDetail = NonNullable<ReturnType<typeof answerDetail>>;

/** Audit W-09. Why an answer is back with the writer: the latest send-back, as recorded. */
export function sentBackNote(db: Db, response_item_id: string): { actor_id: string; at: string; reason: string | null } | null {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.sent_back"), eq(workflow_events.related_object_id, response_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return e ? { actor_id: e.actor_id, at: e.event_at, reason: e.reason } : null;
}
