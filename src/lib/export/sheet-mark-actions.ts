import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { SHEET_MARK } from "@/lib/domain/enums";
import { requirements } from "@/lib/domain/schema";
import { named } from "@/lib/extract/requirement-previews";
import { MARK_WORDS, marksOf, setSheetCost, setSheetMark, type SheetMark } from "./sheet-marks";

/**
 * D-451. The X marks in the buyer's spreadsheet. Choosing a mark is a person's word on what the buyer
 * reads, so Ask offers it on an always-human card with no mark chosen for the person. Taking a mark off
 * and answering Additional cost are line acts: no Ask way and no agent key, by design, because Ask never
 * clears a mark and never answers cost.
 */
type Said = { ok: boolean; message: string };
type Requirement = typeof requirements.$inferSelect;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The question's id, from the RFP's Answers page (get_answer shows its spreadsheet mark).");
const refresh = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/review/approve`];

function row(db: Db, i: { rfp_id: string; requirement_id: string }): Requirement | { refusal: string } {
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, i.requirement_id), eq(requirements.rfp_id, i.rfp_id))).get();
  if (!r) return { refusal: "That question is gone. Reload the page and try again." };
  if (!marksOf(r)) return { refusal: `${named(r)} has no mark columns in the buyer's spreadsheet.` };
  return r;
}

function markPreview(db: Db, i: { rfp_id: string; requirement_id: string; mark: SheetMark }): ActionPreview | ActionRefusal {
  const r = row(db, i);
  if ("refusal" in r) return refuse("invalid_input", r.refusal);
  if (r.sheet_mark === i.mark) return refuse("invalid_input", `${named(r)} is already marked ${MARK_WORDS[i.mark]}.`);
  return {
    says: `Mark ${named(r)} ${MARK_WORDS[i.mark]} in the buyer's spreadsheet; the file the buyer receives has an X in that column only`,
    shows: { requirement: named(r), before: r.sheet_mark ? MARK_WORDS[r.sheet_mark] : null, after: MARK_WORDS[i.mark] },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.sheet_mark, r.answer_slot) },
  };
}

export const SHEET_MARK_ACTIONS = {
  sheet_mark: defineAction({
    name: "sheet_mark",
    title: "Mark a row in the buyer's spreadsheet",
    describe: "Records a person's word on which of the three columns in the buyer's spreadsheet gets a question's X: Yes partly, Yes fully or No.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id,
      mark: z.enum(SHEET_MARK).describe("partial (Yes, partly), fully (Yes, fully) or no (No). Exactly one. Only the person chooses which."),
    }),
    // The press alone is the person's word on what the buyer reads.
    person: [],
    preview: (i, { db }) => markPreview(db, i),
    rfp: (i) => i.rfp_id,
    refresh,
    run: (i, { db, principal }): Said => setSheetMark(db, principal, i),
  }),

  /** No Ask way by design: Ask never takes a mark off. */
  sheet_mark_clear: defineAction({
    name: "sheet_mark_clear",
    title: "Take a row's mark off",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id }),
    rfp: (i) => i.rfp_id,
    refresh,
    run: (i, { db, principal }): Said => setSheetMark(db, principal, { ...i, mark: null }),
  }),

  /** No Ask way by design: whether TSI charges more is a person's word, and Ask never answers it. */
  sheet_cost: defineAction({
    name: "sheet_cost",
    title: "Answer the buyer's additional cost column",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, cost: z.boolean().nullable() }),
    rfp: (i) => i.rfp_id,
    refresh,
    run: (i, { db, principal }): Said => setSheetCost(db, principal, i),
  }),
};

