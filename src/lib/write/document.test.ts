import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { createRetrievalSnapshot } from "@/lib/retrieve/snapshot";
import * as S from "@/lib/domain/schema";
import { documentOf, notesFor, type DocumentSection } from "./document";
import { firstOpen } from "./document-start";
import { chosenFile, sectionsOfFile } from "./document-file";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley", issuer_name: "WR Berkley" }).returning().get();
  const maya = db.insert(S.people).values({ name: "Maya Chen" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, maya };
}

function outline(db: Db, rfp_id: string, items: Array<[string, ("question" | "heading" | "instruction")?, number?, string?]>) {
  return items.map(([text, kind = "question", level, owner], ordinal) =>
    db
      .insert(S.requirements)
      .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: level ?? null, proposed_domain_owner_id: owner ?? null })
      .returning()
      .get(),
  );
}

describe("documentOf", () => {
  it("reads the proposal in document order: each top heading a section, subheadings and questions inside it, instructions left out", () => {
    const { db, rfp_id, maya } = setup();
    const [, firm, , , reports] = outline(db, rfp_id, [
      ["Scope of Engagement", "heading", 1],
      ["Describe your firm.", "question", undefined, maya.person_id],
      ["Use 11pt type.", "instruction"],
      ["Reporting", "heading", 2],
      ["Describe your reports."],
      ["Pricing", "heading", 1],
    ]);
    db.insert(S.response_items).values([
      { rfp_id, requirement_id: firm.requirement_id, response_text: "Old words.", version: 1, status: "drafted" },
      { rfp_id, requirement_id: firm.requirement_id, response_text: "TSI has served carriers since 1970.", version: 2, status: "drafted" },
    ]).run();

    const doc = documentOf(db, rfp_id, [maya.person_id, "maya.chen"]);
    expect(doc.sections.map((s) => s.title)).toEqual(["Scope of Engagement"]);
    const [scope] = doc.sections;
    expect(scope.blocks.map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : b.kind === "lead_in" ? `L ${b.text}` : `${b.label} ${b.question}`))).toEqual([
      "#2 Describe your firm.",
      "H2 Reporting",
      "#5 Describe your reports.",
    ]);
    const answers = scope.blocks.filter((b) => b.kind === "answer");
    expect(answers.map((a) => a.item?.text ?? null)).toEqual(["TSI has served carriers since 1970.", null]);
    expect(answers.map((a) => a.mine)).toEqual([true, false]);
    expect(scope).toMatchObject({ total: 2, drafted: 1, mine: true });
    expect(reports.requirement_id).toBe(answers[1].requirement_id);
  });

  it("with no headings set, names each answer's section from its label as Answers does, keeps the file's order and says when it isn't number order", () => {
    const { db, rfp_id } = setup();
    const label = (text: string, source_label: string, ordinal: number) =>
      db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind: "question", source_label }).run();
    label("First.", "1.01", 0);
    label("Third.", "3.01", 1);
    label("Second.", "2.01", 2);
    const doc = documentOf(db, rfp_id, []);
    const answers = doc.sections.flatMap((s) => s.blocks.filter((b) => b.kind === "answer"));
    expect(answers.map((a) => [a.label, a.group])).toEqual([["1.01", "Section 1"], ["3.01", "Section 3"], ["2.01", "Section 2"]]);

    const { db: db2, rfp_id: rfp2 } = setup();
    outline(db2, rfp2, [["Scope", "heading", 1], ["Describe it."]]);
    const headed = documentOf(db2, rfp2, []);
    expect(headed.sections[0].blocks.find((b) => b.kind === "answer")).not.toHaveProperty("group");
  });

  it("reads every answer's sources, passages and cover in a fixed number of statements, however many answers the page has", () => {
    const page = (count: number) => {
      const { db, rfp_id } = setup();
      const neil = db.insert(S.people).values({ name: "Neil Carter", department: "IT" }).returning().get();
      db.insert(S.domain_owners).values({ person_id: neil.person_id, domain: "information_security", role_type: "primary" }).run();
      const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Access control", content_text_or_reference: "We use role-based access control.", origin: "responsive_export", content_hash: "h1" }).returning().get();
      const questions = outline(db, rfp_id, Array.from({ length: count }, (_, i) => [`Describe access control, part ${i + 1}.`] as [string]));
      for (const q of questions) {
        db.update(S.requirements).set({ category: "security" }).where(eq(S.requirements.requirement_id, q.requirement_id)).run();
        const snap = createRetrievalSnapshot(db, {
          rfp_id,
          requirement_id: q.requirement_id,
          query: q.requirement_text,
          hits: [{ content_item_id: entry.content_item_id, content_hash: "h1", lexical_rank: 1, score: null, title: entry.title, trust_status: entry.trust_status, usage_count: 0, origin: entry.origin, line_of_business_tags: [], domain_tags: [], snippet: "" }],
        });
        db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, response_text: `We use role-based access control. [${entry.content_item_id}]`, version: 1, status: "drafted", retrieval_snapshot_id: snap.retrieval_snapshot_id }).run();
      }
      const client = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
      const prepare = client.prepare.bind(client);
      let statements = 0;
      client.prepare = ((sql: string) => (statements++, prepare(sql))) as typeof client.prepare;
      const doc = documentOf(db, rfp_id, []);
      client.prepare = prepare;
      const answers = doc.sections.flatMap((s) => s.blocks).filter((b) => b.kind === "answer");
      expect(answers).toHaveLength(count);
      for (const a of answers) {
        expect(a.item?.sourceSet).toEqual([{ content_item_id: entry.content_item_id, rank: 1 }]);
        expect(a.item?.passages).toEqual({ [entry.content_item_id]: "We use role-based access control." });
        expect(a.expert).toEqual({ domain: "information_security", name: "Neil Carter" });
      }
      return statements;
    };
    expect(page(12)).toBe(page(2));
  });

  it("D-590: shows one file's questions under the headings the Word walk gives them, hand-added ones too, and lists the files in document order", () => {
    const { db, rfp_id } = setup();
    const file = (name: string) =>
      db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "maya.chen", storage_reference: `unused/${name}`, document_type: "solicitation" }).returning().get().package_item_id;
    const main = file("Main RFP.docx");
    const sheet = file("Questionnaire.xlsx");
    const from = (f: string | null, i: number) => {
      if (!f) return [];
      const passage_id = `${f}-p${i}`;
      db.insert(S.document_passages).values({ passage_id, package_item_id: f, rfp_id, ordinal: i, shape: "paragraph", text: "x", page: 1, locator: "page 1", anchor: [], style: {}, char_count: 1 }).run();
      return [passage_id];
    };
    const rows: Array<[string, "question" | "heading", number | null, string | null]> = [
      ["Company", "heading", 1, main],
      ["Describe your firm.", "question", null, main],
      // A heading a person added by hand: no file of its own, but it holds the main file's next question.
      ["Staffing", "heading", 1, null],
      ["Describe your staffing.", "question", null, main],
      // The questionnaire's rows come after the main file's, under its last heading, as the Word walk places them.
      ["Do you report daily?", "question", null, sheet],
      ["Do you offer a portal?", "question", null, sheet],
      ["Added question.", "question", null, null],
    ];
    rows.forEach(([text, kind, level, f], ordinal) =>
      db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: level, passage_ids: from(f, ordinal) }).run(),
    );
    const all = documentOf(db, rfp_id, []);
    const read = (file?: string | null) => {
      const chosen = chosenFile(all.files, file);
      return (chosen ? sectionsOfFile(all.sections, chosen) : all.sections).map((s) => [s.title, s.total, ...s.blocks.map((b) => (b.kind === "answer" ? b.question : b.kind === "heading" ? `H ${b.text}` : b.text))]);
    };

    expect(all.files).toEqual([
      { id: main, name: "Main RFP.docx", questions: 2 },
      { id: sheet, name: "Questionnaire.xlsx", questions: 2 },
      { id: "none", name: "Added by hand", questions: 1 },
    ]);
    expect(read(main)).toEqual([["Company", 1, "Describe your firm."], ["Staffing", 1, "Describe your staffing."]]);
    expect(read(sheet)).toEqual([["Staffing", 2, "Do you report daily?", "Do you offer a portal?"]]);
    expect(read("none")).toEqual([["Staffing", 1, "Added question."]]);
    // No file, or a file the RFP no longer has (an old link), is the whole page, as before.
    expect(read("gone")).toEqual(read(null));
    expect(read(null)).toEqual([["Company", 1, "Describe your firm."], ["Staffing", 4, "Describe your staffing.", "Do you report daily?", "Do you offer a portal?", "Added question."]]);
  });

  it("keeps a sub-heading and a lead-in only with the chosen file's questions under them", () => {
    const { db, rfp_id } = setup();
    outline(db, rfp_id, [["Scope", "heading", 1], ["Reporting", "heading", 2], ["Describe your reports."], ["Portal", "heading", 2], ["Describe your portal."], ["Describe your logins."]]);
    const { sections } = documentOf(db, rfp_id, []);
    const [reports, portal, logins] = sections[0].blocks.filter((b) => b.kind === "answer");
    reports.file = "a";
    portal.file = "b";
    logins.file = "a";
    sections[0].blocks.splice(sections[0].blocks.indexOf(portal), 0, { kind: "lead_in", requirement_id: "lead", label: null, text: "The buyer's words." });
    const shown = (file: string) => sectionsOfFile(sections, file)[0].blocks.map((b) => (b.kind === "answer" ? b.question : b.kind === "heading" ? `H ${b.text}` : b.text));
    expect(shown("a")).toEqual(["H Reporting", "Describe your reports.", "H Portal", "Describe your logins."]);
    expect(shown("b")).toEqual(["H Portal", "The buyer's words.", "Describe your portal."]);
    expect(sectionsOfFile(sections, "c")).toEqual([]);
  });

  it("lists one source when every question came from it, and then a file choice shows the whole page", () => {
    const { db, rfp_id } = setup();
    outline(db, rfp_id, [["Describe your firm."]]);
    const { files } = documentOf(db, rfp_id, []);
    expect(files).toEqual([{ id: "none", name: "Added by hand", questions: 1 }]);
    expect(chosenFile(files, "none")).toBeNull();
  });

  it("puts questions before any heading in one untitled section", () => {
    const { db, rfp_id } = setup();
    outline(db, rfp_id, [["Describe your firm."], ["Describe your staffing."]]);
    const doc = documentOf(db, rfp_id, []);
    expect(doc.sections.map((s) => [s.title, s.total])).toEqual([[null, 2]]);
  });
});

describe("notesFor", () => {
  it("lists a blocked claim first, then a contradicted number, then each sentence nothing backs", () => {
    const flag = (kind: string, verdict: string, claim_text: string, detail: string) => ({ kind, verdict, claim_text, detail });
    const notes = notesFor([
      flag("citation_check", "amber", "We answer every call within 30 seconds.", "New text since the draft."),
      flag("number_check", "red", "10,000+ employees", "\"10,000+\" contradicts the registry's 9,500."),
      flag("d3_certification", "blocked", "We are ISO 27001 certified.", "TSI does not hold ISO 27001."),
      flag("trust_status", "green", "x", "fine"),
    ]);
    expect(notes.map((n) => [n.tone, n.phrase])).toEqual([
      ["blocked", "We are ISO 27001 certified."],
      ["contradicts", "10,000+"],
      ["unbacked", "We answer every call within 30 seconds"],
    ]);
  });

  it("names each note as Answers' checks do, and drops a model's score from its words", () => {
    const notes = notesFor([
      { kind: "promise_expansion", verdict: "red", claim_text: "We guarantee 99.99% uptime.", detail: "The sources contradict this commitment or say nothing like it (0.18)." },
      { kind: "number_check", verdict: "red", claim_text: "10,000+", detail: "Contradicts the registry." },
      { kind: "d3_certification", verdict: "blocked", claim_text: "ISO 27001", detail: "TSI does not hold ISO 27001." },
      { kind: "citation_check", verdict: "amber", claim_text: "We answer every call.", detail: "New text since the draft." },
    ]);
    expect(notes.map((n) => n.label)).toEqual(["Blocked claim", "Expands promise", "Contradicts registry", "Partly supported"]);
    expect(notes[1].detail).toBe("The sources contradict this commitment or say nothing like it.");
  });
});

describe("firstOpen", () => {
  const answer = (requirement_id: string, mine: boolean, item: "none" | "clean" | "noted") => ({
    kind: "answer" as const, requirement_id, label: requirement_id, question: "", owner_name: null, mine,
    item: item === "none" ? null : { response_item_id: `r-${requirement_id}`, version: 1, text: "Words.", sourceSet: null, passages: {}, notes: item === "noted" ? [{ tone: "unbacked" as const, phrase: "Words.", detail: "" }] : [] },
  });
  const doc = (...blocks: ReturnType<typeof answer>[]) => [{ requirement_id: null, title: null, blocks, total: blocks.length, drafted: 0, mine: false }] as unknown as DocumentSection[];

  it("starts a writer at their own answer that is undrafted or still noted, before anyone else's", () => {
    expect(firstOpen(doc(answer("a", false, "none"), answer("b", true, "clean"), answer("c", true, "noted")))).toBe("c");
  });
  it("falls back to the first undrafted answer, and to the top when everything is drafted", () => {
    expect(firstOpen(doc(answer("a", false, "clean"), answer("b", false, "none")))).toBe("b");
    expect(firstOpen(doc(answer("a", false, "clean")))).toBeNull();
  });
});
