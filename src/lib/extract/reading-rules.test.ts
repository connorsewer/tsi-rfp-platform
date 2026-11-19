import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { applyReadingRules } from "./reading-rules";
import { decomposeRequirements } from "./requirements";
import { REMOVED_STATUS } from "./outline";
import { rereadRequirements } from "./reread";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

/** Code review MUST: Read again gives its new rows the same reading rules a first read does. */
const TEXT = ["Terms and Conditions", "- Definitions apply throughout.", "- This agreement is governed by state law.", "- Notices go by mail."].join("\n");

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Terms test", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "decision_pending" }).returning().get().rfp_id;
  db.insert(portal_checklists).values({ rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  const item = db
    .insert(package_items)
    .values({ rfp_id, source_type: "portal_download", original_filename: "Terms.docx", normalized_display_name: "Terms", captured_by: "tester", storage_reference: "unused", document_type: "terms" })
    .returning()
    .get();
  db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "paragraph", locator_value: "paragraph 1", text: TEXT, char_count: TEXT.length }).run();
  return { db, rfp_id };
}

/** Every passage named reads as boilerplate in both reads; P1 is the heading. */
const reads = (ids: string[]) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-036": (input: unknown) =>
        classified(
          (input as { passage_ids: string[] }).passage_ids
            .filter((id) => id === "P1" || ids.includes(id))
            .map((id) => passageClass(id, { kind: id === "P1" ? "heading" : "boilerplate", heading_level: id === "P1" ? 1 : null, parent: id === "P1" ? null : "P1", category: "legal", mandatory_level: "informational" })),
        ),
      "AI-TASK-037": (input: unknown) => ({ status: "ok", failure: null, result: { passages: (input as { passage_ids: string[] }).passage_ids.map((id) => ({ id, kind: id === "P1" ? "heading" : "boilerplate" })) } }),
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

const setAside = (db: Db, rfp_id: string) => db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().filter((r) => r.status === REMOVED_STATUS).length;

describe("applyReadingRules", () => {
  it("sets aside the same contract text after Read again, and the rows Read again adds too", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads(["P2", "P3"]), rfp_id, "c1");
    expect(applyReadingRules(db, { rfp_id, correlation_id: "c1" })).toEqual({ set_aside: 2, settled: 0, placed: 0 });

    // The same reading again: nothing comes back onto the list.
    await rereadRequirements(db, reads(["P2", "P3"]), rfp_id, "c2", "nikki.parker");
    expect(setAside(db, rfp_id)).toBe(2);

    // Read again finds one more clause: it is set aside like the others.
    await rereadRequirements(db, reads(["P2", "P3", "P4"]), rfp_id, "c3", "nikki.parker");
    expect(setAside(db, rfp_id)).toBe(3);
    expect(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().filter((r) => r.status !== REMOVED_STATUS && r.kind === "boilerplate")).toEqual([]);
  });
});
