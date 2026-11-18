import { describe, expect, it, onTestFinished, vi } from "vitest";

/** D-521: the holds on drafting are off by default; these tests turn them back on. */
const holdsOn = () => {
  vi.stubEnv("LIST_HOLD", "on");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, draft_gate_exempt, package_items, requirement_reads, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { draftResponse } from "@/lib/draft/draft";
import { requirementsNeedingDraft } from "@/lib/draft/batch";
import { confirmList } from "./list-confirm";
import { draftHolds, heldByList, listHold } from "./list-gate";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University", lifecycle_state: "planning" }).returning().get().rfp_id;
  return { db, rfp_id };
}

/** A file read on passages, one question per passage. */
function readFile(db: Db, rfp_id: string, name: string, texts: string[]) {
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: NIKKI, storage_reference: `unused/${name}` }).returning().get().package_item_id;
  const rows = texts.map((text, i) => {
    const passage_id = `${file}-p${i}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "list_item", text, label: null, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.length }).run();
    return db.insert(requirements).values({ rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text, category: "experience", kind: "question", source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  });
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: texts.length, accounted: texts.length, complete: true }).run();
  return { file, rows };
}

// The hold refuses before anything reaches a model.
const noModel = new Proxy({}, { get: () => () => Promise.reject(new Error("no model call expected")) }) as unknown as AiGateway;

describe("Draft waits on a confirmed list (D-196)", () => {
  it("holds nothing while D-521's switch is at its default: every question read from a file may be drafted at once", () => {
    const { db, rfp_id } = setup();
    const a = readFile(db, rfp_id, "A.pdf", ["Describe your approach."]);
    expect(draftHolds(db, rfp_id)).toBe(false);
    expect(heldByList(db, rfp_id).size).toBe(0);
    expect(listHold(db, rfp_id, a.rows[0])).toBeNull();
    expect(requirementsNeedingDraft(db, rfp_id).map((r) => r.requirement_id)).toEqual(a.rows);
  });

  it("holds a file's questions until its list is confirmed, never a hand-added one", async () => {
    holdsOn(); // D-521: the hold, with its switch turned back
    const { db, rfp_id } = setup();
    const a = readFile(db, rfp_id, "A.pdf", ["Describe your approach."]);
    const b = readFile(db, rfp_id, "B.pdf", ["Name your tooling."]);
    const hand = db.insert(requirements).values({ rfp_id, ordinal: 9, requirement_text: "Added by hand.", normalized_requirement: "added by hand.", category: "experience", kind: "question", source_reference_ids: [] }).returning().get().requirement_id;

    expect(draftHolds(db, rfp_id)).toBe(true);
    expect(heldByList(db, rfp_id)).toEqual(new Map([[a.rows[0], "A.pdf"], [b.rows[0], "B.pdf"]]));
    expect(requirementsNeedingDraft(db, rfp_id).map((r) => r.requirement_id)).toEqual([hand]);
    expect(listHold(db, rfp_id, hand)).toBeNull();

    const drafted = await draftResponse(db, noModel, { rfp_id, requirement_id: a.rows[0], correlation_id: "c" });
    expect(drafted).toMatchObject({ status: "skipped" });
    expect(drafted.reason).toContain("the requirements list read from A.pdf is not confirmed");

    // Confirming one file frees its questions; the other's still wait.
    expect(confirmList(db, { rfp_id, package_item_id: a.file, actor_id: NIKKI }).ok).toBe(true);
    expect(listHold(db, rfp_id, a.rows[0])).toBeNull();
    expect(listHold(db, rfp_id, b.rows[0])).toContain("B.pdf");
    expect(requirementsNeedingDraft(db, rfp_id).map((r) => r.requirement_id).sort()).toEqual([a.rows[0], hand].sort());
  });

  it("still redrafts a question that has an answer, under a list not yet confirmed", async () => {
    const { db, rfp_id } = setup();
    const a = readFile(db, rfp_id, "A.pdf", ["Describe your approach."]);
    db.insert(response_items).values({ rfp_id, requirement_id: a.rows[0], response_text: "Our approach." }).run();
    // The hold lets it through to the model, which this test doesn't have.
    const redraft = await draftResponse(db, noModel, { rfp_id, requirement_id: a.rows[0], correlation_id: "c" }).then(
      (r) => r.reason ?? r.status,
      (e: Error) => e.message,
    );
    expect(redraft).not.toContain("is not confirmed");
  });

  it("leaves an RFP that was drafting when the hold arrived as it was", () => {
    const { db, rfp_id } = setup();
    const a = readFile(db, rfp_id, "A.pdf", ["Describe your approach."]);
    db.insert(draft_gate_exempt).values({ rfp_id, lifecycle_state: "drafting" }).run();
    expect(draftHolds(db, rfp_id)).toBe(false);
    expect(listHold(db, rfp_id, a.rows[0])).toBeNull();
    expect(requirementsNeedingDraft(db, rfp_id)).toHaveLength(1);
  });
});
