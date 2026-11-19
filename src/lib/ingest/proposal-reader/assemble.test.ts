import { describe, expect, it } from "vitest";
import { assemblePieces, type BlockLabel, type Labelled } from "./assemble";
import type { ProposalBlock } from "./hold-back";

const b = (id: number, kind: ProposalBlock["kind"], text: string, extra: Partial<ProposalBlock> = {}): ProposalBlock => ({ id, kind, text, level: kind === "heading" || kind === "sheet" ? 1 : 99, ...extra });
const by = (labels: Record<number, [BlockLabel, string?]>) => (x: ProposalBlock): Labelled | undefined => {
  const l = labels[x.id];
  return l ? { label: l[0], run: l[1] ?? String(x.id) } : undefined;
};

describe("assemblePieces (D-552)", () => {
  it("opens a piece at each question and copies the file's words for its answer", () => {
    const blocks = [b(1, "heading", "SECTION 2"), b(2, "paragraph", "2.1 Describe your approach."), b(3, "paragraph", "TSI works each account."), b(4, "list_item", "Letters and calls."), b(5, "paragraph", "2.2 Describe reporting."), b(6, "paragraph", "TSI sends a monthly report.")];
    const pieces = assemblePieces(blocks, by({ 1: ["group_heading"], 2: ["question"], 3: ["answer"], 4: ["answer"], 5: ["question"], 6: ["answer"] }));
    expect(pieces).toEqual([
      { kind: "question", question: "2.1 Describe your approach.", section: "SECTION 2", answer: "TSI works each account.\nLetters and calls.", ordinal: 1 },
      { kind: "question", question: "2.2 Describe reporting.", section: "SECTION 2", answer: "TSI sends a monthly report.", ordinal: 2 },
    ]);
  });

  it("joins a question cut into two blocks of one run, and drops a question with no answer", () => {
    const blocks = [b(1, "paragraph", "3.1 Describe your"), b(2, "paragraph", "training plan."), b(3, "paragraph", "TSI trains agents."), b(4, "paragraph", "3.2 Unanswered?"), b(5, "paragraph", "Page 4")];
    const pieces = assemblePieces(blocks, by({ 1: ["question", "r1"], 2: ["question", "r1"], 3: ["answer"], 4: ["question"], 5: ["legend"] }));
    expect(pieces.map((p) => [p.question, p.answer])).toEqual([["3.1 Describe your\ntraining plan.", "TSI trains agents."]]);
  });

  it("makes each answer row of a table its own piece, named by its sheet", () => {
    const blocks = [b(1, "sheet", "Questionnaire"), b(2, "table_row", "1 | Overview? | TSI is…", { table: 1 }), b(3, "table_row", "2 | Fraud? | Yes, TSI screens…", { table: 1 })];
    const pieces = assemblePieces(blocks, by({ 1: ["group_heading"], 2: ["answer"], 3: ["answer"] }));
    expect(pieces.map((p) => [p.kind, p.question, p.answer])).toEqual([
      ["section", "Questionnaire", "1 | Overview? | TSI is…"],
      ["section", "Questionnaire", "2 | Fraud? | Yes, TSI screens…"],
    ]);
  });

  it("never puts a held block or an unlabelled block in a piece", () => {
    const blocks = [b(1, "paragraph", "Q?"), b(2, "paragraph", "Fee of 18%.", { held: "price figure" }), b(3, "paragraph", "Unread."), b(4, "paragraph", "TSI answer.")];
    const pieces = assemblePieces(blocks, by({ 1: ["question"], 2: ["answer"], 4: ["answer"] }));
    expect(pieces.map((p) => p.answer)).toEqual(["TSI answer."]);
  });
});
