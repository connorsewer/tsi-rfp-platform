import { describe, expect, it } from "vitest";
import type { TableBlock } from "@/lib/ask/block-shape";
import type { Source } from "@/lib/ask/sources";
import { answerText, tableTsv } from "./copy";
import { turnOffers } from "./turn-offers";
import type { Piece } from "./turn-view";

const sources: Record<string, Source> = {
  q1: { kind: "question", label: "Question 4.2", detail: "SGI RFP 26-26", href: "/rfps/r1/drafting?requirement=q1" },
  "/rfps/r1/plan": { kind: "page", label: "Plan & assign", href: "/rfps/r1/plan" },
  gone: { kind: "missing", label: "Not available to you" },
};


describe("Copy the answer", () => {
  it("turns each kept citation into its source's label, and drops one the check didn't keep", () => {
    const shown: Piece[] = [{ kind: "text", text: "Due by 30 June [[q1]]. Owners are on the plan [[/rfps/r1/plan]][[q9]].", cited: new Set(["q1", "/rfps/r1/plan"]) }];
    expect(answerText(shown, sources)).toBe("Due by 30 June (Source: Question 4.2). Owners are on the plan (Source: Plan & assign).");
  });

  it("copies nothing for a source the person can't see", () => {
    const shown: Piece[] = [{ kind: "text", text: "Hidden [[gone]] here.", cited: new Set(["gone"]) }];
    expect(answerText(shown, sources)).toBe("Hidden here.");
  });

  it("keeps lists, headings and code as plain lines, with markdown and links as their words", () => {
    const shown: Piece[] = [{ kind: "text", text: "## Next\n\n- **Assign** owners\n- Read [the plan](/rfps/r1/plan)\n\n1. one\n2. two\n\n```\na\tb\n```", cited: new Set() }];
    expect(answerText(shown, sources)).toBe("Next\n\n- Assign owners\n- Read the plan\n\n1. one\n2. two\n\na\tb");
  });

  it("carries a card's sentence, a table's one line and a question as asked, in order", () => {
    const block = { says: "Open checks: all 3 checks on Plan & assign." } as TableBlock;
    const shown: Piece[] = [
      { kind: "text", text: "Here they are.", cited: new Set() },
      { kind: "block", block },
      { kind: "card", id: "c1", says: "Assign Neil to Section 3.", read: [] },
      { kind: "block-says", says: "A list this build can't draw." },
      { kind: "clarify", q: { asked: "Which section?", choices: ["3", "4"], skip: "any" } },
    ];
    expect(answerText(shown, sources)).toBe("Here they are.\n\nOpen checks: all 3 checks on Plan & assign.\n\nAssign Neil to Section 3.\n\nA list this build can't draw.\n\nWhich section?");
  });

  it("never copies the app's refusal, an Open press, a download or a waiting table", () => {
    const shown: Piece[] = [
      { kind: "text", text: "Done.", cited: new Set() },
      { kind: "refused", says: "Only the RFP owner can assign tiers." },
      { kind: "open", href: "/rfps/r1/plan", page: "Plan & assign", row: null, card: null, rfp: null },
      { kind: "download", href: "/api/x", label: "Word copy", holds: "3 sections" } as Piece,
      { kind: "block-waiting" },
    ];
    expect(answerText(shown, sources)).toBe("Done.");
  });
});

describe("Copy on a table block", () => {
  const block: TableBlock = {
    kind: "table",
    title: "Open questions",
    page: "Drafting",
    opens: "/rfps/r1/drafting",
    columns: [
      { key: "id", label: "Question", type: "id" },
      { key: "text", label: "Asks, buyer's words", type: "outside" },
      { key: "state", label: "State", type: "state" },
      { key: "due", label: "Due", type: "date" },
      { key: "n", label: "Words", type: "number" },
    ],
    rows: [
      { href: "/rfps/r1/drafting?requirement=a", cells: { id: "4.2", text: { untrusted: true, source: "buyer_file", text: "Describe\tyour\nteam" }, state: "drafting", due: "2026-10-12", n: 1200 } },
      { href: null, cells: { id: "4.3", text: null, state: null, due: null, n: null } },
    ],
    total: 40,
    quoted: "Quoted from an RFP's own files.",
    says: "Open questions: 2 of 40 questions on Drafting.",
  };

  it("copies the headers as drawn, the buyer's-words suffix included, and the rows drawn, tab-separated", () => {
    const lines = tableTsv(block, "America/Chicago").split("\n");
    expect(lines[0]).toBe("Question\tAsks, buyer's words\tState\tDue\tWords");
    expect(lines[1].split("\t")).toEqual(["4.2", "Describe your team", "Drafting", expect.any(String), "1,200"]);
    expect(lines[1].split("\t")[3]).not.toBe("2026-10-12");
    expect(lines[2]).toBe("4.3\t\t\t\t");
  });

  it("puts the footer's quoted line last, and never more rows than drawn or the total", () => {
    const lines = tableTsv(block, "America/Chicago").split("\n");
    expect(lines).toHaveLength(1 + block.rows.length + 1);
    expect(lines.at(-1)).toBe("Quoted from an RFP's own files.");
    expect(lines.join("\n")).not.toMatch(/\b40\b/);
    expect(tableTsv({ ...block, quoted: null }, "America/Chicago").split("\n")).toHaveLength(3);
  });

});

describe("the actions row", () => {
  const turn = { status: "done", readOnly: false, latest: true, idle: true, acted: false, card: false } as const;

  it("offers Ask again only on a settled turn that changed nothing and left no card", () => {
    expect(turnOffers(turn).again).toBe(true);
    expect(turnOffers({ ...turn, status: "stopped" }).again).toBe(true);
    expect(turnOffers({ ...turn, acted: true }).again).toBe(false);
    expect(turnOffers({ ...turn, card: true }).again).toBe(false);
    expect(turnOffers({ ...turn, idle: false }).again).toBe(false);
    expect(turnOffers({ ...turn, status: "failed" }).again).toBe(false);
    expect(turnOffers({ ...turn, status: "running" }).again).toBe(false);
  });

  it("offers Edit only on the latest settled turn while idle; a failed turn's edit lives in its ending", () => {
    expect(turnOffers(turn).edits).toBe(true);
    expect(turnOffers({ ...turn, acted: true }).edits).toBe(true);
    expect(turnOffers({ ...turn, latest: false }).edits).toBe(false);
    expect(turnOffers({ ...turn, idle: false }).edits).toBe(false);
    expect(turnOffers({ ...turn, status: "failed" }).edits).toBe(false);
  });

  it("offers neither in a teammate's shared conversation", () => {
    expect(turnOffers({ ...turn, readOnly: true })).toEqual({ edits: false, again: false });
  });
});
