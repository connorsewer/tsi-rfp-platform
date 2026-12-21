import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { readTaggedDocx } from "@/lib/export/upload";
import { answersWorkingCopy } from "@/lib/export/word";
import type { DocumentAnswer, DocumentNote, DocumentSection } from "./document";
import { outWith, scopeIds, sectionsOut, wordDeskOn, wordNotes } from "./word-out";

const answer = (requirement_id: string, notes: DocumentNote[] = []): DocumentAnswer => ({
  kind: "answer",
  requirement_id,
  file: "none",
  label: requirement_id,
  question: `Question ${requirement_id}`,
  answer_only: false,
  owner_name: null,
  mine: false,
  status: null,
  declined: null,
  held: null,
  held_words: false,
  held_list: false,
  lead_in: [],
  about: [],
  expert: null,
  item: { response_item_id: `r-${requirement_id}`, version: 1, text: "Words.", sourceSet: null, passages: {}, notes },
});
const section = (id: string | null, mine: boolean, answers: DocumentAnswer[]): DocumentSection => ({
  requirement_id: id,
  label: id,
  title: id ? `Section ${id}` : null,
  print: "contents",
  review: null,
  blocks: [...(id ? [{ kind: "heading" as const, requirement_id: `h-${id}`, level: 2, text: "Sub", print: "contents" as const }] : []), ...answers],
  total: answers.length,
  drafted: answers.length,
  mine,
});

const SECTIONS = [
  section(null, false, [answer("q0")]),
  section("3", true, [answer("q1", [{ tone: "blocked", label: "Blocked claim", phrase: "ISO 27001 certified", detail: "TSI doesn't hold ISO 27001." }]), answer("q2")]),
  section("5", false, [answer("q3")]),
];

describe("what goes out to Word", () => {
  it("takes whole sections that are mine, one section, or every question, in document order", () => {
    expect(scopeIds(SECTIONS, { kind: "mine" })).toEqual(["q1", "q2"]);
    expect(scopeIds(SECTIONS, { kind: "section", section: "5" })).toEqual(["q3"]);
    expect(scopeIds(SECTIONS, { kind: "section", section: "opening" })).toEqual(["q0"]);
    expect(scopeIds(SECTIONS, { kind: "all" })).toEqual(["q0", "q1", "q2", "q3"]);
  });

  it("turns each answer's margin notes into the lines of one comment", () => {
    expect([...wordNotes(SECTIONS)]).toEqual([["q1", ["Blocked claim: “ISO 27001 certified”. TSI doesn't hold ISO 27001."]]]);
  });

  it("is off unless WORD_DESK=on", () => {
    expect(wordDeskOn(undefined)).toBe(false);
    expect(wordDeskOn("on")).toBe(true);
  });
});

describe("out with a person", () => {
  function seed() {
    const db: Db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
    const event = (event_type: "export.word_downloaded" | "document_import.uploaded", actor_id: string, at: string, metadata: Record<string, unknown> = {}) =>
      recordEvent(db, { rfp_id: rfp.rfp_id, event_type, actor_type: "user", actor_id, correlation_id: `export-${rfp.rfp_id}`, event_at: at, metadata });
    return { db, rfp_id: rfp.rfp_id, event };
  }
  const NOW = new Date("2026-10-09T12:00:00Z");

  it("marks the answers a download took out, until that person brings a file back", () => {
    const { db, rfp_id, event } = seed();
    event("export.word_downloaded", "joana.neal", "2026-10-08T14:10:00Z", { out: true, requirement_ids: ["q1", "q2"] });
    event("export.word_downloaded", "neil.ortiz", "2026-10-08T15:00:00Z", { copy: "working" });
    const out = outWith(db, rfp_id, NOW);
    expect([...out.keys()]).toEqual(["q1", "q2"]);
    expect(out.get("q1")).toMatchObject({ actor_id: "joana.neal", name: "Joana Neal" });
    expect(sectionsOut(SECTIONS, out)).toEqual({ "3": out.get("q1") });

    event("document_import.uploaded", "neil.ortiz", "2026-10-09T09:00:00Z");
    expect(outWith(db, rfp_id, NOW).size).toBe(2);
    event("document_import.uploaded", "joana.neal", "2026-10-09T10:00:00Z");
    expect(outWith(db, rfp_id, NOW).size).toBe(0);
  });

  it("moves to whoever took the answers out last, and lapses after a week", () => {
    const { db, rfp_id, event } = seed();
    event("export.word_downloaded", "joana.neal", "2026-10-01T09:00:00Z", { out: true, requirement_ids: ["q1", "q3"] });
    event("export.word_downloaded", "neil.ortiz", "2026-10-08T09:00:00Z", { out: true, requirement_ids: ["q3"] });
    const out = outWith(db, rfp_id, NOW);
    expect([...out.keys()]).toEqual(["q3"]);
    expect(out.get("q3")?.actor_id).toBe("neil.ortiz");
  });
});

describe("margin notes as Word comments", () => {
  it("puts them on the question, outside the answer's box, so the words read back unchanged", async () => {
    const db: Db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "List your certifications.", normalized_requirement: "c", category: "security", source_label: "3.3" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "SOC 2 Type II. The platform is ISO 27001 certified." }).run();

    const copy = await answersWorkingCopy(db, rfp.rfp_id, { notes: new Map([[q.requirement_id, ["Can't be claimed: “ISO 27001 certified”."]]]) });
    expect(copy.requirement_ids).toEqual([q.requirement_id]);
    const zip = await JSZip.loadAsync(copy.buffer);
    expect(await zip.file("word/comments.xml")!.async("string")).toContain("ISO 27001 certified");
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml.indexOf("commentRangeStart")).toBeLessThan(xml.indexOf("<w:sdt>"));

    const { items } = await readTaggedDocx(copy.buffer);
    expect(items.map((i) => i.text)).toEqual(["SOC 2 Type II. The platform is ISO 27001 certified."]);
  });
});
