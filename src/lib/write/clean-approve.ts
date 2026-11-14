import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, response_items } from "@/lib/domain/schema";
import { countVerdicts } from "@/lib/tsi/governance-map";
import { policy } from "@/config/policy";
import { routingFor } from "@/lib/draft/confidence";
import { openQuestionsByRun } from "@/lib/draft/draft";
import { checkedVersions } from "@/lib/governance/run";
import { sourceChanges } from "@/lib/library/source-changes";
import { approveResponse } from "@/lib/review/states";
import { storedBinding } from "@/lib/review/binding";
import { plainText } from "@/lib/text/rich";
import { questionChangedSince } from "./question-changed";

/**
 * An answer is clean when nothing about it asks for a person's judgement: the checks
 * ran on this version and every claim reads as supported, confidence clears every policy line, the
 * drafter left no open question or unsupported inference, no cited library text changed, and it
 * fits the character limit. Flagged answers, and answers Jev reads as committing TSI, never approve
 * in bulk (write-answers.md).
 */
export function cleanAnswerIds(db: Db, rfp_id: string): string[] {
  const rows = db
    .select({ r: response_items, limit: requirements.character_limit, requirement: requirements.requirement_text })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(eq(response_items.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if ((latest.get(row.r.requirement_id)?.r.version ?? 0) < row.r.version) latest.set(row.r.requirement_id, row);
  const open = [...latest.values()].filter(({ r }) => r.status === "drafted" || r.status === "needs_domain_review" || r.status === "owner_review");
  if (!open.length) return [];
  const checked = checkedVersions(db, open.map(({ r }) => r.response_item_id));
  const changed = new Set(sourceChanges(db, { rfp_id }).map((c) => c.response_item_id));
  // An answer that commits TSI (a price, a service level, a legal term) is read on its own, never in
  // bulk. It needs a read of these very words: an edit that added a commitment has no read yet.
  const binding = storedBinding(db, open.map(({ r, requirement }) => ({ key: r.response_item_id, requirement, answer: r.response_text })));
  const commitLine = policy.drafting.binding_accept.value;
  // D-521: an answer written on words its question no longer has is read on its own.
  const moved = questionChangedSince(db, open.map(({ r }) => r));
  const asked = openQuestionsByRun(db, open.map(({ r }) => r.ai_run_id));
  // An answer with a change or a best guess waiting on it waits for a person to decide that first (Lite Draft page).
  const waiting = new Set(
    db
      .select({ id: proposed_changes.target_id })
      .from(proposed_changes)
      .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending")))
      .all()
      .map((w) => w.id),
  );
  return open
    .filter(({ r, limit }) => {
      if (!checked.has(r.response_item_id) || changed.has(r.response_item_id) || moved.has(r.response_item_id) || waiting.has(r.requirement_id)) return false;
      const commits = binding.get(r.response_item_id);
      if (commits === undefined || commits >= commitLine) return false;
      const v = countVerdicts(r.governance_flags);
      if (v.blocked || v.contradicts || v.unverified || r.claims.length === 0) return false;
      if (!r.confidence_profile || routingFor(r.confidence_profile, policy, { claims: r.claims.length }).required_reviews.length) return false;
      if (r.unsupported_inferences.length || (r.ai_run_id ? (asked.get(r.ai_run_id)?.length ?? 0) : 0)) return false;
      // D-423: a blank left from a best guess is never approved in bulk.
      if (leftoversIn(r.response_text).length) return false;
      return limit === null || plainText(r.response_text).length <= limit;
    })
    .map(({ r }) => r.response_item_id);
}

/** Approves each clean answer on its own record: one event per answer, re-checked at the moment of approval. */
export function approveCleanAnswers(db: Db, rfp_id: string, actor_id: string, response_item_ids: string[]): { approved: number; skipped: number } {
  const clean = new Set(cleanAnswerIds(db, rfp_id));
  let approved = 0;
  for (const id of response_item_ids) {
    if (!clean.has(id)) continue;
    const r = approveResponse(db, { response_item_id: id, actor_id, note: "Approved with the clean answers: checks green, confidence above every line, nothing open." });
    if (r.ok) approved++;
  }
  return { approved, skipped: response_item_ids.length - approved };
}
