import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";
import { document_chunks, document_passages, document_reads, extracted_fields, package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { withLettersFilled } from "@/lib/ingest/passages/pdf";
import type { PdfPageRuns } from "@/lib/ingest/passages/pdf-layout";
import { applyFills, fillLostLetters, planFills } from "./lost-letters";
import { applyLostLetters, LOST_LETTERS_FILLED, planLostLetters, planRows } from "./lost-letters-fix";

const G = "\uFFFD";
const gap = (s: string) => s.replace(/\?/g, G);
const SYSTEM = { actor_type: "system" as const, actor_id: "scripts.fillLostLetters" };

describe("D-310 lost letters", () => {
  it("fills each gap with the letters that make a word, in the word's case", () => {
    expect(fillLostLetters(gap("The informa?on in this sec?on, a?er the so?ware is submi?ng"))).toBe("The information in this section, after the software is submitting");
    expect(fillLostLetters(gap("INFORMA?ON and Termina?on, en??es and Sta?s?cs"))).toBe("INFORMATION and Termination, entities and Statistics");
    // A gap that opens a word after a full stop opens it with a capital; inside a sentence it doesn't.
    expect(fillLostLetters(gap("Done. ?me is short; the ?me is now"))).toBe("Done. Time is short; the time is now");
    // Hyphens and joined words are read part by part.
    expect(fillLostLetters(gap("An?-Kickback and An?Kickback"))).toBe("Anti-Kickback and AntiKickback");
  });

  it("doubles a lost t only when no fill alone makes a word", () => {
    expect(fillLostLetters(gap("aten?on to atemp?ng"))).toBe("attention to attempting");
  });

  it("mends a word printed with one t for tt, only once the file's fills show it drops ligatures, and never a real word or a name", () => {
    expect(fillLostLetters(gap("The no?ce, informa?on and a?er: writen and permited, later and biter, Twiter"))).toBe("The notice, information and after: written and permitted, later and biter, Twiter");
    // Fewer than three sure fills, or none: a misspelling stays the writer's.
    expect(fillLostLetters(gap("writen no?ce"))).toBe("writen notice");
    expect(fillLostLetters("writen notice")).toBe("writen notice");
  });

  it("leaves a lost bullet or symbol alone, and gives a wrapped line or a colon no capital", () => {
    expect(fillLostLetters(gap("? Provide the service, the ? bullet, a? b, 5 ? 6, ???"))).toBe(gap("? Provide the service, the ? bullet, a? b, 5 ? 6, ???"));
    expect(fillLostLetters(gap("le? and a?er"))).toBe("left and after");
    expect(fillLostLetters(gap("within the\n?me period. Note: ?me"))).toBe("within the\ntime period. Note: time");
  });

  it("guesses at nothing in a file with thousands of different gapped words", () => {
    const letters = (i: number) => [i % 26, Math.floor(i / 26) % 26, Math.floor(i / 676)].map((k) => "abcdefghijklmnopqrstuvwxyz"[k]).join("");
    const junk = Array.from({ length: 3001 }, (_, i) => `${letters(i)}?x`).join(" ");
    const text = gap(`${junk} informa?on`);
    expect(fillLostLetters(text)).toBe(text);
  });

  it("leaves a word marked when no fill makes one, or two fills could and the file doesn't say which", () => {
    expect(fillLostLetters(gap("zz?q stays"))).toBe(gap("zz?q stays"));
    // "stating" or "staffing": alone, unsure.
    expect(fillLostLetters(gap("sta?ng"))).toBe(gap("sta?ng"));
    // With the file's other gaps all "ti", it is "stating".
    const plan = planFills([gap("informa?on sec?on"), gap("sta?ng")]);
    expect(applyFills(gap("sta?ng"), plan).text).toBe("stating");
    // A word the plan never read has no fill either.
    expect(applyFills(gap("zz?q and no?ce"), plan)).toMatchObject({ text: gap("zz?q and no?ce"), unsure: [gap("zz?q"), gap("no?ce")] });
  });

  it("says how far each place in the text moved", () => {
    const r = applyFills(gap("Sec?on 4 submi?ng"), planFills([gap("Sec?on 4 submi?ng")]));
    expect(r.text).toBe("Section 4 submitting");
    expect(r.added).toBe(3);
    expect(r.addedBefore(0)).toBe(0);
    expect(r.addedBefore(7)).toBe(1);
    expect(r.filled).toEqual([
      { from: gap("Sec?on"), to: "Section" },
      { from: gap("submi?ng"), to: "submitting" },
    ]);
  });

  it("fills a PDF's runs before passages are cut, reading the whole file together", () => {
    const run = (str: string) => ({ str, x: 0, y: 0, w: 10, h: 10, font: "F", size: 10, bold: false }) as unknown as PdfPageRuns["runs"][number];
    const m = { pages: [{ page: 1, runs: [run(gap("informa?on")), run("plain"), run(gap("?me ends.")), run(" ")] }, { page: 2, runs: [run(gap("?me and sta?ng"))] }] as unknown as PdfPageRuns[] };
    const out = withLettersFilled(m);
    // A run opens a sentence only after a run that ends one.
    expect(out.pages.map((p) => p.runs.map((r) => r.str))).toEqual([["information", "plain", "time ends.", " "], ["Time and stating"]]);
    // The passage reader and the page-text reader read the same file the same way, "tt" mend included.
    const words = [gap("The no?ce, informa?on and a?er."), "Give writen notice."];
    const runs = withLettersFilled({ pages: [{ page: 1, runs: words.map(run) }] as unknown as PdfPageRuns[] });
    const page = words.join(" ");
    expect(runs.pages[0].runs.map((r) => r.str).join(" ")).toBe(applyFills(page, planFills([page])).text);
    expect(runs.pages[0].runs[1].str).toBe("Give written notice.");
    // A file with no gaps is handed back as it came.
    const clean = { pages: [{ page: 1, runs: [run("plain")] }] as unknown as PdfPageRuns[] };
    expect(withLettersFilled(clean)).toBe(clean);
  });
});

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "UCLA", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Terms.pdf", normalized_display_name: "Terms.pdf", captured_by: "nikki.parker", storage_reference: "unused/Terms.pdf" }).returning().get().package_item_id;
  return { db, rfp_id, file };
}

function passage(db: Db, rfp_id: string, file: string, i: number, text: string, label: string | null = null, body_start = 0) {
  const passage_id = `${file}-p${i}`;
  db.insert(document_passages)
    .values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "paragraph", text, label, body_start, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.replace(/\s+/g, "").length })
    .run();
  return passage_id;
}

describe("D-310 lost letters in stored RFP words", () => {
  it("counts without writing, fills questions, passages, page texts and fields, and leaves unsure words", () => {
    const { db, rfp_id, file } = setup();
    const sqlite = rawClient(db);
    const text = gap("Sec?on 2.3 No?ce. The informa?on a?er zz?q.");
    const p0 = passage(db, rfp_id, file, 0, text, gap("Sec?on 2.3"), 11);
    const before = text.replace(/\s+/g, "").length;
    db.insert(document_reads).values({ package_item_id: file, rfp_id, status: "read", reader: "pdfjs-layout@2", source_chars: 70, passage_chars: 70, passage_count: 1 }).run();
    const q = db
      .insert(requirements)
      .values({ rfp_id, ordinal: 0, requirement_text: gap("No?ce. The informa?on a?er zz?q."), normalized_requirement: gap("no?ce the informa?on a?er zz?q"), category: "legal", kind: "question", source_reference_ids: [], passage_ids: [p0] })
      .returning()
      .get().requirement_id;
    const f = db.insert(extracted_fields).values({ rfp_id, field_name: "submission_method", extracted_value: gap("Wri?en no?ce"), normalized_value: null, human_value: gap("as typed no?ce"), confidence: 0.6, status: "found" }).returning().get().extracted_field_id;
    // No gap in this row, but the RFP shows them: its "writen" is mended too.
    const tt = db.insert(requirements).values({ rfp_id, ordinal: 1, requirement_text: "Give writen notice.", normalized_requirement: "give writen notice", category: "legal", kind: "question", source_reference_ids: [], passage_ids: [] }).returning().get().requirement_id;
    const page = gap("Page 3: No?ce. The informa?on.");
    const c = db.insert(document_chunks).values({ package_item_id: file, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 3", text: page, char_count: page.length }).returning().get().chunk_id;

    const plan = planLostLetters(sqlite);
    expect(planRows(plan)).toBe(5);
    expect(plan.rfps[0].unsure.get(gap("zz?q"))).toBe(3);
    expect(plan.rfps[0].filled.get(gap("informa?on"))).toEqual({ to: "information", n: 4 });
    // Counting wrote nothing.
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()!.requirement_text).toContain(G);

    expect(applyLostLetters(db, sqlite, plan, SYSTEM)).toEqual({ written: 5, skipped: 0 });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, tt)).get()).toMatchObject({ requirement_text: "Give written notice.", normalized_requirement: "give written notice" });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()).toMatchObject({
      requirement_text: gap("Notice. The information after zz?q."),
      normalized_requirement: gap("notice the information after zz?q"),
    });
    // The label's gap moves body_start by one; the body's gaps grow char_count and the read's counts.
    expect(db.select().from(document_passages).where(eq(document_passages.passage_id, p0)).get()).toMatchObject({ text: gap("Section 2.3 Notice. The information after zz?q."), body_start: 12, char_count: before + 4 });
    expect(db.select().from(document_reads).get()).toMatchObject({ source_chars: 74, passage_chars: 74 });
    expect(db.select().from(document_chunks).where(eq(document_chunks.chunk_id, c)).get()).toMatchObject({ text: "Page 3: Notice. The information.", char_count: page.length + 2 });
    // "Wri?en": "tt" fills it ("written").
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, f)).get()).toMatchObject({ extracted_value: "Written notice", human_value: gap("as typed no?ce") });
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, LOST_LETTERS_FILLED)).all();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ rfp_id, actor_type: "system", related_object_id: rfp_id });
    expect(events[0].metadata).toMatchObject({ requirements: 2, passages: 1, chunks: 1, fields: 1, left_unsure: 1 });

    // Again: only the unsure word is left, and nothing to write.
    expect(planRows(planLostLetters(sqlite))).toBe(0);
  });

  it("leaves a row a person changed since the count", () => {
    const { db, rfp_id, file } = setup();
    const sqlite = rawClient(db);
    const p0 = passage(db, rfp_id, file, 0, gap("Describe it a?er."));
    const q = db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: gap("Describe the so?ware."), normalized_requirement: gap("describe the so?ware"), category: "other", kind: "question", source_reference_ids: [], passage_ids: [p0] }).returning().get().requirement_id;
    const plan = planLostLetters(sqlite);
    db.update(requirements).set({ requirement_text: "Describe your software." }).where(eq(requirements.requirement_id, q)).run();
    expect(applyLostLetters(db, sqlite, plan, SYSTEM)).toEqual({ written: 1, skipped: 1 });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()!.requirement_text).toBe("Describe your software.");
    expect(db.select().from(document_passages).where(eq(document_passages.passage_id, p0)).get()!.text).toBe("Describe it after.");
  });
});
