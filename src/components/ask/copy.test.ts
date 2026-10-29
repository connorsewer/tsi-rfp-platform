import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TableBlock } from "@/lib/ask/block-shape";
import type { Source } from "@/lib/ask/sources";
import { answerText, tableTsv } from "./copy";
import type { Piece } from "./turn-view";

const sources: Record<string, Source> = {
  q1: { kind: "question", label: "Question 4.2", detail: "SGI RFP 26-26", href: "/rfps/r1/drafting?requirement=q1" },
  "/rfps/r1/plan": { kind: "page", label: "Plan & assign", href: "/rfps/r1/plan" },
  gone: { kind: "missing", label: "Not available to you" },
};

const view = readFileSync("src/components/ask/turn-view.tsx", "utf8");
const table = readFileSync("src/components/ask/blocks/table-block.tsx", "utf8");
const actions = readFileSync("src/components/ask/actions.tsx", "utf8");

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

  it("is reached only through a press, never on its own", () => {
    expect(table).toMatch(/<CopyAction label="Copy the table" icon=\{<Copy \/>\} text=\{\(\) => tableTsv\(block, zone\)\}/);
    expect(view).toMatch(/text=\{\(\) => answerText\(shown, sources\)\}/);
    expect(actions).toMatch(/const copy = async \(\) => \{\s*try \{\s*await navigator\.clipboard\.writeText\(text\(\)\);/);
    expect((view + table + actions).match(/navigator\.clipboard/g)).toHaveLength(1);
  });
});

describe("the actions row", () => {
  it("is one named group; Edit is the latest settled turn's while idle; Ask again only on a turn that changed nothing", () => {
    expect(view).toMatch(/<Actions\s+aria-label="This answer"/);
    expect(view).toMatch(/const edits = !readOnly && !failed && latest && idle;/);
    // A failed turn's edit is "Edit and retry" in its ending, beside Retry, while the person can act.
    expect(view).toMatch(/can && \(\s*<>[\s\S]*?Retry[\s\S]*?onClick=\{\(\) => actions\.edit\(turn\)\}>\s*<Pencil aria-hidden \/>\s*Edit and retry/);
    expect(view).toMatch(/const again = !readOnly && !failed && idle && !acted && \(turn\.status === "done" \|\| turn\.status === "stopped"\) && !shown\.some\(\(p\) => p\.kind === "card"\);/);
    expect(view).toMatch(/acted=\{!!undo \|\| !!changes\?\.length\}/);
  });

  it("shows on the latest turn; an earlier one's shows on hover, focus within, or a touch screen, and stays in the tab order", () => {
    expect(view).toMatch(/!latest && "opacity-0 [^"]*group-hover\/turn:opacity-100 group-focus-within\/turn:opacity-100 \[@media\(hover:none\)\]:opacity-100"/);
    expect(view).not.toMatch(/invisible|tabIndex=\{-1\}/);
  });

  it("says Copied. once while the check shows, through the panel's own region", () => {
    expect(actions).toMatch(/if \(!copied\) say\("Copied\."\);/);
    expect(actions).not.toMatch(/aria-live/);
  });
});
