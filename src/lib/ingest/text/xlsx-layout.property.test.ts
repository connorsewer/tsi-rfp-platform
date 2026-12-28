import ExcelJS from "exceljs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sheetLayout } from "./xlsx";

/**
 * A buyer's questionnaire names its columns in its own words. Whatever words and extras it uses, the reader
 * must find the number, the question and the answer, and never put the answer in a column that asks for a mark or names the kind of answer.
 */

const ID_HEADERS = ["ID", "#", "No.", "Item No.", "Item #", "Ref"];
const QUESTION_HEADERS = ["Question", "Requirement", "Business Criteria and Other Information Requested", "Description of Requirement"];
const ANSWER_HEADERS = ["Response", "Answer", "Comment", "Comments", "Vendor Comment", "Proponent Response"];
/** A column that says what kind of answer the buyer wants, filled by the buyer or left empty. */
const KIND_HEADERS = ["Response Type", "Answer Type", "Response Format", "Answer Format"];
const QUESTIONS = [
  "Provide a brief overview of your organization, including ownership over the last five years.",
  "Please explain the general qualifications of the staff assigned to this account.",
  "Describe how you report recoveries to the client each month.",
  "Describe your process for handling a consumer complaint from start to finish.",
  "Explain how you protect consumer data at rest and in transit.",
];

const sheetShape = fc.record({
  id: fc.option(fc.constantFrom(...ID_HEADERS), { nil: null }),
  question: fc.constantFrom(...QUESTION_HEADERS),
  answer: fc.constantFrom(...ANSWER_HEADERS),
  kind: fc.option(fc.constantFrom(...KIND_HEADERS), { nil: null }),
  kindFilled: fc.boolean(),
  marks: fc.boolean(),
  title: fc.boolean(),
  rows: fc.uniqueArray(fc.integer({ min: 0, max: QUESTIONS.length - 1 }), { minLength: 2, maxLength: QUESTIONS.length }),
  answered: fc.array(fc.boolean(), { minLength: QUESTIONS.length, maxLength: QUESTIONS.length }),
})
  // A header is three columns or more: a two-column sheet has no header to read.
  .map((s) => (s.id || s.marks || s.kind ? s : { ...s, id: "ID" }));

describe("sheetLayout", () => {
  it("finds the number, question and answer columns whatever the buyer calls them, never a mark or kind-of-answer column for the answer", () => {
    fc.assert(
      fc.property(sheetShape, (s) => {
        const header = [...(s.id ? [s.id] : []), s.question, ...(s.kind ? [s.kind] : []), ...(s.marks ? ["Does Not Meet Qualification", "Meets Qualification"] : []), s.answer];
        const col = (name: string) => header.indexOf(name) + 1;
        const sheet = new ExcelJS.Workbook().addWorksheet("Questions");
        if (s.title) {
          sheet.addRow(["TAB 2 - QUESTIONS"]);
          sheet.addRow(["Instructions: Please respond to each item. Lack of comments may render the proposal non-responsive."]);
        }
        const headerRow = sheet.addRow(header).number;
        s.rows.forEach((q, i) => {
          const cells: string[] = header.map(() => "");
          if (s.id) cells[0] = `${i + 1}.0`;
          cells[col(s.question) - 1] = QUESTIONS[q];
          if (s.kind && s.kindFilled) cells[col(s.kind) - 1] = "Narrative";
          if (s.answered[i]) cells[col(s.answer) - 1] = `Our answer ${i}.`;
          sheet.addRow(cells);
        });
        const l = sheetLayout(sheet);
        expect(l).not.toBeNull();
        expect(l!.question_column).toBe(col(s.question));
        expect(l!.answer_column).toBe(col(s.answer));
        if (s.id) expect(l!.id_column).toBe(1);
        expect(l!.question_rows).toEqual(s.rows.map((_, i) => headerRow + 1 + i));
      }),
      { numRuns: 300 },
    );
  });

  it("reads \"Question #\" as the number and a bare \"Question\" as the words, in any column order", () => {
    fc.assert(
      fc.property(
        fc.option(fc.constantFrom("Question #", "Question No.", "Question Number"), { nil: null }),
        fc.shuffledSubarray(["Question", "Response", "Notes"], { minLength: 3, maxLength: 3 }),
        (number, rest) => {
          const header = [...(number ? [number] : []), ...rest];
          const col = (name: string) => header.indexOf(name) + 1;
          const sheet = new ExcelJS.Workbook().addWorksheet("Questions");
          sheet.addRow(header);
          QUESTIONS.slice(0, 3).forEach((q, i) => sheet.addRow(header.map((h) => (h === "Question" ? q : h === number ? String(i + 1) : ""))));
          const l = sheetLayout(sheet)!;
          expect(l.question_column).toBe(col("Question"));
          expect(l.id_column).toBe(number ? col(number) : null);
          expect(l.question_rows).toEqual([2, 3, 4]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
