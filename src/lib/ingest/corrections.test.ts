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
