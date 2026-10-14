import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { documentOf } from "./document";
import { leadInOf, leadIns } from "./lead-in";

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
