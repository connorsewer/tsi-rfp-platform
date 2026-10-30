import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import { ANSWER_OUTCOME_MARK } from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { debriefs } from "@/lib/domain/schema";
import { latestOutcome } from "@/lib/export/submission";
import { label } from "@/lib/rfp/labels";
import { readLossOnRecord } from "./loss-judge";
import { hasAward, readOutcomeNotes, NOTES_MAX, NOTES_MIN } from "./notes-reader";
import { BIDDERS_MAX, currentMarks, debriefInputError, editDebrief, markAnswer, recordDebrief } from "./outcomes";

/**
 * The debrief, defined once. Its RFP is usually closed by the time anyone
 * writes it, and Undo this turn never reverses on a closed RFP, so every act here goes on a card
 * the person presses, and each carries `closedOk` (D-181: debrief and outcome work on a closed RFP).
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
const nope = (message: string) => refuse("invalid_input", message);
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;
const clean = (s: string | null | undefined) => s?.trim() || null;

const FIELDS = ["what_worked", "what_to_change", "awarded_to", "award_value", "award_price", "award_bidders"] as const;
const FIELD_NAME: Record<(typeof FIELDS)[number], string> = {
  what_worked: "What worked",
  what_to_change: "What to change",
  awarded_to: "Awarded to",
  award_value: "Award value",
  award_price: "Winning price or fee",
  award_bidders: "Bidders",
};
const words = {
  what_worked: z.string().describe("What worked, or an empty string."),
  what_to_change: z.string().describe("What to change next time, or an empty string."),
  awarded_to: z.string().describe("Who the buyer awarded it to, or an empty string."),
  // D-194 3c: the award as the notice or tabulation words it. Text with the unit in words, not numbers.
  award_value: z.string().nullish().describe("The award's total value as the notice words it (\"$1.2M over 3 years\"), or null when nobody said."),
  award_price: z.string().nullish().describe("The winning price or fee with its unit in words (\"18% contingency\", \"$4.10 per account\"), or null when nobody said."),
  award_bidders: z.number({ error: `Bidders is a whole number from 1 to ${BIDDERS_MAX}.` }).int({ error: `Bidders is a whole number from 1 to ${BIDDERS_MAX}.` }).min(1, { error: `Bidders is a whole number from 1 to ${BIDDERS_MAX}.` }).max(BIDDERS_MAX, { error: `Bidders is a whole number from 1 to ${BIDDERS_MAX}.` }).nullish().describe("How many firms bid, or null when the notice does not say."),
};
type Words = { what_worked: string; what_to_change: string; awarded_to: string; award_value?: string | null; award_price?: string | null; award_bidders?: number | null };
const awardOf = (i: Words) => ({ award_value: i.award_value, award_price: i.award_price, award_bidders: i.award_bidders });
const stored = (v: string | number | null | undefined) => (typeof v === "string" ? clean(v) : (v ?? null));

function recordPreview(db: Db, i: { rfp_id: string } & Words): ActionPreview | ActionRefusal {
  const outcome = latestOutcome(db, i.rfp_id);
  if (!outcome) return nope("Record the outcome first. The debrief is about that result.");
  const why = debriefInputError(i);
  if (why) return nope(why);
  return {
    says: `Record the debrief on the ${label(outcome.final_outcome ?? "unknown").toLowerCase()} outcome`,
    shows: Object.fromEntries(FIELDS.map((k) => [k, stored(i[k])]).filter(([, v]) => v !== null)),
    versions: { [`outcome:${i.rfp_id}`]: digest(outcome.outcome_record_id) },
  };
}

function editPreview(db: Db, i: { rfp_id: string; debrief_id: string } & Words): ActionPreview | ActionRefusal {
  const row = db.select().from(debriefs).where(eq(debriefs.debrief_id, i.debrief_id)).get();
  if (!row || row.rfp_id !== i.rfp_id) return nope("No such debrief on this RFP.");
  const why = debriefInputError(i);
  if (why) return nope(why);
  const changed = FIELDS.filter((k) => (row[k] ?? null) !== stored(i[k]));
  if (!changed.length) return refusal("act_no_change", { what: "The debrief" });
  return {
    says: `Correct the debrief: ${changed.map((k) => FIELD_NAME[k]).join(", ")}`,
    shows: { before: Object.fromEntries(changed.map((k) => [k, row[k] ?? null])), after: Object.fromEntries(changed.map((k) => [k, stored(i[k])])) },
    versions: { [`debriefs:${row.debrief_id}`]: digest(row.what_worked, row.what_to_change, row.awarded_to, row.award_value, row.award_price, row.award_bidders) },
  };
}

function markPreview(db: Db, i: { rfp_id: string; requirement_id: string; mark: (typeof ANSWER_OUTCOME_MARK)[number]; note: string }): ActionPreview | ActionRefusal {
  const answer = latestResponses(db, i.rfp_id, { approvedOnly: true }).get(i.requirement_id);
  if (!answer) return nope("Only an approved answer can be marked.");
  if (i.mark === "rework" && !clean(i.note)) return nope("Say what to rework, so the next writer knows.");
  const now = currentMarks(db, i.rfp_id).get(i.requirement_id);
  if (now && now.mark === i.mark && (now.note ?? null) === clean(i.note)) return refusal("act_no_change", { what: "The answer's mark" });
  return {
    says: `Mark the answer ${i.mark === "reuse" ? "to reuse" : "to rework"}`,
    shows: { requirement_id: i.requirement_id, mark: { before: now?.mark ?? null, after: i.mark }, note: clean(i.note) },
    versions: { [`mark:${i.requirement_id}`]: digest(now?.mark_id ?? null) },
  };
}

export const DEBRIEF_ACTIONS = {
  /** Post-mortem notes on the latest outcome. The next decision package for this issuer reads them. */
  debrief_record: defineAction({
    name: "debrief_record",
    title: "Record the debrief",
    describe: "Records what worked, what to change, who won and the award (its value, the winning price or fee, the bidders), on the RFP's latest outcome.",
    class: "do",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, ...words }),
    preview: (i, { db }) => recordPreview(db, i),
    lasting: "The debrief stays on the record, and the next decision package for this buyer and line of business reads it.",
    rfp: onRfp,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = recordDebrief(db, { rfp_id: i.rfp_id, what_worked: i.what_worked, what_to_change: i.what_to_change, awarded_to: i.awarded_to, ...awardOf(i), recorded_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      void readLossOnRecord(db, await gatewayOf(gateway), i.rfp_id);
      return { ok: true, message: "Debrief recorded. The next decision package for this issuer or line of business will show it." };
    },
  }),

  /** An earlier debrief's words corrected in place. Who recorded it stays on it. */
  debrief_edit: defineAction({
    name: "debrief_edit",
    title: "Correct a debrief",
    describe: "Corrects an earlier debrief's words in place, keeping who first recorded it.",
    class: "do",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, debrief_id: z.string().min(1).describe("The debrief's id."), ...words }),
    preview: (i, { db }) => editPreview(db, i),
    lasting: "The debrief's words change in place under your name, and who first recorded it stays on it.",
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const r = editDebrief(db, { rfp_id: i.rfp_id, debrief_id: i.debrief_id, what_worked: i.what_worked, what_to_change: i.what_to_change, awarded_to: i.awarded_to, ...awardOf(i), actor_id: principal.actor_id });
      return r.ok ? { ok: true, message: "Debrief saved under your name. It keeps its original recorder." } : { ok: false, message: r.error };
    },
  }),

  /** Reuse or rework, per approved answer. Library ranking reads it. */
  debrief_mark_answer: defineAction({
    name: "debrief_mark_answer",
    title: "Mark an answer to reuse or rework",
    describe: "Marks an approved answer to reuse or rework after the outcome; rework needs a note on what to change.",
    class: "do",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's requirement id."),
      mark: z.enum(ANSWER_OUTCOME_MARK, { error: "Choose reuse or rework." }),
      note: z.string().describe("What to rework, or an empty string for reuse."),
    }),
    preview: (i, { db }) => markPreview(db, i),
    lasting: "Library ranking reads the mark: the answer's sources rank a little higher for reuse and a little lower for rework.",
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const r = markAnswer(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, mark: i.mark, note: i.note, marked_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return { ok: true, message: i.mark === "reuse" ? "Marked to reuse. Its library sources rank a little higher." : "Marked to rework. Its library sources rank a little lower." };
    },
  }),

  /** D-118. Reads a pasted award or regret notice, or the debrief notes, into the forms. Records nothing else. */
  debrief_read_notes: defineAction({
    name: "debrief_read_notes",
    title: "Read the outcome notes",
    describe: "Reads a pasted award or regret notice, or the debrief notes, and fills in the outcome and debrief forms for a person to record.",
    class: "do",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, notes: z.string().describe("The notice or notes, as pasted.") }),
    preview: (i): ActionPreview | ActionRefusal => {
      const n = i.notes.trim().length;
      if (n < NOTES_MIN) return nope("Paste the notice or the notes first.");
      if (n > NOTES_MAX) return nope(`That is more than ${NOTES_MAX.toLocaleString("en-US")} characters. Paste the notice or the part of the notes about the result.`);
      return { says: "Read the pasted notes and fill in the outcome and debrief forms", shows: { characters: n }, versions: {} };
    },
    lasting: "The read runs a model, charged to you, and fills in the forms on Debrief; nothing is recorded until a person records it.",
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/submission/debrief`],
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      try {
        const r = await readOutcomeNotes(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, text: i.notes, actor_id: principal.actor_id, correlation_id: `outcome-notes-${i.rfp_id}-${Date.now()}` });
        if (!r.ok) return { ok: false, message: r.error };
        const p = r.proposal;
        const filled = [p.final_outcome && "the outcome", (p.what_worked || p.what_to_change) && "the debrief", hasAward(p) && "the award details", p.marks.length && `${p.marks.length} ${p.marks.length === 1 ? "mark" : "marks"}`].filter(Boolean) as string[];
        return {
          ok: true,
          message: filled.length ? `Filled in ${filled.length > 1 ? `${filled.slice(0, -1).join(", ")} and ${filled.at(-1)}` : filled[0]}. Check them, then record.` : "Read it, but it does not say the outcome or give debrief points.",
        };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),
};
