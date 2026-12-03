import { and, desc, eq } from "drizzle-orm";
import { GUESS_SET_ASIDE_BY } from "./guess-hold";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { bestGuessWriterTask, type BestGuessOutputT } from "@/lib/ai-gateway/tasks/best-guess-writer";
import { proposed_changes, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { currentResponse } from "@/lib/domain/latest-version";
import { propose } from "@/lib/changes/proposed";
import { retrieveForRequirement } from "@/lib/retrieve/retrieve";
import { createRetrievalSnapshot, loadSnapshotSources, type SnapshotSource } from "@/lib/retrieve/snapshot";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import type { CertificationSet } from "@/lib/governance/certification-set";
import { COMPANY } from "@/lib/rfp/entity";
import { destinations } from "@/lib/extract/destinations";
import { draftingRefusal, openQuestionsFor, partHeadings } from "./draft";
import { libraryScope } from "./library-scope";
import { frozenSlice, sourceStanding } from "./sources";
import { sourceNotes } from "./source-notes";
import { ownAnswerIds } from "@/lib/retrieve/own-answers";
import { recordEvent } from "@/lib/domain/events";
import { blankText } from "./blanks";
import { policy } from "@/config/policy";

export { BLANK, blankText, blanksOf } from "./blanks";

/**
 * D-423. A best guess for the parts of a question the library does not cover. A person presses for
 * it; it never runs on its own. It searches the library again for each missing part (one search
 * for the whole question missed wording the library had), writes cited sentences where a source
 * says the thing, and a blank for every TSI fact no source states. The guess waits as a proposed
 * change (source `best_guess`) until a person keeps it, which saves it as that person's edit.
 *
 * In the answer a blank reads "[To confirm: How many inbound calls a week?]": the leftovers check
 * (retrieve/import/tidy.ts) names it on Final check and it stops the final file (D-423, Connor's yes).
 */

/** Prices, legal and contract terms, certifications, insurance and licences: only an expert can fill these. Autopilot asks the expert for them. */
export const EXPERTS_ONLY = new Set(["pricing", "legal", "contractual", "certification", "insurance", "licensing"]);

const NO_GUESS_CATEGORY = "Signet does not guess at prices, legal terms or certifications. Ask an expert.";

/**
 * D-525 (Signet Lite A6): whether a person's press for a best guess is refused for this category. Off by default
 * (`policy.drafting.best_guess_experts_only`): these questions get a strict guess, labels and blanks only. The one
 * place the switch is read: the act and the Answers page both ask here.
 */
export function guessRefused(category: string, on: boolean = policy.drafting.best_guess_experts_only.value): string | null {
  return on && EXPERTS_ONLY.has(category) ? NO_GUESS_CATEGORY : null;
}

/** Money in words: a sign, a currency word, a rate. */
const MONEY = /[$€£]|\b(?:dollars?|cents?|usd|fees?|price[sd]?|pricing|costs?|rates?|per (?:hour|account|call|month|year|letter|minute|item|record|page))\b/i;

/**
 * D-525: a strict guess is labels and blanks only, with no likely values. For an experts-only category, or a question whose
 * own words hold money or name a standard, whatever its category: an old price is not this bid's price, and no
 * guess may say TSI holds a certification.
 */
export function strictGuess(requirement: { category: string; requirement_text: string }): boolean {
  return EXPERTS_ONLY.has(requirement.category) || MONEY.test(requirement.requirement_text) || new RegExp(STANDARD.source, "i").test(requirement.requirement_text);
}
export const GUESS_WAITING = "A best guess is already waiting on this answer. Keep it or remove it first.";
export const GUESS_DROPPED = "Signet could not write a best guess that keeps every TSI fact as a blank, so nothing was proposed. Ask an expert.";

/** Sources read per missing part, and in all. */
const PER_PART = 3;
const MAX_SOURCES = 8;


const MARK = /\[\[(b\d{1,2})\]\]/g;
const CITE = /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\s*;\s*[0-9a-f-]{36})*)\]/gi;

/** Standards and certifications a guess may name only from a source, or where the question names them. */
const STANDARD = /\b(?:HIPAA|HITECH|HITRUST|SOC|SSAE|ISAE|PCI|ISO|NIST|FedRAMP|StateRAMP|FISMA|CMMC|GDPR|CCPA|FDCPA|TCPA|FCRA|GLBA)\b/gi;

type Guess = NonNullable<BestGuessOutputT["result"]>;
type Gap = Guess["gaps"][number];

/**
 * Why a gap is dropped, or null when it keeps every TSI fact as a blank. Pure, so the test reads it
 * directly. Outside blanks and cited sentences: no figure the question does not give, no
 * certification claim, no other TSI company. A cited sentence may hold only figures its sources hold.
 */
export function gapProblem(gap: Gap, ctx: { question: string; sources: Map<string, string>; otherCompanies: string[]; certifications: CertificationSet; strict?: boolean }): string | null {
  const ids = new Set(gap.blanks.map((b) => b.id));
  for (const m of gap.text.matchAll(MARK)) if (!ids.has(m[1])) return `blank ${m[1]} has no question`;
  for (const b of gap.blanks) if (!gap.text.includes(`[[${b.id}]]`)) return `blank ${b.id} is not in the words`;
  const words = `${gap.heading}\n${gap.text}`.replace(MARK, " ");
  const allowed = new Set(ctx.question.match(/\d[\d,.]*/g) ?? []);
  if (ctx.strict) {
    const strict = strictProblem(gap, words, ctx.question, allowed, ctx.certifications);
    if (strict) return strict;
  }
  // A citation after the full stop belongs to the sentence before it.
  for (const sentence of words.split(/(?<=[.!?:])\s+(?!\[[0-9a-f]{8}-)|\n+/i)) {
    const cited = [...sentence.matchAll(CITE)].flatMap((m) => m[1].split(/\s*;\s*/).map((id) => id.toLowerCase()));
    if (cited.some((id) => !ctx.sources.has(id))) return "cites a source outside the search";
    const bare = sentence.replace(CITE, " ");
    const held = cited.map((id) => ctx.sources.get(id) ?? "").join("\n");
    for (const n of bare.match(/\d[\d,.]*/g) ?? []) {
      const figure = n.replace(/[.,]+$/, "");
      if (!allowed.has(figure) && !held.includes(figure)) return `states a figure no source gives: ${figure}`;
    }
    // A cited sentence may say what its source says, short of a claim TSI may never make. An
    // uncited one names no standard the question does not, and makes no certification claim at all.
    const flags = certificationCheck(bare, ctx.certifications);
    if (flags.some((f) => f.verdict === "blocked" || f.verdict === "red")) return "states a certification";
    if (!cited.length) {
      if (flags.length) return "states a certification";
      // Only as a label in the buyer's words ("HIPAA compliance:"), never as a sentence about TSI.
      const label = /:\s*$/.test(sentence) || sentence.trim() === gap.heading.trim();
      const named = (bare.match(STANDARD) ?? []).find((t) => !label || !new RegExp(`\\b${t}\\b`, "i").test(ctx.question));
      if (named) return `names a standard no source gives: ${named}`;
    }
  }
  if (ctx.otherCompanies.some((c) => words.includes(c))) return "names another TSI company";
  return null;
}

/**
 * D-525: one rule for a strict guess. Outside its blanks every line is a label: it ends in ":" or is the part's heading.
 * Nothing is cited. A label, and a blank's question, hold a figure, money or a standard only where the question does;
 * a blank's question makes no certification claim either.
 */
function strictProblem(gap: Gap, words: string, question: string, allowed: Set<string>, certifications: CertificationSet): string | null {
  const heading = gap.heading.trim();
  const inQuestion = (text: string): string | null => {
    for (const n of text.match(/\d[\d,.]*/g) ?? []) if (!allowed.has(n.replace(/[.,]+$/, ""))) return `states a figure the question does not give: ${n}`;
    const money = text.match(MONEY);
    if (money && !new RegExp(MONEY.source, "i").test(question)) return `names money the question does not: ${money[0]}`;
    for (const t of text.match(STANDARD) ?? []) if (!new RegExp(`\\b${t}\\b`, "i").test(question)) return `names a standard the question does not: ${t}`;
    return null;
  };
  if (new RegExp(CITE.source, "i").test(words)) return "cites a source in a strict guess";
  for (const line of words.split(/(?<=:)\s+|\n+/)) {
    const label = line.trim();
    if (!label) continue;
    if (!label.endsWith(":") && label !== heading) return `says more than a label in a strict guess: ${label.slice(0, 40)}`;
    const problem = inQuestion(label);
    if (problem) return problem;
  }
  for (const b of gap.blanks) {
    const problem = inQuestion(b.question);
    if (problem) return `blank ${b.id} ${problem}`;
    if (certificationCheck(b.question, certifications).some((f) => f.verdict === "blocked" || f.verdict === "red")) return `blank ${b.id} states a certification`;
  }
  return null;
}

/** The guess as the answer's words: a "# " heading for each part where the answer takes headings (D-424), then its words with blanks. */
export function guessWords(gaps: Gap[], headings: boolean): string {
  return gaps
    .map((g) => {
      const byId = new Map(g.blanks.map((b) => [b.id, b] as const));
      const body = g.text.replace(MARK, (_m, id: string) => blankText(byId.get(id)?.question ?? "What goes here?")).trim();
      return headings ? `# ${g.heading.trim().replace(/[.:]+$/, "")}\n\n${body}` : body;
    })
    .join("\n\n");
}

export type BestGuessResult = { ok: true; change_id: string; blanks: number; parts: number } | { ok: false; reason: string };

export async function writeBestGuess(
  db: Db,
  gateway: AiGateway,
  input: { rfp_id: string; requirement_id: string; actor_id: string; correlation_id: string },
): Promise<BestGuessResult> {
  const refusal = draftingRefusal(db, input.rfp_id);
  if (refusal) return { ok: false, reason: refusal };
  const requirement = db.select().from(requirements).where(and(eq(requirements.requirement_id, input.requirement_id), eq(requirements.rfp_id, input.rfp_id))).get();
  if (!requirement || requirement.kind !== "question") return { ok: false, reason: "Only a question takes a best guess." };
  const refused = guessRefused(requirement.category);
  if (refused) return { ok: false, reason: refused };
  const strict = strictGuess(requirement);
  const latest = currentResponse(db, input.requirement_id);
  const waiting = waitingGuess(db, input.requirement_id);
  if (waiting && waiting.base_version === (latest?.version ?? 0)) return { ok: false, reason: GUESS_WAITING };
  // A guess written on an older version is withdrawn: the new one reads the answer as it stands.
  if (waiting) withdrawGuess(db, waiting.proposed_change_id);

  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;
  const scope = libraryScope(rfp);
  const open = latest ? openQuestionsFor(db, latest.ai_run_id) : [];
  const parts = open.length ? open : [requirement.requirement_text];

  // Phase 1: the answer's own sources stay readable (its citations must still resolve), then a search for each missing part.
  const kept: SnapshotSource[] = latest?.retrieval_snapshot_id ? loadSnapshotSources(db, latest.retrieval_snapshot_id).filter((s) => !s.stale && (latest.source_content_item_ids ?? []).includes(s.content_item_id)) : [];
  const found: SnapshotSource[] = [];
  for (const part of parts.slice(0, 6)) {
    const r = await retrieveForRequirement(db, gateway, {
      rfp_id: input.rfp_id,
      requirement_id: input.requirement_id,
      requirement_text: part,
      lob: scope.lob,
      excludeLob: scope.excludeLob,
      sharedIfNeutral: scope.sharedIfNeutral,
      limit: 10,
      correlation_id: input.correlation_id,
    });
    found.push(...r.sources.filter((s) => !s.stale && s.body.trim()).slice(0, PER_PART));
  }
  const seen = new Set<string>();
  const set = [...kept, ...found].filter((s) => (seen.has(s.content_item_id) ? false : (seen.add(s.content_item_id), true))).slice(0, kept.length + MAX_SOURCES);
  const snapshot = createRetrievalSnapshot(db, {
    rfp_id: input.rfp_id,
    requirement_id: input.requirement_id,
    query: parts.join("\n"),
    filters: { best_guess: true },
    hits: set.map((s) => ({ content_item_id: s.content_item_id, title: s.title, content_hash: s.content_hash, trust_status: s.trust_status, usage_count: s.usage_count, origin: "", line_of_business_tags: [], domain_tags: [], lexical_rank: s.lexical_rank, score: s.score, snippet: "" })),
  });
  const ids = set.map((s) => s.content_item_id);
  const texts = new Map(set.map((s) => [s.content_item_id, frozenSlice(s, parts.join("\n"))] as const));

  // Phase 2: the frozen set and nothing else.
  const headings = partHeadings(requirement, { note: false, summary: false, destination: destinations(db, input.rfp_id).get(requirement.requirement_id)?.value });
  const run = await gateway.generate(
    bestGuessWriterTask,
    {
      requirement_id: requirement.requirement_id,
      requirement_text: requirement.requirement_text,
      current_answer: latest ? { source_object_type: "current_answer", source_object_id: latest.response_item_id, text: latest.response_text } : null,
      open_questions: open,
      retrieved_sources: set.map((s) => ({ source_object_type: "content_item", source_object_id: s.content_item_id, text: texts.get(s.content_item_id)! })),
      source_standing: sourceStanding(set, ownAnswerIds(db, requirement.requirement_id), sourceNotes(db, ids), { entity: scope.bidder, lob: rfp.line_of_business }),
      bidder: COMPANY[scope.bidder],
      part_headings: headings,
      strict,
    },
    { rfp_id: input.rfp_id, correlation_id: input.correlation_id, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, source_reference_ids: ids },
  );
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, reason: run.output.failure?.summary?.trim() || GUESS_DROPPED };
  const result = run.output.result;
  if (result.skipped || !result.gaps.length) return { ok: false, reason: result.skipped?.trim() || "The answer already covers every part of the question." };

  const others = Object.entries(COMPANY).filter(([k]) => k !== scope.bidder).map(([, name]) => name).filter((n) => n !== COMPANY[scope.bidder]);
  const gaps = result.gaps.filter((g) => gapProblem(g, { question: requirement.requirement_text, sources: texts, otherCompanies: others, certifications: certificationsForRfp(db, input.rfp_id), strict }) === null);
  if (!gaps.length) return { ok: false, reason: GUESS_DROPPED };

  const words = guessWords(gaps, headings);
  const base = latest?.response_text ?? "";
  const cited = [...new Set([...words.matchAll(CITE)].flatMap((m) => m[1].split(/\s*;\s*/).map((id) => id.toLowerCase())))];
  const keptIds = latest?.source_content_item_ids ?? [];
  const sourceIds = [...new Set([...keptIds, ...cited])];
  const byId = new Map(set.map((s) => [s.content_item_id, s] as const));
  const change_id_batch = propose(db, {
    rfp_id: input.rfp_id,
    source: "best_guess",
    actor_id: input.actor_id,
    // Batched by the call, as Ask's revise is by its turn, so a turn's proposals read as one.
    batch_id: input.correlation_id,
    proposals: [
      {
        target_type: "response_item",
        target_id: input.requirement_id,
        base_version: latest?.version ?? 0,
        base_text: base,
        current_version: latest?.version ?? 0,
        proposed_text: base.trim() ? `${base.trimEnd()}\n\n${words}` : words,
        reason: `Best guess for ${gaps.length === 1 ? "one part" : `${gaps.length} parts`} the library does not cover.`,
        ai_run_id: run.ai_run_id,
        provenance: {
          retrieval_snapshot_id: snapshot.retrieval_snapshot_id,
          source_content_item_ids: sourceIds,
          sources: sourceIds.map((id) => ({ source_object_type: "content_item" as const, source_object_id: id, locator_value: byId.get(id)?.title ?? id, checksum: byId.get(id)?.content_hash ?? null })),
          claims: latest?.claims ?? [],
          unsupported_inferences: [],
        },
      },
    ],
  });
  const change = db.select({ id: proposed_changes.proposed_change_id }).from(proposed_changes).where(and(eq(proposed_changes.batch_id, change_id_batch), eq(proposed_changes.target_id, input.requirement_id), eq(proposed_changes.source, "best_guess"))).orderBy(desc(proposed_changes.created_at)).get()!;
  return { ok: true, change_id: change.id, blanks: gaps.reduce((n, g) => n + g.blanks.length, 0), parts: gaps.length };
}

/** The blanks a best-guess run left, with their likely values, for the page and for Ask. Read from the run (rule 4). */
export function guessBlanks(output: unknown, strict: boolean): Array<{ question: string; likely: { value: string; source_id: string } | null }> {
  const result = (output as { result?: { result?: Guess | null } } | null)?.result?.result;
  // D-525: a strict guess has no likely values, so no Use press can put an old price or a certification line in.
  return (result?.gaps ?? []).flatMap((g) => g.blanks.map((b) => ({ question: b.question, likely: strict ? null : b.likely })));
}

/** The best guess waiting on a question, if any. */
export function waitingGuess(db: Db, requirement_id: string) {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.decision, "pending")))
    .get();
}

/** A guess whose answer moved on is set aside by the system, never kept: a person reads the next one against the answer as it stands. */
function withdrawGuess(db: Db, proposed_change_id: string) {
  const done = db
    .update(proposed_changes)
    .set({ decision: "rejected", decided_by: GUESS_SET_ASIDE_BY, decided_at: new Date().toISOString(), note: "Withdrawn: the answer changed since the guess was written." })
    .where(and(eq(proposed_changes.proposed_change_id, proposed_change_id), eq(proposed_changes.decision, "pending")))
    .run();
  if (!done.changes) return;
  const row = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, proposed_change_id)).get()!;
  recordEvent(db, {
    correlation_id: row.batch_id,
    rfp_id: row.rfp_id,
    event_type: "proposed_change.rejected",
    actor_type: "system",
    actor_id: "draft.writeBestGuess",
    previous_state: "pending",
    new_state: "rejected",
    reason: "Withdrawn: the answer changed since the guess was written.",
    related_object_type: row.target_type,
    related_object_id: row.target_id,
    metadata: { source: row.source, batch_id: row.batch_id, base_version: row.base_version, withdrawn: true },
  });
}
