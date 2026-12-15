import { and, asc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { actorKinds, kindOf } from "@/lib/domain/actor-kind";
import { bid_decisions, requirements, response_items, rfp_opportunities, shipped_answers, triage_decision_packages, workflow_events } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { countedOutcomes } from "@/lib/outcomes/signals";
import { notPractice } from "@/lib/tour/practice-scope";
import { isApprovedStatus } from "@/lib/review/approved";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-450. The Phase 0 measures: how long a bid took, how much hand work its question list needed, how much of
 * each first AI draft people kept, and whether the bid recommendation matched the result. Read only: every
 * function here selects, none writes. Computed from the record (events and answer versions), never from hours
 * people type in.
 */

/** Acts that change the question list by hand. Each event is one fix: a bulk removal of 50 rows is 50 events. */
export const FIX_EVENTS: ReadonlySet<string> = new Set([
  "requirement.edited",
  "requirement.removed",
  "requirement.added",
  "requirement.moved",
  "requirement.heading_print_set",
  "requirement.question_print_set",
  "requirements.reread",
]);

/** Time in Signet is counted in windows of this many minutes: a person who acted in a window spent it. */
export const TOUCH_WINDOW_MINUTES = 5;


/**
 * Who is a person, by D-447's rule (`src/lib/domain/actor-kind.ts`): an account's actor id, a People id, an
 * erased colleague or the one id from before sign-in ids. An agent, a system step or a module name is never a
 * person, whatever its actor_type says. Read once for all RFPs.
 */
export const personIds = (db: Db): ReadonlySet<string> => actorKinds(db);

/** Words as a multiset: lowercase runs of letters and digits. */
export function words(text: string): Map<string, number> {
  const bag = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) bag.set(w, (bag.get(w) ?? 0) + 1);
  return bag;
}

/**
 * Draft survival (D-450): the share of the first AI version's words still in the approved text, counted as a
 * multiset (a word the first version used three times survives up to three times). Word order is ignored:
 * moving a sentence is not losing it. Null when the first version has no words.
 */
export function survival(first: string, approved: string): number | null {
  const a = words(first);
  const b = words(approved);
  let total = 0;
  let kept = 0;
  for (const [w, n] of a) {
    total += n;
    kept += Math.min(n, b.get(w) ?? 0);
  }
  return total ? kept / total : null;
}

export interface AnswerSurvival {
  requirement_id: string;
  /** "ai_first": the first version came from a model. "hand_first": a person wrote it first; counted apart. */
  origin: "ai_first" | "hand_first";
  share: number | null;
}

/**
 * For each question whose latest version is approved: its first AI version against that approved text. A
 * question first written by hand (and maybe redrafted by AI later) is reported as hand_first, so it never
 * lifts or lowers the AI number.
 */
export function draftSurvival(db: Db, rfp_id: string): AnswerSurvival[] {
  const byReq = new Map<string, Array<typeof response_items.$inferSelect>>();
  for (const v of db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).orderBy(asc(response_items.version)).all()) {
    const list = byReq.get(v.requirement_id) ?? [];
    list.push(v);
    byReq.set(v.requirement_id, list);
  }
  const out: AnswerSurvival[] = [];
  for (const [requirement_id, versions] of byReq) {
    const latest = versions.at(-1)!;
    if (!isApprovedStatus(latest.status)) continue;
    const firstAi = versions.find((v) => v.ai_run_id);
    if (!firstAi) continue;
    const handFirst = versions[0] !== firstAi;
    out.push({ requirement_id, origin: handFirst ? "hand_first" : "ai_first", share: survival(firstAi.response_text, latest.response_text) });
  }
  return out;
}

/** A question's words and its sent piece's question must share this much (of the larger bag) to read as one question. */
export const SAME_QUESTION_SHARE = 0.6;

/**
 * How much two question texts share, as a share of the larger one's words, so a one-word piece never reads as the same
 * question as a long one that contains it. 0 when either has none.
 */
export function questionOverlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  let shared = 0;
  let nx = 0;
  let ny = 0;
  for (const [w, n] of x) {
    nx += n;
    shared += Math.min(n, y.get(w) ?? 0);
  }
  for (const n of y.values()) ny += n;
  return nx && ny ? shared / Math.max(nx, ny) : 0;
}

/**
 * Each question paired with at most one sent piece, and each piece with at most one question: the one whose words it
 * shares most, at SAME_QUESTION_SHARE or more, best pairs first so a close match is never taken by a looser one. The
 * one pairing rule for a final against a bid's questions (D-595's measure and the final's pairs, library/final-pairs.ts).
 */
export function pairByQuestion(questions: ReadonlyArray<{ id: string; text: string }>, pieces: ReadonlyArray<{ id: string; text: string }>): Array<{ question: string; piece: string }> {
  const pairs: Array<{ question: string; piece: string; score: number }> = [];
  for (const q of questions) {
    for (const p of pieces) {
      const score = questionOverlap(q.text, p.text);
      if (score >= SAME_QUESTION_SHARE) pairs.push({ question: q.id, piece: p.id, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedQ = new Set<string>();
  const usedP = new Set<string>();
  const out: Array<{ question: string; piece: string }> = [];
  for (const { question, piece } of pairs) {
    if (usedQ.has(question) || usedP.has(piece)) continue;
    usedQ.add(question);
    usedP.add(piece);
    out.push({ question, piece });
  }
  return out;
}

export interface FinalSurvival {
  requirement_id: string;
  /** Share of the first AI version's words that are in the final the team sent. */
  kept: number | null;
  /** Share of the sent final's words the first AI version already had: how close to final the first draft came. */
  covered: number | null;
}

/**
 * D-595 baseline: each question's first AI version against the answer the team actually sent, read from the final
 * proposal uploaded for this RFP (`shipped_answers`). Work in Word counts here, where D-450's survival sees only
 * answers approved in Signet. Each sent piece pairs with at most one question: the one whose words it shares most,
 * at SAME_QUESTION_SHARE or more. A removed question, one with no AI version, or one with no sent piece is left out.
 */
export function finalSurvival(db: Db, rfp_id: string): FinalSurvival[] {
  const sent = db.select({ id: shipped_answers.shipped_answer_id, question: shipped_answers.question, section: shipped_answers.section, answer: shipped_answers.answer_text }).from(shipped_answers).where(eq(shipped_answers.rfp_id, rfp_id)).all();
  if (!sent.length) return [];
  const asked = new Map(db.select({ id: requirements.requirement_id, text: requirements.requirement_text }).from(requirements).where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, REMOVED_STATUS))).all().map((r) => [r.id, r.text] as const));
  const firstAi = new Map<string, string>();
  for (const v of db.select({ req: response_items.requirement_id, text: response_items.response_text, ai: response_items.ai_run_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).orderBy(asc(response_items.version)).all()) {
    if (v.ai && asked.has(v.req) && !firstAi.has(v.req)) firstAi.set(v.req, v.text);
  }
  const out: FinalSurvival[] = [];
  const pieces = new Map(sent.map((p) => [p.id, p]));
  const questions = [...firstAi.keys()].map((id) => ({ id, text: asked.get(id) ?? "" }));
  for (const { question, piece } of pairByQuestion(questions, sent.map((p) => ({ id: p.id, text: p.question || p.section })))) {
    const first = firstAi.get(question)!;
    out.push({ requirement_id: question, kept: survival(first, pieces.get(piece)!.answer), covered: survival(pieces.get(piece)!.answer, first) });
  }
  return out;
}

export interface RfpMeasures {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string | null;
  lifecycle_state: string;
  /** First package file captured; the clock every "days" figure starts from. Null when no file came in. */
  started_at: string | null;
  days: {
    list_confirmed: number | null;
    first_draft: number | null;
    last_draft: number | null;
    first_approval: number | null;
    last_download: number | null;
    receipt: number | null;
  };
  requirements: number;
  fixes: number;
  fixes_per_100: number | null;
  /** Minutes a person acted on this RFP in Signet, in TOUCH_WINDOW_MINUTES windows. Work in Word or email is not seen. */
  touch_minutes: number;
  people: number;
  survival: { ai_first: number; hand_first: number; ai_first_mean: number | null };
  /** D-595 baseline: questions paired with the uploaded final, and the mean shares (`finalSurvival`). */
  final: { paired: number; kept_mean: number | null; covered_mean: number | null };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const round1 = (x: number) => Math.round(x * 10) / 10;

export function measureRfp(db: Db, rfp: Pick<typeof rfp_opportunities.$inferSelect, "rfp_id" | "rfp_name" | "issuer_name" | "lifecycle_state">, persons: ReadonlySet<string>): RfpMeasures {
  const events = db
    .select({ type: workflow_events.event_type, at: workflow_events.event_at, actor: workflow_events.actor_id })
    .from(workflow_events)
    .where(eq(workflow_events.rfp_id, rfp.rfp_id))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const started = events.find((e) => e.type === "package_item.captured")?.at ?? null;
  const t0 = started ? Date.parse(started) : null;
  const dayOf = (at: string | undefined) => (t0 === null || at === undefined ? null : round1((Date.parse(at) - t0) / DAY_MS));
  const firstOf = (type: string) => events.find((e) => e.type === type)?.at;
  const lastOf = (type: string) => events.findLast((e) => e.type === type)?.at;

  const byPeople = events.filter((e) => kindOf(e.actor, persons) === "person");
  const fixes = byPeople.filter((e) => FIX_EVENTS.has(e.type)).length;
  const windows = new Set(byPeople.map((e) => `${e.actor}|${Math.floor(Date.parse(e.at) / (TOUCH_WINDOW_MINUTES * 60_000))}`));
  const reqs = db
    .select({ status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp.rfp_id))
    .all()
    .filter((r) => r.status !== REMOVED_STATUS).length;
  const answers = draftSurvival(db, rfp.rfp_id);
  const ai = answers.filter((a) => a.origin === "ai_first");
  const final = finalSurvival(db, rfp.rfp_id);

  return {
    ...rfp,
    started_at: started,
    days: {
      list_confirmed: dayOf(lastOf("requirements.confirmed")),
      first_draft: dayOf(firstOf("response_item.drafted")),
      last_draft: dayOf(lastOf("response_item.drafted")),
      first_approval: dayOf(firstOf("response_item.approved")),
      last_download: dayOf(lastOf("proposal.downloaded")),
      receipt: dayOf(firstOf("submission.receipt_recorded")),
    },
    requirements: reqs,
    fixes,
    fixes_per_100: reqs ? round1((fixes / reqs) * 100) : null,
    touch_minutes: windows.size * TOUCH_WINDOW_MINUTES,
    people: new Set(byPeople.map((e) => e.actor)).size,
    survival: {
      ai_first: ai.length,
      hand_first: answers.length - ai.length,
      ai_first_mean: mean(ai.flatMap((a) => (a.share === null ? [] : [a.share]))),
    },
    final: {
      paired: final.length,
      kept_mean: mean(final.flatMap((f) => (f.kept === null ? [] : [f.kept]))),
      covered_mean: mean(final.flatMap((f) => (f.covered === null ? [] : [f.covered]))),
    },
  };
}

/** Every RFP but practice ones, with at least one event a person made: the bids people worked in Signet. */
export function measureAll(db: Db): RfpMeasures[] {
  const persons = personIds(db);
  return db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, lifecycle_state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    .where(notPractice(rfp_opportunities.rfp_id))
    .all()
    .map((r) => measureRfp(db, r, persons))
    .filter((m) => m.people > 0);
}

export interface CalibrationRow {
  rfp_id: string;
  rfp_name: string;
  recommended: string | null;
  decided: string | null;
  overridden: boolean;
  /** The counted outcome (won or lost, reconciled with the CRM), or null when none counts yet. */
  outcome: "won" | "lost" | null;
}

/** Each RFP with a decision package or a bid decision: what Signet recommended, what a person decided, how it went. */
export function calibration(db: Db): CalibrationRow[] {
  const recommended = new Map<string, { v: number; d: string }>();
  for (const p of db.select({ rfp_id: triage_decision_packages.rfp_id, v: triage_decision_packages.version, d: triage_decision_packages.recommended_decision }).from(triage_decision_packages).all()) {
    const seen = recommended.get(p.rfp_id);
    if (!seen || p.v > seen.v) recommended.set(p.rfp_id, { v: p.v, d: p.d });
  }
  const decided = new Map<string, { at: string; d: string; o: boolean }>();
  for (const b of db.select({ rfp_id: bid_decisions.rfp_id, at: bid_decisions.decided_at, d: bid_decisions.decision, o: bid_decisions.override_flag }).from(bid_decisions).all()) {
    const seen = decided.get(b.rfp_id);
    if (!seen || b.at > seen.at) decided.set(b.rfp_id, { at: b.at, d: b.d, o: b.o });
  }
  const outcomes = countedOutcomes(db);
  const names = new Map(db.select({ id: rfp_opportunities.rfp_id, n: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all().map((r) => [r.id, r.n] as const));
  return [...new Set([...recommended.keys(), ...decided.keys()])]
    .filter((id) => names.has(id))
    .map((id) => ({
      rfp_id: id,
      rfp_name: names.get(id)!,
      recommended: recommended.get(id)?.d ?? null,
      decided: decided.get(id)?.d ?? null,
      overridden: decided.get(id)?.o ?? false,
      outcome: outcomes.get(id)?.final_outcome ?? null,
    }));
}
