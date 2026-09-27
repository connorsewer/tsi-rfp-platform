import { and, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { latestOutcomes } from "@/lib/outcomes/signals";
import { notPractice } from "@/lib/tour/practice-scope";
import { rfpShortName } from "@/components/rfp/short-name";
import { proseText } from "@/lib/text/rich";
import { byLabel, labelFixer } from "@/lib/rfp/source-label";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { storedJudgeRead } from "@/lib/ai-gateway/judge";
import { advisory, readChoice } from "@/lib/ai-gateway/judge-read";
import { withoutMarkers } from "@/lib/export/word-tags";
import { response_items } from "@/lib/domain/schema";
import { policy } from "@/config/policy";

/**
 * D-036. The contract exceptions library, read from answers TSI already approved: a contract
 * term in this RFP (indemnity, an insurance limit, breach notice, data residency) is shown
 * beside the position TSI took on the same term before, who approved it and how that bid
 * ended. No model and no new table. Legal exceptions stay on the always-human list: this only
 * saves starting from zero, and the answer is still written and approved by a person.
 */

export const CLAUSES = [
  ["form_of_agreement", "Form of agreement", /\b(form of (agreement|contract)|terms and conditions|without material changes|accepts? the terms|standard (agreement|contract))\b/i],
  ["indemnity", "Indemnity", /\bindemni\w*|hold harmless/i],
  ["liability_cap", "Limitation of liability", /\blimitation of liability|liability (cap|limit)|consequential damages/i],
  ["insurance_cgl", "General liability insurance", /\bcommercial general liability|\bCGL\b/i],
  ["insurance_auto", "Automobile insurance", /\bautomobile|motor liability/i],
  ["insurance_professional", "Professional liability insurance", /\bprofessional liability|errors (&|and) omissions|\bE&O\b/i],
  ["insurance_cyber", "Cyber insurance", /\bcyber (liability|insurance)|network security (and|&) privacy liability/i],
  ["insurance_crime", "Crime or fidelity bond", /\bcrime|fidelity|surety bond/i],
  ["insurance_workers", "Workers' compensation", /\bworkers['’]? comp/i],
  ["insurance_certificate", "Certificates of insurance", /\bcertificates? of insurance|additional insured/i],
  ["breach_notice", "Breach notice", /\b(breach|incident)[^.]{0,60}\bnotif\w*|notif\w*[^.]{0,60}\b(breach|incident)/i],
  ["data_residency", "Data residency", /\bdata (residency|sovereignty|location)|(stored|hosted|reside|remain)[^.]{0,40}\b(in|within) (canada|the (united states|u\.s\.|province))/i],
  ["data_ownership", "Data ownership", /\b(ownership|authority) (of|over) [^.]{0,40}(data|information)|retains? ownership/i],
  ["termination", "Termination", /\btermination (for|without|on) |terminate (this|the) (agreement|contract)/i],
  ["payment_terms", "Payment and commission", /\bcommission rate|payment terms|net \d{2}\b|invoic\w* (within|terms)/i],
  ["audit_rights", "Audit rights", /\bright to audit|audit rights|(inspect|audit) (the )?(records|books)/i],
  ["settlement_authority", "Settlement authority", /\bsettlement (payment )?arrangements?|approval (on|for) (any )?settlement/i],
] as const;
export type ClauseKey = (typeof CLAUSES)[number][0];

/** The categories extraction gives contract terms. Anything else is only read when it names a term plainly. */
const CONTRACT_CATEGORIES = new Set(["contractual", "legal", "insurance", "privacy", "compliance", "financial"]);

export function clauseOf(text: string, category: string | null): { key: ClauseKey; label: string } | null {
  if (category && !CONTRACT_CATEGORIES.has(category)) return null;
  const hit = CLAUSES.find(([, , re]) => re.test(text));
  return hit ? { key: hit[0], label: hit[1] } : null;
}

export type Position = "exception" | "accepted" | "stated";

const EXCEPTION = /\b(takes? (an )?exceptions?|exceptions? to|propos\w+ (to|that|the following)|requests? (that|to)|subject to (negotiation|mutual)|reserves? the right|cannot accept|does not accept|not able to accept|would (need|require)|amend\w*|modif\w*|negotiat\w*|redline\w*|mutual(ly)? agreed?)\b/i;
const ACCEPTED = /\b(accepts?|agrees?|will comply|complies|confirms?|acknowledges?|maintains?|carries|currently holds?|is insured)\b/i;

/** The keyword guess: took an exception, accepted the term, or only described what it does. */
export function keywordPosition(text: string): Position {
  if (EXCEPTION.test(text)) return "exception";
  if (ACCEPTED.test(text)) return "accepted";
  return "stated";
}

/**
 * Jev audit step 5. The keyword guess reads "maintains" as accepting and any "amend" as an
 * exception, so a sentence like "TSI maintains cyber cover and would amend limits on request"
 * lands wherever the first word matched. Jev reads the answer once, when its checks run (a
 * version is always checked before it can be approved), and the stored read replaces the guess
 * at or above the policy line. Pages only look the read up, so opening one never spends.
 */
const POSITIONS: Position[] = ["exception", "accepted", "stated"];

export const POSITION_QUESTION: JudgeQuestion = {
  kind: "choice",
  id: "position",
  question: "This is TSI's answer to a contract term in an RFP. What position does it take on the term?",
  options: [...POSITIONS],
  descriptions: {
    exception: "TSI takes an exception: it asks to change, limit, negotiate or not accept the term",
    accepted: "TSI accepts the term as written, or confirms it already meets it",
    stated: "TSI only describes what it does, without accepting or objecting to the term",
  },
};

const ANSWER_CHARS = 3_000;
const positionState = (text: string) => ({ answer: proseText(withoutMarkers(text)).replace(/\s+/g, " ").trim().slice(0, ANSWER_CHARS) });

/** Jev's stored read of these words, when it clears the line; else null. */
export function storedPosition(db: Db, text: string): Position | null {
  const read = storedJudgeRead(db, positionState(text), [POSITION_QUESTION]);
  if (!read?.calibrated) return null;
  const a = readChoice(read, "position");
  return a && POSITIONS.includes(a.choice as Position) && a.probability >= policy.decision.contract_position_accept.value ? (a.choice as Position) : null;
}

/** Jev's stored read when there is one that clears the line, else the keyword guess. */
export function positionOf(text: string, db?: Db): Position {
  return (db && storedPosition(db, text)) || keywordPosition(text);
}

/** Reads one version's position, when it answers a contract term. Advisory: without Jev the guess stands. */
export async function readContractPosition(db: Db, gateway: Pick<AiGateway, "judge">, response_item_id: string, correlation_id: string): Promise<boolean> {
  const row = db
    .select({ rfp_id: response_items.rfp_id, text: response_items.response_text, requirement: requirements.requirement_text, category: requirements.category })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(eq(response_items.response_item_id, response_item_id))
    .get();
  if (!row || !row.text.trim() || !clauseOf(row.requirement, row.category)) return false;
  const state = positionState(row.text);
  if (!state.answer) return false;
  const read = await advisory(() => gateway.judge(state, [POSITION_QUESTION], { rfp_id: row.rfp_id, correlation_id, cache: true, feature: "contract_position" }));
  return read !== null;
}

export interface PriorPosition {
  rfp_id: string;
  /** "SGI RFP 26-26 (2023)": short name and the year it was due, so a rebid reads apart. */
  rfp_label: string;
  requirement_id: string;
  label: string | null;
  position: Position;
  excerpt: string;
  approved_by: string | null;
  approved_at: string | null;
  outcome: string | null;
}

const excerpt = (t: string) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > 220 ? `${s.slice(0, s.lastIndexOf(" ", 218) > 150 ? s.lastIndexOf(" ", 218) : 218)}…` : s;
};

/** Every approved answer on a contract term in other RFPs, newest approval first, grouped by term. D-132: never a practice RFP's. */
function positionsByClause(db: Db, rfp_id: string): Map<ClauseKey, PriorPosition[]> {
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const outcomes = latestOutcomes(db);
  const by = new Map<ClauseKey, PriorPosition[]>();
  for (const rfp of db.select().from(rfp_opportunities).where(and(ne(rfp_opportunities.rfp_id, rfp_id), notPractice(rfp_opportunities.rfp_id))).all()) {
    const answers = latestResponses(db, rfp.rfp_id);
    const reqs = db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp.rfp_id), eq(requirements.kind, "question"))).all();
    const fix = labelFixer(db, rfp.rfp_id);
    for (const r of reqs) {
      const a = answers.get(r.requirement_id);
      if (!a || (a.status !== "approved" && a.status !== "final") || !a.response_text.trim()) continue;
      const clause = clauseOf(r.requirement_text, r.category);
      if (!clause) continue;
      const list = by.get(clause.key) ?? by.set(clause.key, []).get(clause.key)!;
      list.push({
        rfp_id: rfp.rfp_id,
        rfp_label: `${rfpShortName(rfp)} (${(rfp.submission_deadline ?? a.owner_approved_at ?? rfp.created_at).slice(0, 4)})`,
        requirement_id: r.requirement_id,
        label: fix(r.source_label),
        position: positionOf(a.response_text, db),
        excerpt: excerpt(proseText(a.response_text)),
        approved_by: a.owner_approved_by ? (names.get(a.owner_approved_by) ?? a.owner_approved_by) : null,
        approved_at: a.owner_approved_at,
        outcome: outcomes.get(rfp.rfp_id)?.final_outcome ?? null,
      });
    }
  }
  for (const list of by.values()) list.sort((x, y) => (y.approved_at ?? "").localeCompare(x.approved_at ?? ""));
  return by;
}

export interface ContractTerm {
  requirement_id: string;
  label: string | null;
  clause: { key: ClauseKey; label: string };
  /** The newest approved position on the same term elsewhere, or null when TSI hasn't answered it before. */
  last: PriorPosition | null;
  /** How many earlier positions there are in all, and how many took an exception. */
  earlier: number;
  exceptions: number;
}

/** This RFP's contract terms, in question order, each with TSI's last position on it. */
export function contractTerms(db: Db, rfp_id: string): ContractTerm[] {
  const reqs = db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"))).all();
  const fix = labelFixer(db, rfp_id);
  const terms = byLabel(reqs, (r) => fix(r.source_label), (r) => r.ordinal)
    .flatMap((r) => {
      const clause = clauseOf(r.requirement_text, r.category);
      return clause ? [{ r, clause }] : [];
    });
  if (!terms.length) return [];
  const prior = positionsByClause(db, rfp_id);
  return terms.map(({ r, clause }) => {
    const list = prior.get(clause.key) ?? [];
    return {
      requirement_id: r.requirement_id,
      label: fix(r.source_label),
      clause,
      last: list[0] ?? null,
      earlier: list.length,
      exceptions: list.filter((p) => p.position === "exception").length,
    };
  });
}

/** The one term a question asks about, for the line in Write. */
export function contractTermFor(db: Db, rfp_id: string, requirement_id: string): ContractTerm | null {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  if (!r || r.rfp_id !== rfp_id) return null;
  const clause = clauseOf(r.requirement_text, r.category);
  if (!clause) return null;
  const list = positionsByClause(db, rfp_id).get(clause.key) ?? [];
  return { requirement_id, label: labelFixer(db, rfp_id)(r.source_label), clause, last: list[0] ?? null, earlier: list.length, exceptions: list.filter((p) => p.position === "exception").length };
}
