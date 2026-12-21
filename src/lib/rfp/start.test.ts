import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, rfp_opportunities } from "@/lib/domain/schema";
import { rfpFrame } from "./frame";
import { answerLine, leadWithMove, markTally, readWords, startLead, startPage, type LeadFacts } from "./start";
import type { FileListState } from "@/lib/extract/list-confirm";
import type { AnswerMark } from "@/lib/write/answer-marks";

// D-531: Signet Lite's Start page. One lead per state, counts from their owners, and words that never claim more than Signet did.
const base: LeadFacts = { closed: null, takenBack: false, drafting: null, reading: null, refusal: null, files: 3, questions: 10, drafted: 10 };

describe("Start's lead", () => {
  it("has one state for each case, first that holds wins", () => {
    expect(startLead("r", { ...base, closed: "Won", takenBack: true }).state).toBe("closed");
    expect(startLead("r", { ...base, takenBack: true, drafting: "x" })).toMatchObject({ state: "taken_back", primary: { act: "put_back" }, second: { href: "/rfps/r/drafting/document" } });
    expect(startLead("r", { ...base, drafting: "Drafting 12 answers, 3 done" })).toMatchObject({ state: "running", line: "Drafting 12 answers, 3 done" });
    expect(startLead("r", { ...base, reading: "Reading fields", drafted: 0 })).toMatchObject({ state: "reading", primary: null });
    expect(startLead("r", { ...base, files: 0, drafted: 0 }).state).toBe("no_files");
    expect(startLead("r", { ...base, refusal: "Drafting starts after the pursue decision.", drafted: 0 })).toMatchObject({ state: "waiting_decision", primary: { href: "/rfps/r/decision" } });
    expect(startLead("r", base)).toMatchObject({ state: "ready", title: "The first draft is ready to read.", primary: { label: "Open the draft" } });
    expect(startLead("r", { ...base, drafted: 4 }).title).toBe("Part of the first draft is ready to read.");
    expect(startLead("r", { ...base, drafted: 0 }).state).toBe("not_drafted");
  });

  it("puts Put back first when the drafts were taken back, though answers are drafted", () => {
    expect(startLead("r", { ...base, takenBack: true }).state).toBe("taken_back");
  });

  it("never says the draft waits on the decision once answers are drafted", () => {
    expect(startLead("r", { ...base, refusal: "Drafting starts after the pursue decision.", drafted: 2 }).state).toBe("ready");
  });
});

describe("Start's file words", () => {
  const s = (more: Partial<FileListState>): FileListState =>
    ({ package_item_id: "f", name: "f", requirement_read_id: "x", read_at: "", complete: true, unread: 0, read_once: 0, scan_pending: [], pages_not_read: [], rows: 5, questions: 3, to_confirm: 0, text_open: 0, confirmed: null, earlier: null, ...more }) as FileListState;
  it("says read twice only when the second read reached every row", () => {
    expect(readWords(s({}), false)).toBe("Read twice, agrees");
    expect(readWords(s({ to_confirm: 1, text_open: 1 }), false)).toBe("Read twice, 2 rows unsure");
    expect(readWords(s({ read_once: 2 }), false)).toBe("Read once");
    expect(readWords(s({ complete: false }), false)).toBe("Read once");
    expect(readWords(undefined, true)).toBe("Reading");
    expect(readWords(undefined, false)).toBe("Not read for questions");
  });
});

describe("Start's answer line", () => {
  const marks = (list: AnswerMark[]) => new Map(list.map((m, i) => [`q${i}`, m] as const));
  it("uses the Draft page's mark words, leaves approved to its tile, and approved plus the parts add up", () => {
    const t = markTally(marks(["approved", "clean", "clean", "to_read", "question_changed", "proposed_change", "best_guess", "best_guess", "to_confirm", "not_drafted"]));
    const line = answerLine(t)!;
    expect(line).toBe("1 question is not drafted yet. Of those drafted, 2 are clean from the library, 2 are best guesses, 1 has a blank to confirm, 1 has a library answer to read, 1 has a change waiting and 1 has a changed question.");
    const parts = [...line.split(". ")[1].matchAll(/(\d+) (is|are|has|have)/g)].reduce((s, m) => s + Number(m[1]), 0);
    expect(parts + t.approved).toBe(9);
    expect(line).not.toMatch(/approved/);
  });
  it("leaves zero parts out, and says nothing with no questions", () => {
    expect(answerLine(markTally(marks(["clean", "clean"])))).toBe("Every question is drafted. 2 are clean from the library.");
    expect(answerLine(markTally(marks(["not_drafted"])))).toBe("The one question is not drafted yet.");
    expect(answerLine(markTally(marks([])))).toBeNull();
  });
});

describe("Start page", () => {
  it("lists the buyer's current files only, and asks for files when there are none", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "R", lifecycle_state: "drafting" }).returning().get().rfp_id;
    expect(startPage(db, rfpFrame(db, rfp_id)!).lead.state).toBe("no_files");
    const file = (name: string, more: Partial<typeof package_items.$inferInsert> = {}) =>
      db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t", storage_reference: name, ...more }).returning().get().package_item_id;
    const old = file("RFP v1.pdf");
    file("RFP v2.pdf", { supersedes_package_item_id: old, page_count: 64 });
    const page = startPage(db, rfpFrame(db, rfp_id)!);
    expect(page.files.map((f) => [f.name, f.pages, f.read])).toEqual([["RFP v2.pdf", 64, "Not read for questions"]]);
    expect(page.tiles.signoff).toBeNull();
    expect(page.tiles.decision.word).toBe("Not decided");
  });
});

describe("Start's Sign-off tile", () => {
  it("counts with the Sign-off page's own groups, so the tile and the page line agree", async () => {
    const { groupByExpert, askLine } = await import("@/lib/review/by-expert");
    const row = (id: string, person: string | null, status: string) => ({ id, status, answer: null, person: person ? { id: person, name: person, department: null, title: null, away_until: null } : null, due_at: null }) as never;
    const rows = [row("a", "xena", "awaiting_response"), row("b", "xena", "answered"), row("c", "neil", "awaiting_response"), row("d", null, "draft"), row("e", "neil", "withdrawn")];
    const groups = groupByExpert(rows, new Date("2026-11-16T12:00:00Z"));
    expect(askLine(groups)).toBe("4 asks to 2 people. 1 answered.");
    expect(groups.reduce((s, g) => s + g.asks, 0)).toBe(4);
  });
});

describe("D-636 Start leads with the person's next step", () => {
  const ready = startLead("r", { closed: null, takenBack: false, drafting: null, reading: null, refusal: null, files: 1, questions: 83, drafted: 1 });
  it("the next step the header names leads, and the page's own lead stays as the quiet second", () => {
    const lead = leadWithMove(ready, { title: "Did this go out?", href: "/rfps/r/submission#s-receipt", where: "Checklist" });
    expect(lead).toEqual({ state: "your_move", title: "Did this go out?", line: null, primary: { label: "Open Checklist", href: "/rfps/r/submission#s-receipt" }, second: { label: "Open the draft", href: "/rfps/r/drafting/document" } });
  });
  it("with no next step, or a closed RFP, the lead is the page's own", () => {
    expect(leadWithMove(ready, null)).toBe(ready);
    const closed = startLead("r", { closed: "Won", takenBack: false, drafting: null, reading: null, refusal: null, files: 1, questions: 1, drafted: 1 });
    expect(leadWithMove(closed, { title: "x", href: "/rfps/r/plan", where: null })).toBe(closed);
    const back = startLead("r", { closed: null, takenBack: true, drafting: null, reading: null, refusal: null, files: 1, questions: 1, drafted: 0 });
    expect(leadWithMove(back, { title: "x", href: "/rfps/r/plan", where: "Plan" })).toBe(back);
    const running = startLead("r", { closed: null, takenBack: false, drafting: "12 of 83", reading: null, refusal: null, files: 1, questions: 83, drafted: 12 });
    expect(leadWithMove(running, { title: "Did this go out?", href: "/today?act=x", where: null })).toMatchObject({ line: "12 of 83", primary: { label: "Open on Today" } });
  });
});
