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

/**
 * WO-UI-07. One read for Write › Answers: the list rows with their latest state,
 * and the selected answer with everything the column and the acts need.
 */

/**
 * Audit W-09. "mine" reads as Needs me: questions I own that aren't approved yet. "flagged" is an
 * answer with a blocked or contradicting claim. Every filter always shows, so the bar never shifts.
 */
export type AnswerFilter = "all" | "mine" | "todraft" | "review" | "flagged" | "approved";
export const ANSWER_FILTERS: readonly AnswerFilter[] = ["all", "mine", "todraft", "review", "flagged", "approved"];

export interface AnswerRow {
  requirement_id: string;
  label: string;
  text: string;
  section: string;
  /** Latest version's status, or null when nothing is drafted. */
  status: string | null;
  version: number | null;
  flags: Array<{ kind: string; verdict: string }>;
  /** Who writes it: `requirements.proposed_domain_owner_id`, a person id or the actor's own id. */
  owner_id: string | null;
  owner_name: string | null;
  mine: boolean;
  /** A blocked or contradicting claim on the latest version. */
  flagged: boolean;
}

const APPROVED = new Set(["approved", "final"]);

export function filterOf(row: Pick<AnswerRow, "status" | "mine">): "todraft" | "review" | "approved" {
  if (!row.status || row.status === "not_started") return "todraft";
  return APPROVED.has(row.status) ? "approved" : "review";
}

export function matchesFilter(row: Pick<AnswerRow, "status" | "mine" | "flagged" | "label" | "text">, filter: AnswerFilter, q = ""): boolean {
  const state = filterOf(row);
  if (filter === "mine" && !(row.mine && state !== "approved")) return false;
  if (filter === "flagged" && !row.flagged) return false;
  if ((filter === "todraft" || filter === "review" || filter === "approved") && state !== filter) return false;
  if (!q) return true;
  const needle = q.toLowerCase();
  return row.label.toLowerCase().includes(needle) || row.text.toLowerCase().includes(needle);
}

/**
 * Audit W-09. Where Write opens: the first answer waiting for a read, then the first question with
 * no draft, then the first question, inside the filter when one is set.
 */
export function landingRow(rows: AnswerRow[], filter: AnswerFilter, q = ""): AnswerRow | undefined {
  const pool = rows.filter((r) => matchesFilter(r, filter, q));
  const from = pool.length ? pool : rows;
  return from.find((r) => filterOf(r) === "review") ?? from.find((r) => filterOf(r) === "todraft") ?? from[0];
}

/** The next answer after `id` in the filter that still needs someone, wrapping once; null when none. */
export function nextOpenRow(rows: AnswerRow[], id: string, filter: AnswerFilter, q = ""): AnswerRow | null {
  const pool = rows.filter((r) => matchesFilter(r, filter, q));
  const at = pool.findIndex((r) => r.requirement_id === id);
  const ordered = [...pool.slice(at + 1), ...pool.slice(0, Math.max(at, 0))];
  return ordered.find((r) => r.requirement_id !== id && filterOf(r) === "review") ?? null;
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
  for (const d of db.select().from(response_items).where(eq(response_items.rfp_id, rfpId)).all()) {
    if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);
  }
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const fix = labelFixer(db, rfpId);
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
    };
  });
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
