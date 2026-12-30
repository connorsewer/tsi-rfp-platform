import { instantMs } from "@/lib/time/zone";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, ne, notInArray } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { buyerQuestionProposerTask } from "@/lib/ai-gateway/tasks/buyer-question-proposer";
import { withoutReversed } from "@/lib/actions/reverse";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { emit } from "@/lib/decide/context";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { buyer_questions, extracted_fields, jobs, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { numberSpots, readFileSpots, spotSegments, type FileSpotsOfFile, type FileSpotsRead } from "./file-spots";
import { askBuyer } from "./buyer-questions";
import { buyerRef, rowNamer } from "@/lib/extract/row-name";

/**
 * D-120. Questions for the buyer, suggested while there is still time to ask. Once the
 * decision package is written (the RFP is read and its gates assessed), one AI read proposes up
 * to ten clarification questions from what the app already knows is unclear. They wait on
 * The RFP › Q&A as suggestions: a person adds one (it becomes a draft to send, D-102), edits
 * it first, or drops it. A suggestion is never sent and never becomes a draft on its own.
 * The run is a `buyer_question.suggested` event; keeping and dropping are events too, so the
 * list is read from the record and needs no table of its own. D-397: the places a fast read found in
 * every file that is part of the RFP feed it too (`file-spots.ts`), so an addendum, a form or the
 * RFP's text outside the rows can raise a question; the event keeps them, so a second run reads
 * only new or changed files.
 */

export const SUGGEST_KIND = "buyer_suggestions";

export interface BuyerSuggestion {
  key: string;
  question: string;
  requirement_id: string | null;
  /** The requirement's label, or for a question about a place in a file, the file and page ("Addendum 2, page 3"). */
  label: string | null;
  why: string;
  /** D-397: the file a question about a place in it comes from. Absent on a question about a requirement or the whole RFP. */
  package_item_id?: string;
}

const MAX_REQUIREMENTS = 250;
const MAX_REQUIREMENT_CHARS = 700;

const deadlinePassed = (due: string | null, now = new Date()) => !!due && instantMs(due) < now.getTime();

export function lastSuggested(db: Db, rfp_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "buyer_question.suggested")))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

/** The suggestions from the latest run that nobody has added or dropped yet. */
export function openSuggestions(db: Db, rfp_id: string): BuyerSuggestion[] {
  const last = lastSuggested(db, rfp_id);
  const all = ((last?.metadata as { suggestions?: BuyerSuggestion[] } | undefined)?.suggestions ?? []) as BuyerSuggestion[];
  if (!all.length) return [];
  // A keep or a drop Undo this turn took back reads as never made, so the suggestion is open again (WO-ask, slice A).
  // The reverse of a keep removes the question, so its event is read too.
  const handled = db
    .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["buyer_question.drafted", "buyer_question.suggestion_dropped", "buyer_question.withdrawn"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const used = new Set(
    withoutReversed(handled)
      .map((e) => (e.metadata as { suggestion?: string } | null)?.suggestion)
      .filter((k): k is string => !!k),
  );
  return all.filter((s) => !used.has(s.key));
}

const latestJob = (db: Db, rfp_id: string) =>
  withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, SUGGEST_KIND))).orderBy(desc(jobs.created_at)).get());

export interface SuggestionsState {
  open: BuyerSuggestion[];
  running: boolean;
  last_at: string | null;
  failed: string | null;
  /** False once the questions deadline has passed: nothing more is suggested. */
  can_suggest: boolean;
}

export function suggestionsState(db: Db, rfp_id: string, now = new Date()): SuggestionsState {
  const rfp = db.select({ due: rfp_opportunities.questions_deadline }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const last = lastSuggested(db, rfp_id);
  const job = latestJob(db, rfp_id);
  const open = deadlinePassed(rfp?.due ?? null, now) ? [] : openSuggestions(db, rfp_id);
  return {
    open,
    running: isJobLive(job),
    last_at: last?.event_at ?? null,
    failed: job?.status === "failed" && (!last || job.created_at > last.event_at) ? (job.error ?? "The suggestions did not finish.") : null,
    can_suggest: !deadlinePassed(rfp?.due ?? null, now),
  };
}

/** One AI read of the RFP's unclear parts. Records the suggestions as one event. Throws what the gateway throws. */
export async function suggestBuyerQuestions(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, correlation_id: string): Promise<BuyerSuggestion[]> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const named = rowNamer(db, rfp_id);
  const reqs = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), notInArray(requirements.kind, ["lead_in", "boilerplate", "heading"])))
    .orderBy(asc(requirements.ordinal))
    .limit(MAX_REQUIREMENTS)
    .all()
    .map((r) => ({ ...r, label: named(r) }));
  const byId = new Map(reqs.map((r) => [r.requirement_id, r]));
  const open_fields = db
    .select()
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfp_id), inArray(extracted_fields.status, ["ambiguous", "conflicting"])))
    .all()
    .filter((f) => !f.human_value)
    .map((f) => ({ field: f.field_name, status: f.status, value: f.extracted_value, note: f.notes }));
  const open_gates = db
    .select()
    .from(requirement_gates)
    .where(and(eq(requirement_gates.rfp_id, rfp_id), eq(requirement_gates.final_disposition, "unresolved"), ne(requirement_gates.system_classification, "pass_candidate")))
    .all()
    .map((g) => ({ about: byId.get(g.requirement_id)?.label ?? "", category: g.gate_category, rationale: g.system_rationale }));
  const already_asked = db
    .select({ t: buyer_questions.question_text })
    .from(buyer_questions)
    .where(and(eq(buyer_questions.rfp_id, rfp_id), ne(buyer_questions.status, "withdrawn")))
    .all()
    .map((q) => q.t);
  const previous = ((lastSuggested(db, rfp_id)?.metadata as { files?: FileSpotsOfFile[] } | undefined)?.files ?? []) as FileSpotsOfFile[];
  // The rows this read gets are left out of the file read; a lead-in, boilerplate or a row past the cap is read there.
  const inRows = new Set(reqs.flatMap((r) => r.passage_ids));
  const read = await readFileSpots(db, gateway, rfp_id, correlation_id, inRows, previous);
  const { spots, dropped } = numberSpots(read.files);
  if (!reqs.length && !spots.length && !open_fields.length && !open_gates.length) {
    // Files were read and nothing is unclear: the reads are kept, so asking again does not pay for them twice.
    if (read.files.length) record(db, rfp_id, correlation_id, [], "Nothing to ask", null, read);
    return [];
  }

  const run = await gateway.generate(
    buyerQuestionProposerTask,
    {
      buyer: rfp.issuer_name,
      questions_deadline: rfp.questions_deadline,
      open_fields,
      open_gates,
      already_asked,
      requirements: reqs.map((r) => ({ source_object_type: "requirement", source_object_id: r.label, text: r.requirement_text.slice(0, MAX_REQUIREMENT_CHARS) })),
      file_spots: spotSegments(spots),
    },
    { rfp_id, correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) throw new Error(run.output.failure?.summary ?? "The suggestions could not be made safely.");
  const byLabel = new Map(reqs.map((r) => [r.label.toLowerCase(), r]));
  const bySpot = new Map(spots.map((s) => [s.id.toLowerCase(), s]));
  const own = new Map(reqs.filter((r) => !r.source_label).map((r) => [r.label as string, buyerRef(r, () => null)] as const));
  // Only the buyer's words: a gate's reason and an older question can hold the name Signet gave a row.
  const buyers = [...reqs.map((r) => r.requirement_text), ...open_fields.map((f) => f.value ?? ""), ...spots.flatMap((s) => [s.label, s.words])];
  const suggestions: BuyerSuggestion[] = run.output.result.suggestions.map((raw) => {
    const s = { ...raw, question: inBuyersWords(raw.question, own, buyers) };
    const about = s.about?.trim().toLowerCase() ?? "";
    // A requirement's label wins over a spot id: a row may be labeled "F1" by the buyer.
    const r = about ? byLabel.get(about) : undefined;
    const spot = !r && about ? bySpot.get(about) : undefined;
    // The file shows in the label and stays in the question too: the question goes to the buyer without the label.
    if (spot) return { key: randomUUID(), question: s.question.trim(), requirement_id: null, label: spot.label, why: s.why.trim(), package_item_id: spot.package_item_id };
    return { key: randomUUID(), question: r ? withoutLead(s.question) : s.question.trim(), requirement_id: r?.requirement_id ?? null, label: r?.label ?? null, why: s.why.trim() };
  });
  const fromFiles = suggestions.filter((s) => s.package_item_id).length;
  const said = suggestions.length ? `${count(suggestions.length, "question")} suggested${fromFiles ? `, ${fromFiles} from places in the files` : ""}` : "Nothing to ask";
  const extra = [dropped ? `${count(dropped, "place")} in the files not read, past the limit` : "", read.left_out.length ? `Too long to read whole: ${read.left_out.join(", ")}` : ""].filter(Boolean);
  record(db, rfp_id, correlation_id, suggestions, extra.length ? `${said}. ${extra.join(". ")}` : said, run.ai_run_id, read);
  return suggestions;
}

function record(db: Db, rfp_id: string, correlation_id: string, suggestions: BuyerSuggestion[], reason: string, ai_run_id: string | null, read: FileSpotsRead) {
  emit(db, {
    rfp_id,
    correlation_id,
    event_type: "buyer_question.suggested",
    actor_type: "system",
    actor_id: "system",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    reason,
    metadata: { suggestions, ai_run_id, files: read.files, file_ai_run_ids: read.ai_run_ids, left_out: read.left_out },
  });
}

/** The buyer's own "#2" follows one of these, or a possessive ("TSI's #1 site"); the name Signet gave a row does not. */
const BUYERS_NUMBER = /^(?:addend(?:um|a)|amendments?|modifications?|attachments?|append(?:ix|ices)|annex(?:es)?|exhibits?|schedules?|forms?|lots?|parts?|phases?|tasks?|orders?|years?|tables?|figures?|notes?|pages?|options?|sites?|bids?|rf[a-z]|contracts?|our|your|their|.*['’]s)$/i;

/**
 * D-660. The model knows a row with no number as "#14"; the buyer does not, so its words stand in ("requirement
 * “Describe your…”"). A "#2" of the buyer's stays: it follows a word above, or the RFP itself (`buyers`) has it after the same word.
 */
export function inBuyersWords(question: string, own: ReadonlyMap<string, string>, buyers: readonly string[]): string {
  const fold = (t: string) => t.toLowerCase().replace(/\s+/g, " ");
  const read = buyers.map(fold);
  return question.replace(/(?:([\p{L}\p{N}'’-]+)\s+([Nn]o\.\s*)?)?#\d+[a-z]?\b(?:(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or|to)\s+|\s*&\s*)#\d+[a-z]?\b)*/gu, (run, word: string | undefined, no = "") => {
    if (word && BUYERS_NUMBER.test(word)) return run;
    return run.replace(/#\d+[a-z]?\b/g, (name) => {
      const at = word ? fold(`${word} ${no}${name}`) : null;
      const theirs = at !== null && read.some((t) => t.split(at).slice(1).some((after) => !/^\w/.test(after)));
      return theirs ? name : (own.get(name) ?? name);
    });
  });
}

/** "Regarding requirement 1.03, could SGI…" → "Could SGI…": the label already leads the question (and the copied list). */
export function withoutLead(question: string): string {
  const q = question.trim().replace(/^(?:regarding|re:?|about|for|in|under)\s+(?:(?:(?:requirement|question|section|item)\s+)?“[^”]*”|(?:requirement|question|section|item)\s+[\w.-]+)\s*[,:]\s*/i, "");
  return q.charAt(0).toUpperCase() + q.slice(1);
}

type Result = { ok: true; message: string } | { ok: false; message: string };

/** A person adds a suggestion to the questions to send, with their own wording if they changed it. */
export function keepSuggestion(db: Db, input: { rfp_id: string; key: string; text?: string; actor_id: string }): Result {
  const s = openSuggestions(db, input.rfp_id).find((x) => x.key === input.key);
  if (!s) return { ok: false, message: "That suggestion was already added or dropped. Reload to see where it stands." };
  return askBuyer(db, { rfp_id: input.rfp_id, requirement_id: s.requirement_id, text: input.text?.trim() || s.question, actor_id: input.actor_id, suggestion: s.key });
}

/** A person drops a suggestion. It stays on the record. */
export function dropSuggestion(db: Db, input: { rfp_id: string; key: string; actor_id: string }): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "Dropping a suggestion needs a named person." };
  const s = openSuggestions(db, input.rfp_id).find((x) => x.key === input.key);
  if (!s) return { ok: false, message: "That suggestion was already added or dropped. Reload to see where it stands." };
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `buyer-suggest-drop-${s.key}`,
    event_type: "buyer_question.suggestion_dropped",
    actor_type: "user",
    actor_id,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { suggestion: s.key, question: s.question.slice(0, 280) },
  });
  return { ok: true, message: "Suggestion dropped." };
}

/**
 * Starts a suggestion run in the background: not twice at once, and not once the questions
 * deadline has passed. `onlyFirst` is for the chain: it runs only if nothing was ever suggested.
 */
export function startBuyerSuggestions(db: Db, gateway: AiGateway, rfp_id: string, opts: { onlyFirst?: boolean; actor_id?: string } = {}): { ok: boolean; message: string } {
  const rfp = db.select({ due: rfp_opportunities.questions_deadline }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { ok: false, message: "No such RFP." };
  if (deadlinePassed(rfp.due)) return { ok: false, message: "The questions deadline has passed." };
  if (isJobLive(latestJob(db, rfp_id))) return { ok: false, message: "Already suggesting questions." };
  if (opts.onlyFirst && lastSuggested(db, rfp_id)) return { ok: false, message: "Questions were already suggested." };
  // A person who starts it pays for it, from the page or from Ask (D-182); the run after extraction is the system's.
  const payload = opts.actor_id ? chargedToStarter(opts.actor_id) : {};
  enqueue(db, { kind: SUGGEST_KIND, rfp_id, correlation_id: `buyer-suggest-${rfp_id}-${Date.now()}`, progress_message: "Suggesting questions for the buyer", payload }, { gateway });
  return { ok: true, message: "Suggesting questions for the buyer." };
}

defineJobKind(SUGGEST_KIND, {
  run: async ({ db, gateway, job }) => {
    if (!job.rfp_id) throw new Error("No RFP.");
    const s = await suggestBuyerQuestions(db, gateway, job.rfp_id, job.correlation_id);
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: s.length ? `${count(s.length, "question")} suggested` : "Nothing to ask", finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // Only while nothing has been suggested since this run was queued.
  again: (db, job) => (job.rfp_id && !((lastSuggested(db, job.rfp_id)?.event_at ?? "") > job.created_at) ? job.payload : null),
});
