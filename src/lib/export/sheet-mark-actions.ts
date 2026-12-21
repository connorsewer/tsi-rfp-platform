import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { SHEET_MARK } from "@/lib/domain/enums";
import { rowNamer } from "@/lib/extract/row-name";
import { markInFile, markRow, marksOf, markWord, missingMark, setSheetCost, setSheetMark, type SheetMark } from "./sheet-marks";
import { rowsToSuggest, suggestMark, takeSuggestedMark } from "@/lib/write/suggested-mark";
import { count } from "@/lib/format/count";
import { startMarkSuggestions } from "@/lib/write/suggested-mark-run";

/**
 * D-451. The X marks in the buyer's spreadsheet. Choosing a mark is a person's word on what the buyer
 * reads, so Ask offers it on an always-human card with no mark chosen for the person. Taking a mark off
 * and answering Additional cost are line acts: no Ask way and no agent key, by design, because Ask never
 * clears a mark and never answers cost.
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The question's id, from the RFP's Answers page (get_answer shows its spreadsheet mark).");
const refresh = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/review/approve`];


function markPreview(db: Db, i: { rfp_id: string; requirement_id: string; mark: SheetMark }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const r = markRow(db, i.rfp_id, i.requirement_id);
  if ("refusal" in r) return refuse("invalid_input", r.refusal);
  const m = marksOf(r)!;
  const gone = missingMark(named(r), m, i.mark);
  if (gone) return refuse("invalid_input", gone);
  if (r.sheet_mark === i.mark) return refuse("invalid_input", `${named(r)} is already marked ${markWord(m, i.mark)}.`);
  return {
    says: `Mark ${named(r)} ${markWord(m, i.mark)} in the buyer's spreadsheet; the file the buyer receives ${markInFile(m, i.mark)}`,
    shows: { requirement: named(r), before: r.sheet_mark ? markWord(m, r.sheet_mark) : null, after: markWord(m, i.mark) },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.sheet_mark, r.answer_slot) },
  };
}

function suggestPreview(db: Db, i: { rfp_id: string; requirement_id: string }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const r = markRow(db, i.rfp_id, i.requirement_id);
  if ("refusal" in r) return refuse("invalid_input", r.refusal);
  if (r.sheet_mark) return refuse("invalid_input", `${named(r)} is already marked ${markWord(marksOf(r), r.sheet_mark)}.`);
  return { says: `Suggest a mark for ${named(r)} from its answer; nothing is marked until a person presses Use this mark`, versions: { [`requirements:${r.requirement_id}`]: digest(r.sheet_mark, r.sheet_mark_suggested) } };
}

function suggestAllPreview(db: Db, i: { rfp_id: string }): ActionPreview | ActionRefusal {
  const n = rowsToSuggest(db, i.rfp_id).length;
  if (!n) return refuse("invalid_input", "Every row with mark cells is marked or has a suggestion.");
  return { says: `Suggest marks for ${count(n, "row")} in the background; nothing is marked until a person presses Use this mark`, versions: { [`rfp_opportunities:${i.rfp_id}`]: digest(n) } };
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
    // No Undo takes a mark back, but the person can change it on the row; the card says so, not "Cannot be undone".
    changeable: "You can change this mark on the row.",
    // D-488: choosing again replaces the mark (taking it off is a line act on the row, with no Ask way).
    back: { act: "sheet_mark" },
    // The press alone is the person's word on what the buyer reads.
    person: [],
    preview: (i, { db }) => markPreview(db, i),
    refresh,
    run: (i, { db, principal }): Said => setSheetMark(db, principal, i),
  }),

  /**
   * D-593 PR C. Use this on Signet's suggested mark: the person's press, the same as pressing the mark, refused when the answer
   * changed since the suggestion they saw. A line act: Ask offers the always-human sheet_mark card instead.
   */
  sheet_mark_use_suggested: defineAction({
    name: "sheet_mark_use_suggested",
    title: "Use Signet's suggested mark",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, hash: z.string().min(1) }),
    refresh,
    run: (i, { db, principal }): Said => takeSuggestedMark(db, principal, i),
  }),

  /** D-593 PR C. Suggest again: Signet reads one row's answer for its mark now. It suggests only; nothing is marked. */
  sheet_mark_suggest: defineAction({
    name: "sheet_mark_suggest",
    title: "Suggest a mark for a row",
    describe: "Suggests, from one answer, the mark the buyer's spreadsheet asks for beside it, without marking the row.",
    preview: (i, { db }) => suggestPreview(db, i),
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id }),
    refresh,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return suggestMark(db, g, { ...i, correlation_id: principal.correlation_id });
    },
  }),

  /** D-593 PR C. "Suggest marks for N rows": one background run over every row that wants a suggestion, charged to the person. */
  sheet_marks_suggest: defineAction({
    name: "sheet_marks_suggest",
    title: "Suggest marks for the rows with none",
    describe: "Starts a background run that suggests a mark for each spreadsheet row with an answer and no mark, without marking any row.",
    preview: (i, { db }) => suggestAllPreview(db, i),
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/export`],
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return startMarkSuggestions(db, g, { rfp_id: i.rfp_id, actor_id: principal.actor_id });
    },
  }),

  /** No Ask way by design: Ask never takes a mark off. */
  sheet_mark_clear: defineAction({
    name: "sheet_mark_clear",
    title: "Take a row's mark off",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id }),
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
    refresh,
    run: (i, { db, principal }): Said => setSheetCost(db, principal, i),
  }),
};

