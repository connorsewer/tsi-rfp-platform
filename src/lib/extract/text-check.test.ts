import { describe, expect, it, onTestFinished, vi } from "vitest";

/** D-521: the holds on drafting are off by default; these tests turn them back on. */
const holdsOn = () => {
  vi.stubEnv("LIST_HOLD", "on");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, draft_gate_exempt, source_references, package_items, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { eq } from "drizzle-orm";
import { confirmList, confirmRefusal, listStates } from "./list-confirm";
import { heldByList, listHold } from "./list-gate";
import { confirmWords, textOpenRows } from "./text-check";
import { splitRow } from "./edit";
import { fileOfRows } from "./list-confirm";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "planning" }).returning().get().rfp_id;
  return { db, rfp_id };
}

/** A file read on passages, one question per passage; `scanned` says which passages came off a scanned page. */
function readFile(db: Db, rfp_id: string, name: string, texts: Array<{ text: string; scanned: boolean }>) {
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: NIKKI, storage_reference: `unused/${name}` }).returning().get().package_item_id;
  const rows = texts.map((t, i) => {
    const passage_id = `${file}-p${i}`;
    db.insert(document_passages)
      .values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "list_item", text: t.text, label: null, page: 1, locator: "page 1", anchor: [], style: t.scanned ? { ocr: { source: "picture", confidence: 91, doubtful: [], digit_tokens: 1 } } : {}, char_count: t.text.length })
      .run();
    return db.insert(requirements).values({ rfp_id, ordinal: i, requirement_text: t.text, normalized_requirement: t.text, category: "experience", kind: "question", source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  });
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: texts.length, accounted: texts.length, complete: true }).run();
  return { file, rows };
}

const scanFile = (db: Db, rfp_id: string) => readFile(db, rfp_id, "Scan.pdf", [{ text: "Price: $10,000.", scanned: true }, { text: "Describe your approach.", scanned: true }, { text: "A typed line.", scanned: false }]);

describe("checking the words of rows read from a scan (parsing step 4)", () => {
  it("lists the rows read from a scanned page that nobody has checked, and no others", () => {
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    const text = readFile(db, rfp_id, "Typed.pdf", [{ text: "Typed.", scanned: false }]);
    expect([...textOpenRows(db, rfp_id).keys()].sort()).toEqual([f.rows[0], f.rows[1]].sort());
    expect(textOpenRows(db, rfp_id).get(f.rows[0])).toBe(f.file);
    expect(textOpenRows(db, rfp_id).has(text.rows[0])).toBe(false);
    expect(listStates(db, rfp_id).find((s) => s.package_item_id === f.file)!.text_open).toBe(2);
  });

  it("is cleared by a person's check, one event each, and a check of nothing says so", () => {
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    const r = confirmWords(db, { rfp_id, requirement_ids: [f.rows[0], f.rows[2]], actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, confirmed: 1 });
    expect([...textOpenRows(db, rfp_id).keys()]).toEqual([f.rows[1]]);
    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.text_confirmed")).get()!;
    expect(event).toMatchObject({ actor_type: "user", actor_id: NIKKI, related_object_id: f.rows[0] });
    expect(event.metadata).toMatchObject({ requirement_id: f.rows[0], passage_ids: [`${f.file}-p0`] });
    expect(confirmWords(db, { rfp_id, requirement_ids: [f.rows[0]], actor_id: NIKKI })).toMatchObject({ ok: false });
  });

  it("holds the file's list until every row's words are checked", () => {
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    const state = () => listStates(db, rfp_id).find((s) => s.package_item_id === f.file);
    expect(confirmRefusal(state())!.message).toBe("The list was not confirmed: the words of 2 rows have not been checked against the scan. Check the words of each against the page, then confirm.");
    expect(confirmList(db, { rfp_id, package_item_id: f.file, actor_id: NIKKI })).toMatchObject({ ok: false });
    confirmWords(db, { rfp_id, requirement_ids: [f.rows[0]], actor_id: NIKKI });
    expect(confirmRefusal(state())!.message).toContain("the words of 1 row have not been checked against the scan");
    confirmWords(db, { rfp_id, requirement_ids: [f.rows[1]], actor_id: NIKKI });
    expect(confirmRefusal(state())).toBeNull();
    expect(confirmList(db, { rfp_id, package_item_id: f.file, actor_id: NIKKI })).toMatchObject({ ok: true });
  });

  it("counts a person's own correction of the words, but not a change of kind, nor Ask's, nor an undone one", () => {
    const { db, rfp_id } = setup();
    const f = readFile(db, rfp_id, "Scan.pdf", [{ text: "a", scanned: true }, { text: "b", scanned: true }, { text: "c", scanned: true }, { text: "d", scanned: true }]);
    const edit = (id: string, changed: string[], extra: { via?: "ask" | "button" } = {}) =>
      recordEvent(db, { rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: NIKKI, correlation_id: `e-${id}-${changed.join()}`, related_object_type: "requirement", related_object_id: id, metadata: { changed }, ...extra });
    edit(f.rows[0], ["requirement_text"]);
    edit(f.rows[1], ["kind"]);
    edit(f.rows[2], ["requirement_text"], { via: "ask" });
    const undone = edit(f.rows[3], ["requirement_text"]);
    recordEvent(db, { rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: NIKKI, correlation_id: "undo", related_object_type: "requirement", related_object_id: f.rows[3], metadata: { changed: ["requirement_text"], reverses: undone.event_id } });
    expect([...textOpenRows(db, rfp_id).keys()].sort()).toEqual([f.rows[1], f.rows[2], f.rows[3]].sort());
  });

  it("is never cleared by a check that was not a person's", () => {
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    for (const via of ["ask", "routine", "mcp"] as const)
      recordEvent(db, { rfp_id, event_type: "requirement.text_confirmed", actor_type: "user", actor_id: NIKKI, correlation_id: via, related_object_type: "requirement", related_object_id: f.rows[0], metadata: { requirement_id: f.rows[0], passage_ids: [`${f.file}-p0`] }, via });
    recordEvent(db, { rfp_id, event_type: "requirement.text_confirmed", actor_type: "system", actor_id: "agent", correlation_id: "sys", related_object_type: "requirement", related_object_id: f.rows[0], metadata: { requirement_id: f.rows[0], passage_ids: [`${f.file}-p0`] } });
    expect(textOpenRows(db, rfp_id).has(f.rows[0])).toBe(true);
  });

  it("holds for the same words after the file is read again and its rows are new rows over the same passages", () => {
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    confirmWords(db, { rfp_id, requirement_ids: [f.rows[0]], actor_id: NIKKI });
    const again = db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "Price: $10,000.", normalized_requirement: "price: $10,000.", category: "experience", kind: "question", source_reference_ids: [], passage_ids: [`${f.file}-p0`] }).returning().get().requirement_id;
    db.update(requirements).set({ status: "removed" as never }).where(eq(requirements.requirement_id, f.rows[0])).run();
    expect(textOpenRows(db, rfp_id).has(again)).toBe(false);
  });
});

describe("Draft waits on a scan's words", () => {
  it("holds a question from a scanned page on every RFP, with the words of the refusal that fit", () => {
    holdsOn(); // D-521: the hold, with its switch turned back
    const { db, rfp_id } = setup();
    const f = scanFile(db, rfp_id);
    // A held RFP: the list isn't confirmed, so the list's own words.
    expect(listHold(db, rfp_id, f.rows[0])).toContain("the requirements list read from Scan.pdf is not confirmed");
    // An RFP that was drafting before the hold: no list confirm to wait on, so the check itself holds.
    db.insert(draft_gate_exempt).values({ rfp_id, lifecycle_state: "drafting" }).run();
    expect(listHold(db, rfp_id, f.rows[0])).toBe("Nothing was drafted: the words read from Scan.pdf have not been checked against the scan. Check them against the page on Requirements.");
    expect(listHold(db, rfp_id, f.rows[2])).toBeNull();
    expect([...heldByList(db, rfp_id).keys()].sort()).toEqual([f.rows[0], f.rows[1]].sort());
    confirmWords(db, { rfp_id, requirement_ids: [f.rows[0], f.rows[1]], actor_id: NIKKI });
    expect(listHold(db, rfp_id, f.rows[0])).toBeNull();
    expect(heldByList(db, rfp_id).size).toBe(0);
  });

  it("keeps both rows of a split open, since a split cuts the scan's words without checking them (D-262)", () => {
    const { db, rfp_id } = setup();
    const f = readFile(db, rfp_id, "Scan.pdf", [{ text: "Submit three copies. Describe your approach.", scanned: true }]);
    const r = splitRow(db, { rfp_id, requirement_id: f.rows[0], second_starts: "Describe", first_kind: "instruction", second_kind: "question", actor_id: NIKKI });
    expect(r.ok).toBe(true);
    const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
    expect(all).toHaveLength(2);
    expect([...textOpenRows(db, rfp_id).keys()].sort()).toEqual(all.map((x) => x.requirement_id).sort());
  });

  it("finds a row's file by its citations when its passage is gone from the file's current read", () => {
    const { db, rfp_id } = setup();
    const f = readFile(db, rfp_id, "Typed.pdf", [{ text: "Typed.", scanned: false }]);
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: f.file, locator_type: "page", locator_value: "page 1", evidence_text: "Typed.", captured_by: NIKKI }).returning().get();
    db.update(requirements).set({ passage_ids: ["a-passage-the-new-read-cut-differently"], source_reference_ids: [ref.source_reference_id] }).where(eq(requirements.requirement_id, f.rows[0])).run();
    expect(fileOfRows(db, rfp_id).get(f.rows[0])).toBe(f.file);
  });
});
