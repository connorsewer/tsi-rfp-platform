import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { correctPackageItem, corrections } from "./corrections";
import { runInventory } from "./inventory";
import { createStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Corrections test", issuer_name: "Issuer" }).returning().get();
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Pricing Form.pdf", normalized_display_name: "Pricing Form", captured_by: "tester", storage_reference: "unused" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, package_item_id: item.package_item_id };
}

const get = (db: ReturnType<typeof openDb>, id: string) => db.select().from(package_items).where(eq(package_items.package_item_id, id)).get()!;

describe("correctPackageItem", () => {
  it("sets the three fields and records only what changed", () => {
    const { db, rfp_id, package_item_id } = setup();
    const r = correctPackageItem(db, { rfp_id, package_item_id, actor_id: "nikki.parker", document_type: "questionnaire", version_status: "addendum", required_for_response: false });
    expect(r).toEqual({ ok: true, message: "Pricing Form.pdf corrected." });
    expect(get(db, package_item_id)).toMatchObject({ document_type: "questionnaire", version_status: "addendum", required_for_response: false });
    const [e] = db.select().from(workflow_events).all();
    expect(e).toMatchObject({ event_type: "package_item.corrected", actor_id: "nikki.parker", actor_type: "user", related_object_id: package_item_id });
    expect(e.metadata.changed).toEqual(["document_type", "version_status"]);
  });

  it("refuses an unknown type or version, another RFP's file, and a missing actor", () => {
    const { db, rfp_id, package_item_id } = setup();
    const base = { rfp_id, package_item_id, actor_id: "a.b", document_type: "questionnaire", version_status: "current", required_for_response: true };
    expect(correctPackageItem(db, { ...base, document_type: "poem" }).ok).toBe(false);
    expect(correctPackageItem(db, { ...base, version_status: "draft" }).ok).toBe(false);
    expect(correctPackageItem(db, { ...base, rfp_id: "other" }).ok).toBe(false);
    expect(correctPackageItem(db, { ...base, actor_id: "" }).ok).toBe(false);
    expect(db.select().from(workflow_events).all()).toHaveLength(0);
  });

  it("survives a re-run of the inventory: corrected fields stay, the rest follow the model", async () => {
    const { db, rfp_id, package_item_id } = setup();
    await runInventory(createStubGateway(), db, rfp_id, "c1");
    expect(get(db, package_item_id)).toMatchObject({ document_type: "pricing_form", version_status: "current", required_for_response: true });
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "attachment", version_status: "current", required_for_response: false });
    expect([...corrections(db, rfp_id).get(package_item_id)!.fields]).toEqual(["document_type", "required_for_response"]);
    await runInventory(createStubGateway(), db, rfp_id, "c2");
    expect(get(db, package_item_id)).toMatchObject({ document_type: "attachment", version_status: "current", required_for_response: false });
  });
});

describe("Let Signet decide (item 4 S1)", () => {
  it("puts the inventory's values back, leaves Read to Signet, and lets the next inventory type the file again", async () => {
    const { db, rfp_id, package_item_id } = setup();
    await runInventory(createStubGateway(), db, rfp_id, "c1");
    expect(get(db, package_item_id)).toMatchObject({ document_type: "pricing_form", required_for_response: true, requirements_source: null });
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "attachment", version_status: "current", required_for_response: false, requirements_source: true });
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "terms", version_status: "current", required_for_response: false });
    expect(corrections(db, rfp_id).get(package_item_id)!.fields.size).toBe(3);

    const r = correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "", version_status: "", required_for_response: false, to_signet: true });
    expect(r).toEqual({ ok: true, message: "Signet decides Pricing Form.pdf again." });
    expect(get(db, package_item_id)).toMatchObject({ document_type: "pricing_form", required_for_response: true, requirements_source: null });
    expect(corrections(db, rfp_id).get(package_item_id)!.fields.size).toBe(0);
    const handed = db.select().from(workflow_events).all().at(-1)!;
    expect(handed.metadata).toMatchObject({ to_signet: true });

    // The next inventory types it again: nothing a person set is kept.
    db.update(package_items).set({ document_type: "attachment" }).where(eq(package_items.package_item_id, package_item_id)).run();
    await runInventory(createStubGateway(), db, rfp_id, "c2");
    expect(get(db, package_item_id).document_type).toBe("pricing_form");

    // Asking again with nothing frozen changes nothing.
    expect(correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "", version_status: "", required_for_response: false, to_signet: true })).toEqual({ ok: true, message: "Signet already decides Pricing Form.pdf." });  });

  it("hands back a file whose fields were frozen without a change, and its Undo freezes them again", async () => {
    const { db, rfp_id, package_item_id } = setup();
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "terms", version_status: "current", required_for_response: true });
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "unknown", version_status: "current", required_for_response: true });
    const frozen = [...corrections(db, rfp_id).get(package_item_id)!.fields];
    expect(frozen).toContain("document_type");
    expect(correctPackageItem(db, { rfp_id, package_item_id, actor_id: "a.b", document_type: "", version_status: "", required_for_response: false, to_signet: true }).ok).toBe(true);
    expect(corrections(db, rfp_id).get(package_item_id)!.fields.size).toBe(0);
    const handed = db.select().from(workflow_events).all().at(-1)!;
    const { PACKAGE_REVERSERS } = await import("./package-undo");
    expect(PACKAGE_REVERSERS["package_item.corrected"](db, handed, { principal: { person_id: "p", actor_id: "a.b", role: "writer", via: "button", correlation_id: "u1" }, undoes_turn: "t1" })).toEqual({ ok: true });
    expect([...corrections(db, rfp_id).get(package_item_id)!.fields]).toEqual(frozen);
  });
});
