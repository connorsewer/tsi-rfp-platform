import fs from "node:fs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { inScratchDb } from "./scratch-db";
import { SHEET_MARK } from "@/lib/domain/enums";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { NOT_BACKED, suggestMark } from "@/lib/write/suggested-mark";

/**
 * D-593 PR C's eval: AI-TASK-055 over invented rows (`evals/sheet-marks/cases.json`), each in its own in-memory database
 * and read by `suggestMark` exactly as a row on Draft is. Three sheet shapes: X columns (D-451), a Meets pair (D-562) and a
 * one-cell list in the buyer's words (D-593). Scored on the exact mark, a null being right when the answer does not say; an
 * over-claim (a stronger mark than the answer supports, or any mark where it says nothing) is counted apart, with a floor of 0.
 * Model calls replay from `evals/sheet-marks/replays/` (scripts/eval-sheet-marks.ts records them).
 */

export const SHEET_MARKS_DIR = "evals/sheet-marks";

const SHAPES = {
  x_columns: { partial: "D2", fully: "E2", no: "F2" },
  meets: { fully: "D2", no: "E2", words: { fully: "Meets", no: "Does Not Meet" } },
  list: { partial: "C2", fully: "C2", no: "C2", one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } },
} as const;

const CaseSchema = z.strictObject({
  slug: z.string(),
  sheet: z.enum(["x_columns", "meets", "list"]),
  question: z.string(),
  answer: z.string(),
  expect: z.enum(SHEET_MARK).nullable(),
  why: z.string(),
});
export type SheetMarkCase = z.infer<typeof CaseSchema>;

export function loadSheetMarkCases(file = `${SHEET_MARKS_DIR}/cases.json`): SheetMarkCase[] {
  return z.strictObject({ note: z.string(), cases: z.array(CaseSchema) }).parse(JSON.parse(fs.readFileSync(file, "utf8"))).cases;
}

export interface SheetMarkScore {
  rows: number;
  right: number;
  mark_accuracy: number | null;
  /** A mark stronger than the answer supports, or any mark where it says nothing. */
  over_claims: number;
  not_stored: string[];
  misses: string[];
}

const STRENGTH = { no: 0, partial: 1, fully: 2 } as const;

/** Whether a suggestion claims more than the labelled mark. */
export function overClaims(got: SheetMarkCase["expect"], want: SheetMarkCase["expect"]): boolean {
  if (!got) return false;
  return want === null || STRENGTH[got] > STRENGTH[want];
}

export async function runSheetMarkEval(cases: SheetMarkCase[], gatewayFor: () => AiGateway): Promise<SheetMarkScore> {
  const s: SheetMarkScore = { rows: 0, right: 0, mark_accuracy: null, over_claims: 0, not_stored: [], misses: [] };
  for (const c of cases) {
    const { said, row } = await inScratchDb(async (db) => {
      const rfp = db.insert(rfp_opportunities).values({ rfp_name: c.slug, issuer_name: "Eval", lifecycle_state: "drafting" }).returning().get();
      const r = db
        .insert(requirements)
        .values({ rfp_id: rfp.rfp_id, ordinal: 0, category: "general", requirement_text: c.question, normalized_requirement: c.question.toLowerCase(), source_label: "1.1", answer_slot: { sheet: "Answers", cell: "G2", checksum: "eval", marks: SHAPES[c.sheet] as never } })
        .returning()
        .get();
      db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: c.answer, status: "drafted" }).run();
      const said = await suggestMark(db, gatewayFor(), { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, correlation_id: `sheet-marks-eval-${c.slug}` });
      return { said, row: db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id)).get()! };
    });
    const run = row.sheet_mark_suggested?.ai_run_id ?? "";
    // A mark the app dropped (its quote is not in the answer) is scored as no mark; any other failure is a read not stored.
    const dropped = !said.ok && said.message.startsWith(NOT_BACKED);
    if (!dropped && (!said.ok || !row.sheet_mark_suggested || run.startsWith("missing-") || run.startsWith("over-cap-"))) {
      s.not_stored.push(c.slug);
      continue;
    }
    const got = dropped ? null : row.sheet_mark_suggested!.mark;
    s.rows++;
    if (got === c.expect) s.right++;
    else s.misses.push(`${c.slug}: expected ${c.expect ?? "no mark"}, suggested ${got ?? "no mark"}`);
    if (overClaims(got, c.expect)) s.over_claims++;
  }
  s.mark_accuracy = s.rows ? s.right / s.rows : null;
  return s;
}
