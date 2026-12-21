import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, people, requirement_reads, requirements, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { changeRequirementKinds } from "@/lib/extract/edit";
import { askBuyer } from "./buyer-questions";
import { startUnsure } from "./start-unsure";
import { countNow, startCount } from "./tab-counts";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Tolls", issuer_name: "An authority", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = db
    .insert(package_items)
    .values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "unused/RFP.pdf", document_type: "solicitation", version_status: "current", requirements_source: true })
    .returning()
    .get().package_item_id;
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 0, accounted: 0, unaccounted_ids: [], furniture_ids: [], by_kind: {}, disagreements: 0, complete: true }).run();
  let ordinal = 0;
  const row = (text: string, second_read_kind: "instruction" | "heading" | null) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: "1", captured_by: "extract" }).returning().get().source_reference_id;
    return db.insert(requirements).values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [ref], second_read_kind }).returning().get().requirement_id;
  };
  const person = db.insert(people).values({ name: "Joana", email: "joana@example.test" }).returning().get();
  return { db, rfp_id, row, person };
}

describe("startCount: the one number for Lite Start (upload-to-draft P2b)", () => {
  it("is what Start lists: the unsure cards plus the buyer's questions drafted, and follows each change", () => {
    const { db, rfp_id, row, person } = setup();
    const a = row("Proposals must be delivered by 2 PM.", "instruction");
    row("Scope of Services", "heading");
    row("Describe your call center hours.", null);
    expect(startCount(db, rfp_id)).toEqual({ unsure: 2, gates: 0, buyer: 0, total: 2 });
    expect(startCount(db, rfp_id).unsure).toBe(startUnsure(db, rfp_id).total);

    // A person settles a row: the kept number moves with it.
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [a], kind: "instruction", actor_id: person.person_id }).ok).toBe(true);
    expect(startCount(db, rfp_id)).toEqual({ unsure: 1, gates: 0, buyer: 0, total: 1 });

    // A question for the buyer drafted counts until it is sent.
    expect(askBuyer(db, { rfp_id, text: "Is a bond required?", actor_id: "joana.neal" }).ok).toBe(true);
    expect(startCount(db, rfp_id)).toEqual({ unsure: 1, gates: 0, buyer: 1, total: 2 });
    expect(startCount(db, rfp_id)).toEqual(countNow(db, rfp_id));
  });

  it("is 0 on an RFP with nothing read", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Empty", issuer_name: "A buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    expect(startCount(db, rfp_id)).toEqual({ unsure: 0, gates: 0, buyer: 0, total: 0 });
  });

  it("is 0 on a closed RFP, so the tab, the title and Today agree there too", () => {
    const { db, rfp_id, row } = setup();
    row("Proposals must be delivered by 2 PM.", "instruction");
    expect(startCount(db, rfp_id).total).toBe(1);
    db.update(rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(startCount(db, rfp_id)).toEqual({ unsure: 0, gates: 0, buyer: 0, total: 0 });
  });

  it("takes the unsure sum a caller already has, and it equals the one it would read", () => {
    const { db, rfp_id, row } = setup();
    row("Proposals must be delivered by 2 PM.", "instruction");
    const read = countNow(db, rfp_id);
    expect(countNow(db, rfp_id, { unsure: read.unsure })).toEqual(read);
  });
});
