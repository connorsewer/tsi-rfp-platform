import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, response_items } from "@/lib/domain/schema";
import { countVerdicts, encodeFlag } from "@/lib/tsi/governance-map";
import { policy } from "@/config/policy";
import { REVIEWS, routingFor } from "@/lib/draft/confidence";
import { openQuestionsByRun } from "@/lib/draft/draft";
import { checkedVersions } from "@/lib/governance/run";
import { sourceChanges } from "@/lib/library/source-changes";
import { approveResponse } from "@/lib/review/states";
import { storedBinding } from "@/lib/review/binding";
import { plainText } from "@/lib/text/rich";
import { questionChangedSince } from "./question-changed";
import { outlineSections } from "./sections";
import { addedWordsByQuestion, addedWordsIn, type AddedWords } from "./added-words";

/** D-530: the only unverified flags Approve clean lets through at the default: about the source, never the words' facts. */
const SOURCE_ONLY = new Set(["citation_check", "trust_status"]);

/**
 * An answer is clean when nothing in it can hurt TSI if it is approved in a batch (D-530, Signet Lite B4):
 * the checks ran on this version, no claim is blocked or contradicted, it cites a source, it holds no
 * blank, open drafter question or unsupported inference, no figure is missing from the registry, no
 * promise is unsettled and no source is restricted, it does not commit TSI (Jev's read, or a low promise
 * score), it answers the whole question, no cited library text or question words changed, nothing waits
 * on it, and it fits the limit. A partly supported citation, an unreviewed or stale source, low source
 * support or low freshness shows on the answer's mark instead. `policy.drafting.clean_strict` on keeps
 * those out too, as before D-530 (write-answers.md).
 */
export function cleanAnswerIds(db: Db, rfp_id: string, strict = policy.drafting.clean_strict.value): string[] {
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
  let added: Map<string, AddedWords[]> | null = null;
  return open
    .filter(({ r, limit }) => {
      if (!checked.has(r.response_item_id) || changed.has(r.response_item_id) || moved.has(r.response_item_id) || waiting.has(r.requirement_id)) return false;
      const commits = binding.get(r.response_item_id);
      if (commits === undefined || commits >= commitLine) return false;
      const v = countVerdicts(r.governance_flags);
      // D-595: an answer must rest on at least one source; one written wholly as application is read on its own.
      if (v.blocked || v.contradicts || !r.claims.some((c) => c.source_ids.length > 0)) return false;
      if (!r.confidence_profile) return false;
      // The drafter's own open question is a blank in another form; an unsupported inference is words with no source.
      if (r.unsupported_inferences.length || (r.ai_run_id ? (asked.get(r.ai_run_id)?.length ?? 0) : 0)) return false;
      const reviews = routingFor(r.confidence_profile, policy, { claims: r.claims.length }).required_reviews;
      if (strict) {
        if (v.unverified || reviews.length) return false;
      } else {
        // D-530: only a partly supported citation or an unreviewed or stale source lets an answer in; a figure not
        // in the registry, an unsettled promise and a restricted source keep it out, flag by flag.
        if (r.governance_flags.some((f) => encodeFlag(f).family === "unverified" && !SOURCE_ONLY.has(f.kind))) return false;
        // Low source support and low freshness let it in; low promise risk (a commitment by another measure) and
        // low coverage (it does not answer the whole question) keep it out.
        if (reviews.some((review) => review !== REVIEWS.domain && review !== REVIEWS.content_owner)) return false;
      }
      // D-423: a blank left from a best guess is never approved in bulk.
      if (leftoversIn(r.response_text).length) return false;
      // D-540: words a person added with no source are read on their own, never approved in bulk. The citation
      // check's flag on them is a source-only flag D-530 lets through, so the rule is here, by the record. Read once, last.
      added ??= addedWordsByQuestion(db, rfp_id);
      if (addedWordsIn(r, added.get(r.requirement_id) ?? []).length) return false;
      return limit === null || plainText(r.response_text).length <= limit;
    })
    .map(({ r }) => r.response_item_id);
}

/** D-530: the clean answers under one section's heading, the ones its "Approve N clean answers" names. */
export function cleanInSection(db: Db, rfp_id: string, section_id: string): string[] {
  const section = outlineSections(db, rfp_id).find((s) => s.section_id === section_id);
  if (!section) return [];
  const clean = cleanAnswerIds(db, rfp_id);
  if (!clean.length) return [];
  const under = new Set(section.question_ids);
  const rows = db
    .select({ id: response_items.response_item_id, requirement_id: response_items.requirement_id })
    .from(response_items)
    .where(inArray(response_items.response_item_id, clean))
    .all();
  return rows.filter((r) => under.has(r.requirement_id)).map((r) => r.id);
}

/**
 * Approves each clean answer on its own record: one event per answer, re-checked at the moment of approval.
 * With a section, the re-check also holds each answer to that section.
 */
export function approveCleanAnswers(db: Db, rfp_id: string, actor_id: string, response_item_ids: string[], section_id?: string): { approved: number; skipped: number } {
  const clean = new Set(section_id ? cleanInSection(db, rfp_id, section_id) : cleanAnswerIds(db, rfp_id));
  const flags = new Map(
    db
      .select({ id: response_items.response_item_id, flags: response_items.governance_flags })
      .from(response_items)
      .where(inArray(response_items.response_item_id, response_item_ids.filter((id) => clean.has(id))))
      .all()
      .map((r) => [r.id, r.flags.filter((f) => SOURCE_ONLY.has(f.kind) && encodeFlag(f).family === "unverified").length]),
  );
  let approved = 0;
  for (const id of response_item_ids) {
    if (!clean.has(id)) continue;
    const r = approveResponse(db, { response_item_id: id, actor_id, note: cleanNote(flags.get(id) ?? 0) });
    if (r.ok) approved++;
  }
  return { approved, skipped: response_item_ids.length - approved };
}

/** The note each answer approved with the clean answers carries: what was true of it, in its own words. */
export function cleanNote(unverified: number): string {
  const base = "Approved with the clean answers: no blocked or contradicted claim, no blank, nothing that commits TSI.";
  return unverified ? `${base} ${unverified === 1 ? "1 claim is" : `${unverified} claims are`} not yet matched to a source.` : base;
}
