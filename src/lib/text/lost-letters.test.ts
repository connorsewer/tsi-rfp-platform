import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";
import { document_chunks, document_passages, document_reads, extracted_fields, package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { withLettersFilled } from "@/lib/ingest/passages/pdf";
import type { PdfPageRuns } from "@/lib/ingest/passages/pdf-layout";
import { applyFills, fillFile, fillGlyphs, fillLostLetters, glyphLetters, lostWords, planFills } from "./lost-letters";
import { lostLettersOf } from "@/lib/extract/requirements-view";
import { keysByItem, lostGlyphs } from "@/lib/ingest/text/pdf-lost-glyphs.mjs";
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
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

describe("D-311 lost letters read from the font", () => {
  /** Texts with "?" for each gap and the key of each, in order. */
  const t = (text: string, ...glyphs: string[]) => ({ text: gap(text), glyphs });

  it("learns each glyph from the file's sure words and fills every gap it drew, names too", () => {
    const items = [t("The informa?on in sec?on 4", "Arial#7", "Arial#7"), t("Signed by Ze?kon", "Arial#7")];
    const letters = glyphLetters(items, planFills(items.map((i) => i.text)));
    expect(letters).toEqual(new Map([["Arial#7", "ti"]]));
    expect(fillFile(items)).toEqual(["The information in section 4", "Signed by Zetikon"]);
  });

  it("trusts a glyph only on two agreeing words, or Calibri's own table once the file's words agree with it", () => {
    const one = [t("The informa?on", "Arial#7"), t("Signed by Ze?kon", "Arial#7")];
    expect(glyphLetters(one, planFills(one.map((i) => i.text))).size).toBe(0);
    expect(fillFile(one)[1]).toBe(gap("Signed by Ze?kon"));
    // Two words that read the same glyph two ways leave it to the word list.
    const split = [t("informa?on sec?on a?er so?ware", "Arial#7", "Arial#7", "Arial#7", "Arial#7")];
    expect(glyphLetters(split, planFills(split.map((i) => i.text))).size).toBe(0);
    // Calibri's table holds once one of its glyphs agrees with the file's words; a font the table doesn't name never does.
    const calibri = [t("The informa?on: Ha?ield and Ze?kon", "Calibri#415", "Calibri#415", "Calibri#332"), t("Ze?kon", "Calibri-Light#415")];
    expect(fillFile(calibri)).toEqual(["The information: Hatiield and Zeftkon", gap("Ze?kon")]);
    // A subset that numbers its glyphs another way, with no word to show it, is left to the word list.
    expect(fillFile([t("Rate 5?kg and Ze?kon", "Calibri#415", "Calibri#332")])).toEqual([gap("Rate 5?kg and Ze?kon")]);
    // The file's words outvote the table.
    const vote = [t("informa?on and sec?on, then Ze?kon", "Calibri#332", "Calibri#332", "Calibri#332")];
    expect(fillFile(vote)).toEqual(["information and section, then Zetikon"]);
  });

  it("keeps the words the glyphs filled as evidence for a word two fills would fit", () => {
    const items = [t("the informa?on, no?ce, applica?on and loca?on", "Calibri#415", "Calibri#415", "Calibri#415", "Calibri#415"), t("our sta?ng is good")];
    expect(fillFile(items)[1]).toBe("our stating is good");
    expect(fillFile(items.map((i) => ({ text: i.text })))[1]).toBe("our stating is good");
  });

  it("reads a long text with one gap in one pass", () => {
    const long = `${"a".repeat(100_000)} ${gap("informa?on")}`;
    const start = performance.now();
    expect(lostWords(long)).toEqual([gap("informa?on")]);
    expect(fillLostLetters(long).endsWith("information")).toBe(true);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("fills in the word's case, mends a doubled t, and leaves lone gaps", () => {
    const items = [t("INFORMA?ON. ?tle and Ze?kon, aten?on to ?", "F#1", "F#1", "F#1", "F#1", "F#1"), t("informa?on, sec?on", "F#1", "F#1")];
    expect(fillFile(items)).toEqual([`INFORMATION. Title and Zetikon, attention to ${G}`, "information, section"]);
    expect(fillGlyphs(gap("no keys: Ze?kon"), undefined, new Map([["F#1", "ti"]]))).toBe(gap("no keys: Ze?kon"));
  });

  it("lets the passage reader and the page-text reader fill the same file the same way", () => {
    const run = (str: string, glyphs?: string[]) => ({ str, x: 0, y: 0, w: 10, h: 10, font: "F", size: 10, bold: false, ...(glyphs ? { glyphs } : {}) }) as unknown as PdfPageRuns["runs"][number];
    const runs = [run(gap("The informa?on and sec?on"), ["F#1", "F#1"]), run(gap("for Ze?kon."), ["F#1"])];
    const out = withLettersFilled({ pages: [{ page: 1, runs }] as unknown as PdfPageRuns[] });
    expect(out.pages[0].runs.map((r) => r.str)).toEqual(["The information and section", "for Zetikon."]);
    expect(out.pages[0].runs.every((r) => !("glyphs" in r))).toBe(true);
    expect(fillFile([{ text: gap("The informa?on and sec?on for Ze?kon."), glyphs: ["F#1", "F#1", "F#1"] }])).toEqual(["The information and section for Zetikon."]);
  });

  it("matches each gap to the glyph the page's operators drew it with, or to none when the counts differ", () => {
    const glyph = (unicode: string, originalCharCode: number) => ({ unicode, originalCharCode });
    const page = { commonObjs: { get: (n: string) => ({ name: n === "g_f1" ? "ABCDEF+Calibri" : "Other" }) } };
    const items = [{ str: gap("informa?on") }, { str: "plain" }, { str: gap("a?er ?") }];
    // A form that sets its own font hands the page's font back when it ends.
    const ops = {
      fnArray: [OPS.setFont, OPS.paintFormXObjectBegin, OPS.setFont, OPS.paintFormXObjectEnd, OPS.showText, OPS.setFont, OPS.showSpacedText],
      argsArray: [["g_f1", 10], [], ["g_f2", 10], [], [[glyph("a", 97), glyph(G, 415)]], ["g_f2", 10], [[glyph(G, 332), -120, glyph(G, 9)]]],
    };
    const keys = lostGlyphs(page, items, ops);
    expect(keys).toEqual(["Calibri#415", "Other#332", "Other#9"]);
    expect(keysByItem(items, keys)).toEqual(new Map([[0, ["Calibri#415"]], [2, ["Other#332", "Other#9"]]]));
    expect(lostGlyphs(page, [{ str: gap("??") }], ops)).toBeNull();
    expect(lostGlyphs(page, [{ str: "none" }], ops)).toBeNull();
  });

  it("lists a file's words that still have a lost letter, each once, by page and place", () => {
    expect(lostWords(gap("? Ze?kon and sta?ng, Ze?kon"))).toEqual([gap("Ze?kon"), gap("sta?ng"), gap("Ze?kon")]);
    const { db, rfp_id, file } = setup();
    const at = (i: number, page: number, text: string) =>
      db.insert(document_passages).values({ passage_id: `p${i}`, package_item_id: file, rfp_id, ordinal: i, shape: "paragraph", text, label: null, body_start: 0, page, locator: `page ${page}`, anchor: [], style: {}, char_count: text.length }).run();
    at(0, 4, gap("sta?ng and Ha?ield"));
    at(1, 9, gap("E?ngham and sta?ng"));
    at(2, 9, "no gaps here");
    at(3, 2, gap("? a lone bullet"));
    for (let i = 0; i < 11; i++) at(10 + i, 12, gap(`W${String.fromCharCode(97 + i)}?xx`));
    const lost = lostLettersOf(db, [file]).get(file)!;
    expect(lost.words.slice(0, 3)).toEqual([
      { page: 4, word: gap("sta?ng") },
      { page: 4, word: gap("Ha?ield") },
      { page: 9, word: gap("E?ngham") },
    ]);
    expect(lost.words).toHaveLength(10);
    expect(lost.more).toBe(4);
    expect(lostLettersOf(db, ["other"]).size).toBe(0);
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
