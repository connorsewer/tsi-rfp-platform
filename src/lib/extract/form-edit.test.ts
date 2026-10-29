import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, required_artifacts, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { editForm, unmergeForm } from "./form-edit";
import { preMerges } from "./required-forms";
import { requiredFormsView } from "./required-forms-view";
import { decomposeRequirements } from "./requirements";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Forms", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" }).returning().get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: NIKKI }).run();
  const add = (name: string, extra: Partial<typeof required_artifacts.$inferInsert> = {}) => db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name, ...extra }).returning().get();
  const row = (id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get()!;
  return { db, rfp_id: rfp.rfp_id, add, row };
}

const events = (db: Db, type: string) => db.select().from(workflow_events).all().filter((e) => e.event_type === type);

describe("editForm (D-210)", () => {
  it("renames a form, makes it due only if, and no later sort changes it back", () => {
    const { db, rfp_id, add, row } = setup();
    const a = add("Bid bond", { kind: "form", timing: "with_bid", sorted_ai_run_id: "run-1" });
    expect(editForm(db, { rfp_id, required_artifact_id: a.required_artifact_id, name: " Bid  bond (5%) ", timing: "only_if", condition: "if bidding over $1M.", actor_id: NIKKI })).toEqual({ ok: true, message: "Bid bond (5%) saved." });
    expect(row(a.required_artifact_id)).toMatchObject({ name: "Bid bond (5%)", timing: "only_if", condition: "if bidding over $1M", kind: "form", sorted_ai_run_id: null });
    const [e] = events(db, "required_artifact.edited");
    expect(e).toMatchObject({ actor_id: NIKKI, related_object_id: a.required_artifact_id, previous_state: "with_bid", new_state: "only_if" });
    expect(e.metadata).toMatchObject({ artifact: "Bid bond", renamed_to: "Bid bond (5%)", changed: ["name", "timing", "condition"] });

    // Any other timing drops the case; null keeps what it has.
    editForm(db, { rfp_id, required_artifact_id: a.required_artifact_id, name: null, timing: "on_award", condition: null, actor_id: NIKKI });
    expect(row(a.required_artifact_id)).toMatchObject({ name: "Bid bond (5%)", timing: "on_award", condition: null });
  });

  it("refuses only if with no case, a name on the list already, a blank name, and no person", () => {
    const { db, rfp_id, add } = setup();
    const a = add("Bid bond", { kind: "form", timing: "with_bid" });
    add("Signed addenda", { kind: "form", timing: "with_bid" });
    const id = a.required_artifact_id;
    expect(editForm(db, { rfp_id, required_artifact_id: id, timing: "only_if", condition: " ", actor_id: NIKKI }).message).toMatch(/Say when/);
    expect(editForm(db, { rfp_id, required_artifact_id: id, name: "signed addenda", actor_id: NIKKI }).message).toMatch(/on the list already/);
    expect(editForm(db, { rfp_id, required_artifact_id: id, name: "  ", actor_id: NIKKI }).ok).toBe(false);
    expect(editForm(db, { rfp_id, required_artifact_id: id, name: "Bond", actor_id: "" }).ok).toBe(false);
    expect(editForm(db, { rfp_id: "other", required_artifact_id: id, name: "Bond", actor_id: NIKKI }).ok).toBe(false);
    expect(editForm(db, { rfp_id, required_artifact_id: id, name: "Bid bond", actor_id: NIKKI })).toEqual({ ok: true, message: "Nothing changed." });
    expect(events(db, "required_artifact.edited")).toHaveLength(0);
  });

  it("gives a form not sorted yet its timing, as a form", () => {
    const { db, rfp_id, add, row } = setup();
    const a = add("Vendor registration");
    editForm(db, { rfp_id, required_artifact_id: a.required_artifact_id, timing: "on_award", actor_id: NIKKI });
    expect(row(a.required_artifact_id)).toMatchObject({ kind: "form", timing: "on_award" });
  });

  it("keeps Read again from adding back a renamed form's old name", async () => {
    const { db, rfp_id } = setup();
    const item = db
      .insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
      .returning()
      .get();
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "3.1 Describe your approach.", char_count: 27 }).run();
    const read = () => createExtractStubGateway({ outputs: { "AI-TASK-036": classified([passageClass("P1")], [{ name: "Signed cover letter", passages: ["P1"] }]) } });
    await decomposeRequirements(db, read(), rfp_id, "c1");
    const [a] = db.select().from(required_artifacts).all();
    editForm(db, { rfp_id, required_artifact_id: a.required_artifact_id, name: "Cover letter, signed by an officer", actor_id: NIKKI });
    expect((await decomposeRequirements(db, read(), rfp_id, "c2")).artifacts_written).toBe(0);
    expect(db.select().from(required_artifacts).all().map((r) => r.name)).toEqual(["Cover letter, signed by an officer"]);
  });
});

describe("unmergeForm (D-210)", () => {
  it("lists a repeat the sort folded in on its own, sorted, so the next sort doesn't fold it again", () => {
    const { db, rfp_id, add, row } = setup();
    const keep = add("Certificate of insurance", { kind: "document", timing: "on_award", sorted_ai_run_id: "run-1" });
    const drop = add("Insurance certificate", { merged_into: keep.required_artifact_id });
    expect(requiredFormsView(db, rfp_id).lists[0].groups[0].forms[0].merged).toEqual([{ id: drop.required_artifact_id, name: "Insurance certificate" }]);

    expect(unmergeForm(db, { rfp_id, required_artifact_id: drop.required_artifact_id, actor_id: NIKKI })).toEqual({ ok: true, message: "Insurance certificate is its own row on the list now." });
    expect(row(drop.required_artifact_id)).toMatchObject({ merged_into: null, kind: "document", timing: "on_award", sorted_ai_run_id: null });
    expect(preMerges(db.select().from(required_artifacts).all())).toEqual([]);
    expect(events(db, "required_artifact.unmerged")[0].metadata).toMatchObject({ artifact: "Insurance certificate", kept: "Certificate of insurance", merged_into: keep.required_artifact_id });
    expect(requiredFormsView(db, rfp_id).count).toBe(2);

    expect(unmergeForm(db, { rfp_id, required_artifact_id: drop.required_artifact_id, actor_id: NIKKI }).message).toMatch(/already its own row/);
    expect(unmergeForm(db, { rfp_id, required_artifact_id: keep.required_artifact_id, actor_id: "" }).ok).toBe(false);
  });
});
