import ExcelJS from "exceljs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { matchSheet } from "./excel-match";

/**
 * A working copy comes back sorted, with answers typed in. Every question row must still find its own row,
 * including a question the buyer asks on several rows under one number, each row naming what goes in it.
 */

const HEADER = ["QUESTION NUMBER", "QUESTION TITLE", "RESPONSE OPTIONS", "RESPONSE TO QUESTION"];
const OPTIONS = ["Contact Person", "Position Title", "Phone Number", "Email Address", "Mailing Address", "Company Name", "Years in Business"];
const TOPICS = ["your approach to early-out accounts", "staffing for the program", "the reports you send each month", "how you handle a complaint", "your data security controls", "the lead contact for this work"];

const sheetOf = (rows: string[][]) => {
  const sheet = new ExcelJS.Workbook().addWorksheet("S");
  rows.forEach((r) => sheet.addRow(r));
  return sheet;
};

/** Questions, each on one row or on several rows that differ only by their response option. */
const questionnaire = fc
  .uniqueArray(fc.integer({ min: 0, max: TOPICS.length - 1 }), { minLength: 2, maxLength: TOPICS.length })
  .chain((topics) =>
    fc.tuple(
      fc.constant(topics),
      fc.tuple(...topics.map(() => fc.uniqueArray(fc.integer({ min: 0, max: OPTIONS.length - 1 }), { minLength: 1, maxLength: 3 }))),
    ),
  )
  .map(([topics, options]) => topics.flatMap((t, i) => options[i].map((o) => [String(i + 1), `Please describe ${TOPICS[t]}.`, OPTIONS[o], ""])));

describe("matchSheet", () => {
  it("finds each row of the copy in a sheet that came back sorted, with answers typed in", () => {
    fc.assert(
      fc.property(
        questionnaire.chain((rows) => fc.tuple(fc.constant(rows), fc.shuffledSubarray(rows.map((_, i) => i), { minLength: rows.length, maxLength: rows.length }), fc.array(fc.boolean(), { minLength: rows.length, maxLength: rows.length }))),
        ([rows, order, typed]) => {
          const ours = sheetOf([HEADER, ...rows]);
          const theirs = sheetOf([HEADER, ...order.map((i) => rows[i].map((c, col) => (col === 3 && typed[i] ? `Answer ${i}` : c)))]);
          const m = matchSheet(ours, theirs);
          expect(m).not.toBeNull();
          // Sheet rows are 1-based and row 1 is the header.
          for (let i = 0; i < rows.length; i++) expect(m!.row(i + 2), `row ${i + 2}`).toBe(order.indexOf(i) + 2);
        },
      ),
      { numRuns: 200 },
    );
  });
});
