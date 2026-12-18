import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { answersWorkingCopy } from "@/lib/export/word";
import { answerRows } from "@/lib/write/answers";
import { addRequirement, changeRequirementKinds, joinWithNext } from "./edit";
import { headingLevels, headingPaths, headingsToWrite, headingWords, inDocumentOrder, printedHeading, printedOutline, questionLevel, type OutlineRow } from "./outline";
import { decomposeRequirements } from "./requirements";
import { requirementsView } from "./requirements-view";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "WR Berkley", issuer_name: "WR Berkley", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

/** Rows as extraction writes them: no labels, so each shows "#n". */
function rows(db: Db, rfp_id: string, items: Array<[string, string?]>) {
  return items.map(([text, kind = "question"], ordinal) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind: kind as never })
      .returning()
      .get(),
  );
}

const row = (id: string, kind: string, level: number | null = null): OutlineRow => ({ requirement_id: id, kind, heading_level: level, requirement_text: id });

describe("headingPaths", () => {
  it("nests each row under the headings above it, a heading closing its level and deeper", () => {
    const paths = headingPaths([row("A", "heading", 1), row("q1", "question"), row("B", "heading", 2), row("q2", "question"), row("C", "heading", 1), row("q3", "question")]);
    expect(paths.get("q1")!.map((h) => h.requirement_id)).toEqual(["A"]);
    expect(paths.get("q2")!.map((h) => h.requirement_id)).toEqual(["A", "B"]);
    expect(paths.get("q3")!.map((h) => h.requirement_id)).toEqual(["C"]);
    expect(questionLevel(paths.get("q2")!)).toBe(3);
    expect(questionLevel([])).toBe(2);
  });

  it("keeps a numbered heading over the next one its number starts, even at the same level (FAU 3 over 3.1)", () => {
    const at = (id: string, level: number, label: string | null): OutlineRow => ({ ...row(id, "heading", level), source_label: label });
    const outline = [at("S31", 1, "3.1"), at("FAU", 2, null), at("P1", 3, "1."), row("q1", "question"), at("H3", 1, "3"), at("H31", 1, "3.1"), row("q2", "question"), at("H32", 1, "3.2"), row("q3", "question"), at("H4", 1, "4"), row("q4", "question")];
    const paths = headingPaths(outline);
    const ids = (id: string) => paths.get(id)!.map((h) => h.requirement_id);
    // "1. Purpose" under "3.1": levels decide when the numbers don't line up.
    expect(ids("q1")).toEqual(["S31", "FAU", "P1"]);
    expect(ids("q2")).toEqual(["H3", "H31"]);
    expect(ids("q3")).toEqual(["H3", "H32"]);
    expect(ids("q4")).toEqual(["H4"]);
    const levels = headingLevels(outline);
    expect(["H3", "H31", "H32", "H4"].map((id) => levels.get(id))).toEqual([1, 2, 2, 1]);
    expect(questionLevel(paths.get("q2")!, levels)).toBe(3);
    const written = new Set<string>();
    headingsToWrite(paths.get("q1")!, written);
    expect(headingsToWrite(paths.get("q2")!, written).map((h) => h.requirement_id)).toEqual(["H3", "H31"]);
  });

  it("closes a list's numbered heading at the next section, so 2.3 stays level 2 after a \"2.\" in 2.2.1", () => {
    const at = (id: string, level: number, label: string | null): OutlineRow => ({ ...row(id, "heading", level), source_label: label });
    const outline = [at("S2", 1, "2"), at("S21", 2, "2.1"), row("q1", "question"), at("S22", 2, "2.2"), at("S221", 3, "2.2.1"), at("L1", 3, "1."), row("q2", "question"), at("L2", 3, "2."), row("q3", "question"), at("S23", 2, "2.3"), row("q4", "question"), at("S231", 3, "2.3.1"), row("q5", "question"), at("S210", 2, "2.10"), row("q6", "question")];
    const paths = headingPaths(outline);
    const ids = (id: string) => paths.get(id)!.map((h) => h.requirement_id);
    expect(ids("q3")).toEqual(["S2", "S22", "L2"]);
    expect(ids("q4")).toEqual(["S2", "S23"]);
    expect(ids("q5")).toEqual(["S2", "S23", "S231"]);
    expect(ids("q6")).toEqual(["S2", "S210"]);
    const levels = headingLevels(outline);
    expect(["S2", "S21", "S22", "S23", "S231", "S210"].map((id) => levels.get(id))).toEqual([1, 2, 2, 2, 3, 2]);
  });

  it("puts the next section back under its own heading after a list ends a section, when every heading read at one level (D-608)", () => {
    const at = (id: string, label: string): OutlineRow => ({ ...row(id, "heading", 1), source_label: label });
    const outline = [at("S3", "3"), at("S31", "3.1"), at("S311", "3.1.1"), row("q1", "question"), at("L1", "1."), row("q2", "question"), at("L2", "2."), row("q3", "question"), at("S32", "3.2"), row("q4", "question"), at("S4", "4"), row("q5", "question")];
    const paths = headingPaths(outline);
    const ids = (id: string) => paths.get(id)!.map((h) => h.requirement_id);
    expect(ids("q4")).toEqual(["S3", "S32"]);
    expect(ids("q5")).toEqual(["S4"]);
    const levels = headingLevels(outline);
    expect(levels.get("S32")).toBe(levels.get("S31"));
  });

  it("keeps a section's own subsections under it after a list that reaches its number, every heading at one level (D-608)", () => {
    const at = (id: string, label: string): OutlineRow => ({ ...row(id, "heading", 1), source_label: label });
    const ids = (outline: OutlineRow[], id: string) => headingPaths(outline).get(id)!.map((h) => h.requirement_id);
    const reaches = [at("S1", "1"), at("S11", "1.1"), at("L1", "1."), at("L2", "2."), at("S2", "2"), at("S21", "2.1"), row("q1", "question")];
    expect(ids(reaches, "q1")).toEqual(["S2", "S21"]);
    const passes = [at("S1", "1"), at("S2", "2"), at("S21", "2.1"), at("L1", "1."), at("L2", "2."), at("L3", "3."), at("S3", "3"), at("S31", "3.1"), row("q1", "question")];
    expect(ids(passes, "q1")).toEqual(["S3", "S31"]);
  });

  it("nests a long outline full of lists in linear time (60 sections, 20 subsections each, a list under each)", () => {
    const at = (id: string, label: string): OutlineRow => ({ ...row(id, "heading", 1), source_label: label });
    const outline: OutlineRow[] = [];
    for (let s = 1; s <= 60; s++) {
      outline.push(at(`S${s}`, `${s}`));
      for (let t = 1; t <= 20; t++) {
        outline.push(at(`S${s}.${t}`, `${s}.${t}`), row(`q${s}.${t}`, "question"));
        for (let l = 1; l <= 4; l++) outline.push(at(`L${s}.${t}.${l}`, `${l}.`));
      }
    }
    const started = performance.now();
    const paths = headingPaths(outline);
    // About 20 ms; the bound only catches a walk that grows with the square of the rows again.
    expect(performance.now() - started).toBeLessThan(400);
    expect(paths.get("q60.20")!.map((h) => h.requirement_id)).toEqual(["S60", "S60.20"]);
  });

  it("never reads a two-part number as a list, so \"4.1\" under \"3\" still holds \"4.1.1\" when \"4\" was missed", () => {
    const at = (id: string, level: number, label: string | null): OutlineRow => ({ ...row(id, "heading", level), source_label: label });
    const paths = headingPaths([at("H3", 1, "3"), at("H41", 2, "4.1"), at("H411", 2, "4.1.1"), row("q1", "question")]);
    expect(paths.get("q1")!.map((h) => h.requirement_id)).toEqual(["H3", "H41", "H411"]);
  });

  it("keeps an unnumbered heading with nothing under it over the same-level heading right after it", () => {
    const paths = headingPaths([row("A", "heading", 2), row("B", "heading", 2), row("q1", "question"), row("C", "heading", 2), row("q2", "question")]);
    expect(paths.get("q1")!.map((h) => h.requirement_id)).toEqual(["A", "B"]);
    expect(paths.get("q2")!.map((h) => h.requirement_id)).toEqual(["C"]);
  });

  it("nests a run of unnumbered same-level headings one deep, not one under the next", () => {
    const outline = [row("A", "heading", 2), row("B", "heading", 2), row("C", "heading", 2), row("D", "heading", 2), row("q1", "question")];
    const paths = headingPaths(outline);
    // B goes under A; C closes B (held only for sitting beside A) and A (not beside it); D goes under C.
    expect(paths.get("B")!.map((h) => h.requirement_id)).toEqual(["A", "B"]);
    expect(paths.get("C")!.map((h) => h.requirement_id)).toEqual(["C"]);
    expect(paths.get("q1")!.map((h) => h.requirement_id)).toEqual(["C", "D"]);
    const levels = headingLevels(outline);
    expect(["A", "B", "C", "D"].map((id) => levels.get(id))).toEqual([2, 3, 2, 3]);
  });

  describe("siblings export at one level", () => {
    const h = (id: string, level: number, text: string, label: string | null = null): OutlineRow => ({ requirement_id: id, kind: "heading", heading_level: level, requirement_text: text, source_label: label });
    const q = (id: string) => row(id, "question");
    const ids = (paths: Map<string, OutlineRow[]>, id: string) => paths.get(id)!.map((r) => r.requirement_id);

    it("puts \"Tab C\" beside \"Tab B\" when Tab B has nothing of its own", () => {
      const outline = [h("TH", 1, "Tab A – Overview"), q("q0"), h("TI", 1, "Tab B – Staffing"), h("TJ", 1, "Tab C – Past Work"), q("q1"), q("q2"), h("TK", 1, "Tab D – Pricing"), q("q3")];
      const paths = headingPaths(outline);
      expect(ids(paths, "q1")).toEqual(["TJ"]);
      expect(ids(paths, "q3")).toEqual(["TK"]);
      const levels = headingLevels(outline);
      expect(["TH", "TI", "TJ", "TK"].map((id) => levels.get(id))).toEqual([1, 1, 1, 1]);
      const { inside } = printedOutline(outline, () => "inside");
      expect(["TH", "TJ", "TK"].map((id) => inside.get(id))).toEqual([1, 1, 1]);
    });

    it("gives a sibling its sibling's level when the stored levels disagree, and nests what is under it the same way", () => {
      const outline = [h("TI", 1, "Tab B – Staffing"), q("q1"), h("TJ", 2, "Tab C: Past Work"), q("q2"), h("TJ1", 2, "Contract list"), q("q3")];
      const paths = headingPaths(outline);
      expect(ids(paths, "q2")).toEqual(["TJ"]);
      expect(ids(paths, "q3")).toEqual(["TJ", "TJ1"]);
      const levels = headingLevels(outline);
      expect(["TI", "TJ", "TJ1"].map((id) => levels.get(id))).toEqual([1, 1, 2]);
    });

    it("keeps numbered siblings level when extraction read them at different depths (2.3 at H2, 2.4 at H3)", () => {
      const outline = [h("S2", 1, "Scope", "2"), h("S23", 2, "Reports", "2.3"), q("q1"), h("S24", 3, "Payments", "2.4"), q("q2"), h("S241", 3, "Methods", "2.4.1"), q("q3")];
      const levels = headingLevels(outline);
      expect(["S2", "S23", "S24", "S241"].map((id) => levels.get(id))).toEqual([1, 2, 2, 3]);
      expect(ids(headingPaths(outline), "q3")).toEqual(["S2", "S24", "S241"]);
    });

    it("closes everything inside a section when the next section in its run starts, however deep it went", () => {
      const outline = [h("TF", 1, "Tab F – Approach"), h("S2", 2, "Scope", "2"), h("S23", 3, "Reports", "2.3"), h("L1", 4, "Monthly", "1."), q("q1"), h("TG", 3, "Tab G – Schedule"), q("q2")];
      const paths = headingPaths(outline);
      expect(ids(paths, "q2")).toEqual(["TG"]);
      expect(headingLevels(outline).get("TG")).toBe(1);
    });

    it("reads Roman runs and letter runs, and keeps a run under its own heading", () => {
      const outline = [h("P1", 1, "Part I Background"), q("q1"), h("A", 2, "Section A: Firm"), q("q2"), h("B", 3, "Section B: Staff"), q("q3"), h("P2", 1, "Part II Pricing"), q("q4"), h("A2", 2, "Section A: Rates"), q("q5")];
      const paths = headingPaths(outline);
      expect(ids(paths, "q3")).toEqual(["P1", "B"]);
      expect(ids(paths, "q4")).toEqual(["P2"]);
      // "Section A" again under Part II starts a new run there, not beside Part I's Section B.
      expect(ids(paths, "q5")).toEqual(["P2", "A2"]);
      const levels = headingLevels(outline);
      expect(["P1", "A", "B", "P2", "A2"].map((id) => levels.get(id))).toEqual([1, 2, 2, 1, 2]);
    });

    it("leaves words that only look like a run as their levels say", () => {
      const outline = [h("S", 1, "Section 2.3 Reports"), q("q1"), h("T", 2, "Section of the Contract"), q("q2"), h("U", 2, "Tab Format"), q("q3"), h("V", 2, "Section 3"), q("q4")];
      const levels = headingLevels(outline);
      expect(["S", "T", "U", "V"].map((id) => levels.get(id))).toEqual([1, 2, 2, 2]);
    });

    it("puts an empty Exhibit's neighbour beside it, and leaves a title under an Exhibit that broke an Attachment run", () => {
      const exhibits = [h("EA", 2, "Exhibit A: Summary"), q("q1"), h("EB", 2, "Exhibit B: Scope"), h("EC", 2, "Exhibit C: Price"), q("q2"), h("ED", 2, "Exhibit D: Plan"), q("q3")];
      expect(["EA", "EB", "EC", "ED"].map((id) => headingLevels(exhibits).get(id))).toEqual([2, 2, 2, 2]);
      const titled = [h("AE", 1, "ATTACHMENT E: FORM"), q("q1"), h("XC", 1, "Exhibit C: Agreement"), h("AX", 1, "ATTACHMENT G – AGREEMENT TERMS"), q("q2")];
      expect(ids(headingPaths(titled), "q2")).toEqual(["XC", "AX"]);
    });

    it("never reads a far mark or a two-letter word as the next in a run (\"Section 508\", \"Section IT\")", () => {
      const far = [h("S3", 1, "Section 3 Technical"), h("AC", 2, "Accessibility"), h("S508", 3, "Section 508 Compliance"), q("q1")];
      expect(ids(headingPaths(far), "q1")).toEqual(["S3", "AC", "S508"]);
      const word = [h("SA", 1, "Section A Firm"), h("OV", 2, "Overview"), h("SIT", 3, "Section IT Requirements"), q("q1")];
      expect(ids(headingPaths(word), "q1")).toEqual(["SA", "OV", "SIT"]);
    });

    it("never closes a heading that really holds the next number to reach an earlier sibling", () => {
      const outline = [h("N31", 1, "Scope", "3.1"), q("q0"), h("N32", 1, "Terms", "3.2"), q("q1"), h("AB", 1, "Attachment B – Form"), h("N33", 2, "Detail", "3.3"), q("q2")];
      expect(ids(headingPaths(outline), "q2")).toEqual(["AB", "N33"]);
    });

    it("a later mark that does not come after the last one starts no run (\"Tab A\" again in a second volume)", () => {
      const outline = [h("V1", 1, "Volume I"), h("A1", 2, "Tab A – Cover"), q("q1"), h("B1", 2, "Tab B – Forms"), q("q2"), h("A2", 2, "Tab A – Price"), q("q3")];
      const paths = headingPaths(outline);
      expect(ids(paths, "q3")).toEqual(["V1", "A2"]);
    });
  });

  it("writes a heading with the RFP's number in front, once", () => {
    expect(headingWords({ requirement_text: "Scope of Work", source_label: "3.1" })).toBe("3.1 Scope of Work");
    expect(headingWords({ requirement_text: "Purpose", source_label: "1." })).toBe("1. Purpose");
    expect(headingWords({ requirement_text: "3.1 Scope of Work", source_label: "3.1" })).toBe("3.1 Scope of Work");
    expect(headingWords({ requirement_text: "Scope", source_label: null })).toBe("Scope");
    expect(headingWords({ requirement_text: "1. Purpose", source_label: "1" })).toBe("1. Purpose");
    expect(headingWords({ requirement_text: "10-Year Plan", source_label: "1" })).toBe("1 10-Year Plan");
    expect(headingWords({ requirement_text: "3.10 Security", source_label: "3.1" })).toBe("3.1 3.10 Security");
    // The RFP's own mark, from printedLabels; a "5." a person typed into the words isn't doubled.
    const marked = (printed: string) => () => printed;
    expect(headingWords({ requirement_text: "Proposal Requirements", source_label: "5" }, marked("5."))).toBe("5. Proposal Requirements");
    expect(headingWords({ requirement_text: "5. Proposal Requirements", source_label: "5" }, marked("5."))).toBe("5. Proposal Requirements");
    expect(headingWords({ requirement_text: "Qualifications", source_label: "b" }, marked("(b)"))).toBe("(b) Qualifications");
    expect(headingWords({ requirement_text: "Organizational Overview \uf0b7", source_label: "A" }, marked("A."))).toBe("A. Organizational Overview");
  });

  it("prints a heading without the RFP's trailing colon, and keeps it in Signet's own words (D-416)", () => {
    expect(printedHeading({ requirement_text: "Price:", source_label: null })).toBe("Price");
    expect(printedHeading({ requirement_text: "Price :", source_label: "3." })).toBe("3. Price");
    expect(printedHeading({ requirement_text: "Scope of Work::", source_label: "4" })).toBe("4 Scope of Work");
    expect(printedHeading({ requirement_text: "Proposal Requirements:", source_label: "5" }, () => "5.")).toBe("5. Proposal Requirements");
    // A colon inside the words stays; so does a heading that is only a colon.
    expect(printedHeading({ requirement_text: "Section 3: Pricing", source_label: null })).toBe("Section 3: Pricing");
    expect(printedHeading({ requirement_text: ":", source_label: null })).toBe(":");
    // The colon goes after the words are made printable, so a stray mark after it does not keep it.
    expect(printedHeading({ requirement_text: "Price: \uf0b7", source_label: null })).toBe("Price");
    // A heading of more than eight words is a sentence the read ran on, and keeps its colon.
    expect(printedHeading({ requirement_text: "Evaluation Criteria Proposals will be evaluated using the following criteria:", source_label: "6" })).toBe("6 Evaluation Criteria Proposals will be evaluated using the following criteria:");
    expect(printedHeading({ requirement_text: "Required Forms and Certifications for the Responder:", source_label: "7" })).toBe("7 Required Forms and Certifications for the Responder");
    // Section gates (D-312) match their stored rows by headingWords, so it keeps the RFP's words.
    expect(headingWords({ requirement_text: "Price:", source_label: "3." })).toBe("3. Price:");
  });

  it("writes each heading once, the first time a row under it is written", () => {
    const paths = headingPaths([row("A", "heading", 1), row("q1", "question"), row("q2", "question")]);
    const written = new Set<string>();
    expect(headingsToWrite(paths.get("q1")!, written).map((h) => h.requirement_id)).toEqual(["A"]);
    expect(headingsToWrite(paths.get("q2")!, written)).toEqual([]);
  });
});

describe("structure a writer fixes in the app", () => {
  it("marks rows as headings at a level and adds one between two rows, each row its own number (D-429)", () => {
    const { db, rfp_id } = setup();
    const [scope, , q2, q3] = rows(db, rfp_id, [["Scope of Engagement", "boilerplate"], ["Describe your firm."], ["Describe your reporting."], ["Describe your security."]]);
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [scope.requirement_id], kind: "heading", heading_level: "1", actor_id: "nikki.parker" })).toMatchObject({ ok: true, message: "1 marked Heading 1." });
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [q2.requirement_id], kind: "heading", heading_level: "5", actor_id: "nikki.parker" }).ok).toBe(false);

    const added = addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Data Protection", mandatory_level: "mandatory", kind: "heading", heading_level: "1", after: q2.requirement_id });
    expect(added).toMatchObject({ ok: true, message: "Heading 1 added. 1 other row now has a new # name." });

    const view = requirementsView(db, rfp_id);
    expect(view.rows.map((r) => [r.label, r.text, r.kind, r.heading_level])).toEqual([
      ["H1", "Scope of Engagement", "heading", 1],
      ["#2", "Describe your firm.", "question", null],
      ["#3", "Describe your reporting.", "question", null],
      ["H1", "Data Protection", "heading", 1],
      ["#5", "Describe your security.", "question", null],
    ]);
    expect(view.facts.requirements).toBe(3);
    expect(inDocumentOrder(db, rfp_id).at(-1)!.requirement_id).toBe(q3.requirement_id);
  });

  it("marks a row as a lead-in, with nothing to answer (D-221)", () => {
    const { db, rfp_id } = setup();
    const [lead] = rows(db, rfp_id, [["The Contractor shall:", "boilerplate"], ["Describe your staffing."]]);
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [lead.requirement_id], kind: "lead_in", heading_level: null, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const view = requirementsView(db, rfp_id);
    expect(view.rows.map((r) => [r.text, r.kind])).toEqual([["The Contractor shall:", "lead_in"], ["Describe your staffing.", "question"]]);
    expect(view.facts.questions).toBe(1);
  });

  it("joins one question read as two", () => {
    const { db, rfp_id } = setup();
    const [, a, b] = rows(db, rfp_id, [["Areas to Cover", "heading"], ["Describe your dispute process."], ["Include timelines."], ["Describe your staffing."]]);

    expect(joinWithNext(db, { rfp_id, requirement_id: a.requirement_id, next_id: b.requirement_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true, message: "#3 joined into #2." });
    const kept = db.select().from(requirements).where(eq(requirements.requirement_id, a.requirement_id)).get()!;
    expect(kept.requirement_text).toBe("Describe your dispute process. Include timelines.");
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, b.requirement_id)).get()!.status).toBe("not_applicable");
    const types = db.select().from(workflow_events).all().map((e) => e.event_type);
    expect(types.filter((t) => t === "requirement.edited" || t === "requirement.removed")).toEqual(["requirement.edited", "requirement.removed"]);
  });
});

describe("headings in the response", () => {
  it("groups Draft by the top heading and writes the headings into the Word copy as Heading 1 and 2", async () => {
    const { db, rfp_id } = setup();
    const [h1, , h2] = rows(db, rfp_id, [["Scope of Engagement", "heading"], ["Describe your firm."], ["Reporting", "heading"], ["Describe your reports."]]);
    db.update(requirements).set({ heading_level: 1 }).where(eq(requirements.requirement_id, h1.requirement_id)).run();
    db.update(requirements).set({ heading_level: 2 }).where(eq(requirements.requirement_id, h2.requirement_id)).run();

    expect(answerRows(db, rfp_id, ["nikki.parker"]).map((r) => [r.label, r.section])).toEqual([
      ["#2", "Scope of Engagement"],
      ["#4", "Scope of Engagement"],
    ]);

    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const styled = [...xml.matchAll(/<w:pStyle w:val="(Heading\d)"\/>.*?<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => [m[1], m[2]]);
    expect(styled).toEqual([
      ["Heading1", "Scope of Engagement"],
      ["Heading2", "#2 · Describe your firm."],
      ["Heading2", "Reporting"],
      ["Heading3", "#4 · Describe your reports."],
    ]);
  });
});

describe("extraction", () => {
  it("keeps a short section heading at its level, and takes a page number as page furniture", async () => {
    const { db, rfp_id } = setup();
    const item = db
      .insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "RFP.docx", normalized_display_name: "RFP", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
      .returning()
      .get();
    const text = "Data Protection\n\nDescribe your controls.\n\n7";
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text, char_count: text.length }).run();
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": classified([
          passageClass("P1", { kind: "heading", heading_level: 1, category: "security" }),
          passageClass("P2", { parent: "P1", category: "security" }),
          passageClass("P3", { kind: "furniture" }),
        ]),
      },
    });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r).toMatchObject({ requirements_written: 2, complete: true });
    expect(db.select().from(requirement_reads).get()!.by_kind).toEqual({ heading: 1, question: 1, furniture: 1 });
    expect(inDocumentOrder(db, rfp_id).map((x) => [x.requirement_text, x.kind, x.heading_level])).toEqual([
      ["Data Protection", "heading", 1],
      ["Describe your controls.", "question", null],
    ]);
  });
});

describe("adding a row by its number (Nikki, 8 Oct)", () => {
  const view = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => `${r.source_label ?? (r.kind === "heading" ? "H" : `#${r.ordinal + 1}`)} ${r.requirement_text}`);

  it("puts a question typed as #3 at #3 and moves today's #3 down when the RFP numbers nothing", () => {
    const { db, rfp_id } = setup();
    rows(db, rfp_id, [["One"], ["Two"], ["Three"]]);
    expect(addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Missed", label: "#3", mandatory_level: "mandatory", kind: "question" }).ok).toBe(true);
    expect(view(db, rfp_id)).toEqual(["#1 One", "#2 Two", "#3 Missed", "#4 Three"]);
  });

  it("slots a heading typed as #3 in front of #3, the rows below moving down one (D-429)", () => {
    const { db, rfp_id } = setup();
    rows(db, rfp_id, [["One"], ["Two"], ["Three"]]);
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Partner Expectations", label: "70", mandatory_level: "mandatory", kind: "heading", heading_level: "2" });
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Scope", label: "3", mandatory_level: "mandatory", kind: "heading", heading_level: "1" });
    expect(view(db, rfp_id)).toEqual(["#1 One", "#2 Two", "H Scope", "#4 Three", "H Partner Expectations"]);
  });

  it("follows the RFP's own numbers when it has them", () => {
    const { db, rfp_id } = setup();
    const [a, b, c] = rows(db, rfp_id, [["One"], ["Two"], ["Three"]]);
    for (const [r, l] of [[a, "3.1"], [b, "3.2"], [c, "3.10"]] as const) db.update(requirements).set({ source_label: l }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Missed", label: "3.3", mandatory_level: "mandatory", kind: "question" });
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Before all", label: "2.9", mandatory_level: "mandatory", kind: "question" });
    expect(view(db, rfp_id)).toEqual(["2.9 Before all", "3.1 One", "3.2 Two", "3.3 Missed", "3.10 Three"]);
  });
});
