import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, requirement_reads, requirements, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { listStates } from "./list-confirm";
import { unsureOf } from "./read-scope";
import { unsureGroups } from "./unsure-groups";

describe("unsureGroups: Start's groups add up to the unsure count", () => {
  it("groups split rows by the other read's kind, duty rows as instructions, and lists asking rows first", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Tolls", issuer_name: "An authority", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const file = db
      .insert(package_items)
      .values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "unused/RFP.pdf", document_type: "solicitation", version_status: "current", requirements_source: true })
      .returning()
      .get().package_item_id;
    db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 0, accounted: 0, unaccounted_ids: [], furniture_ids: [], by_kind: {}, disagreements: 0, complete: true }).run();
    let ordinal = 0;
    const row = (kind: "question" | "boilerplate", text: string, second_read_kind: "instruction" | "heading" | null) => {
      const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: "1", captured_by: "extract" }).returning().get().source_reference_id;
      return db.insert(requirements).values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind, mandatory_level: "mandatory", source_reference_ids: [ref], second_read_kind }).returning().get().requirement_id;
    };
    const a = row("question", "Proposals must be delivered by 2 PM.", "instruction");
    const b = row("question", "Describe your call center hours.", "instruction");
    const c = row("question", "Scope of Services", "heading");
    const d = row("boilerplate", "The Contractor must keep records for 3 years.", "instruction");
    row("question", "Provide three references.", null);
    const groups = unsureGroups(db, rfp_id);
    expect(groups).toEqual([
      { guess: "instruction", reason: "reads_differ", rowIds: [a, b], lessSureIds: [b] },
      { guess: "heading", reason: "reads_differ", rowIds: [c], lessSureIds: [] },
      { guess: "instruction", reason: "duty_words", rowIds: [d], lessSureIds: [] },
    ]);
    const unsure = listStates(db, rfp_id).reduce((n, s) => n + unsureOf(s), 0);
    expect(groups.reduce((n, g) => n + g.rowIds.length, 0)).toBe(unsure);
  });
});
