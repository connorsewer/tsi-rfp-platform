import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { documentOf } from "./document";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { proposalBody } from "@/lib/export/proposal/build";
import { leadInOf, leadIns, leadInToWrite } from "./lead-in";

const row = (id: string, kind: string, text = id, source_label: string | null = null) => ({ requirement_id: id, kind, requirement_text: text, source_label });

describe("leadIns", () => {
  it("gives the first question under a heading the boilerplate and instructions between them, and the second question none", () => {
    const m = leadIns([row("h", "heading"), row("p", "boilerplate", "I have read the terms and:"), row("c1", "instruction", "1. agree"), row("c2", "instruction", "2. attach"), row("q1", "question"), row("q2", "question")]);
    expect(m.get("q1")?.map((l) => l.text)).toEqual(["I have read the terms and:", "1. agree", "2. attach"]);
    expect(m.has("q2")).toBe(false);
  });

  it("leaves out words with no heading before them, words after a question, and a heading with nothing under it", () => {
    const m = leadIns([row("b0", "boilerplate"), row("q0", "question"), row("h1", "heading"), row("q1", "question"), row("tail", "instruction"), row("h2", "heading"), row("q2", "question")]);
    expect([...m.keys()]).toEqual([]);
  });

  it("keeps the rows nearest the question within six rows and the character cap, and cuts one long row short", () => {
    const many = leadIns([row("h", "heading"), ...Array.from({ length: 8 }, (_, i) => row(`b${i}`, "boilerplate", `line ${i}`)), row("q", "question")]);
    expect(many.get("q")?.map((l) => l.requirement_id)).toEqual(["b2", "b3", "b4", "b5", "b6", "b7"]);
    const long = leadIns([row("h", "heading"), row("b", "boilerplate", "x".repeat(3000)), row("q", "question")]).get("q")!;
    expect(long).toHaveLength(1);
    expect(long[0].text.length).toBe(1501);
    const heavy = leadIns([row("h", "heading"), row("a", "boilerplate", "a".repeat(1000)), row("b", "boilerplate", "b".repeat(1000)), row("q", "question")]).get("q")!;
    expect(heavy.map((l) => l.requirement_id)).toEqual(["b"]);
  });

  it("skips empty rows and uses the label the RFP prints", () => {
    const m = leadIns([row("h", "heading"), row("e", "boilerplate", "  "), row("b", "boilerplate", "Terms.", "1.2"), row("q", "question")], (l) => (l ? `§${l}` : null));
    expect(m.get("q")).toEqual([{ requirement_id: "b", label: "§1.2", text: "Terms." }]);
  });
});

describe("a row marked Lead-in (D-221)", () => {
  it("introduces every question after it until the next heading or lead-in, after any D-208 words on the first", () => {
    const m = leadIns([
      row("h", "heading"),
      row("b", "boilerplate", "Background."),
      row("l1", "lead_in", "The Contractor shall:"),
      row("q1", "question"),
      row("q2", "question"),
      row("l2", "lead_in", "Compensation may be based on:"),
      row("q3", "question"),
      row("h2", "heading"),
      row("q4", "question"),
    ]);
    expect(m.get("q1")?.map((l) => [l.text, !!l.marked])).toEqual([
      ["Background.", false],
      ["The Contractor shall:", true],
    ]);
    expect(m.get("q2")?.map((l) => l.text)).toEqual(["The Contractor shall:"]);
    expect(m.get("q3")?.map((l) => l.text)).toEqual(["Compensation may be based on:"]);
    expect(m.has("q4")).toBe(false);
  });

  it("is written once, above the first question it introduces", () => {
    const m = leadIns([row("l", "lead_in", "The Contractor shall:"), row("q1", "question"), row("q2", "question")]);
    const written = new Set<string>();
    expect(leadInToWrite(m, "q1", written)?.text).toBe("The Contractor shall:");
    expect(leadInToWrite(m, "q2", written)).toBeNull();
  });

  const seedMarked = () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "FAU" }).returning().get();
    const rows = (
      [
        ["heading", "Claims Submission"],
        ["lead_in", "The Contractor shall:"],
        ["question", "Prepare and submit electronic claims."],
        ["question", "Monitor claim acceptance."],
      ] as const
    ).map(([kind, text], ordinal) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "operations", kind, mandatory_level: kind === "heading" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null }).returning().get(),
    );
    return { db, rfp_id: rfp.rfp_id, rows };
  };

  it("is on the Document as the RFP words it, once, above its first question, and not again as a note on each", () => {
    const { db, rfp_id } = seedMarked();
    const blocks = documentOf(db, rfp_id, []).sections.flatMap((s) => s.blocks);
    expect(blocks.map((b) => (b.kind === "answer" ? b.question : `${b.kind}: ${b.text}`))).toEqual(["lead_in: The Contractor shall:", "Prepare and submit electronic claims.", "Monitor claim acceptance."]);
    expect(blocks.flatMap((b) => (b.kind === "answer" ? b.lead_in : []))).toEqual([]);
  });

  it("shows above each of its questions on a page that shows one, such as Answers or an expert's link", () => {
    const { db, rfp_id, rows } = seedMarked();
    expect(leadInOf(db, rfp_id, rows[3].requirement_id).map((l) => l.text)).toEqual(["The Contractor shall:"]);
  });

  it("goes into the proposal word for word with no answer, and stays off the compliance matrix", () => {
    const { db, rfp_id } = seedMarked();
    expect(proposalBody(db, rfp_id, "latest").map((b) => `${b.kind}: ${"text" in b ? b.text : ""}`)).toEqual([
      "heading: Claims Submission",
      "lead_in: The Contractor shall:",
      "question: Prepare and submit electronic claims.",
      "question: Monitor claim acceptance.",
    ]);
    expect(complianceMatrix(db, rfp_id).rows.map((r) => r.requirement)).toEqual(["Prepare and submit electronic claims.", "Monitor claim acceptance."]);
  });
});

describe("a lead-in on the pages", () => {
  const seed = () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "FAU" }).returning().get();
    const rows = ["heading", "boilerplate", "instruction", "question", "question"].map((kind, ordinal) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `${kind} ${ordinal}`, normalized_requirement: `${kind} ${ordinal}`, category: "other", kind: kind as "question", heading_level: kind === "heading" ? 1 : null }).returning().get(),
    );
    return { db, rfp_id: rfp.rfp_id, rows };
  };

  it("sits on the Document's first question under the heading, and on that question alone", () => {
    const { db, rfp_id } = seed();
    const answers = documentOf(db, rfp_id, []).sections.flatMap((s) => s.blocks.filter((b) => b.kind === "answer"));
    expect(answers.map((a) => a.lead_in.map((l) => l.text))).toEqual([["boilerplate 1", "instruction 2"], []]);
  });

  it("is what an expert's link and the Answers page ask for, by question", () => {
    const { db, rfp_id, rows } = seed();
    expect(leadInOf(db, rfp_id, rows[3].requirement_id).map((l) => l.text)).toEqual(["boilerplate 1", "instruction 2"]);
    expect(leadInOf(db, rfp_id, rows[4].requirement_id)).toEqual([]);
  });

  it("is not a block of the Document, so nothing that reads its blocks carries it into the response", () => {
    const { db, rfp_id } = seed();
    expect(documentOf(db, rfp_id, []).sections[0].blocks.map((b) => (b.kind === "answer" ? b.question : b.text))).toEqual(["question 3", "question 4"]);
  });
});
