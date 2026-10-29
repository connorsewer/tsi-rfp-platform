import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { handleMissing, missingState, plainMissing, reopenMissing } from "./missing";
import { recordEvent } from "@/lib/domain/events";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Missing test", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

const inventory = (db: Db, rfp_id: string, suspected_missing: string[]) =>
  recordEvent(db, { correlation_id: "inv", rfp_id, event_type: "package.inventory_recorded", actor_type: "system", actor_id: "ingest.runInventory", metadata: { suspected_missing } });

describe("suspected missing: Handled (D-151)", () => {
  it("takes a handled item off the list, keeps who, when and the note, and Undo brings it back", () => {
    const { db, rfp_id } = setup();
    inventory(db, rfp_id, ["Appendix C pricing form", "Addendum 2"]);
    expect(missingState(db, rfp_id)).toEqual({ open: ["Appendix C pricing form", "Addendum 2"], handled: [] });

    expect(handleMissing(db, { rfp_id, item: "Addendum 2", note: "Buyer says there is no addendum 2.", actor_id: "nikki.parker" }).ok).toBe(true);
    const after = missingState(db, rfp_id);
    expect(after.open).toEqual(["Appendix C pricing form"]);
    expect(after.handled).toMatchObject([{ item: "Addendum 2", by: "nikki.parker", note: "Buyer says there is no addendum 2." }]);

    expect(reopenMissing(db, { rfp_id, item: "Addendum 2", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(missingState(db, rfp_id)).toEqual({ open: ["Appendix C pricing form", "Addendum 2"], handled: [] });
    // Both acts stay on the record.
    const types = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().map((e) => e.event_type);
    expect(types).toEqual(["package.inventory_recorded", "package.missing_handled", "package.missing_reopened"]);
  });

  it("a new inventory does not bring back an item handled under the same words", () => {
    const { db, rfp_id } = setup();
    inventory(db, rfp_id, ["Addendum 2"]);
    handleMissing(db, { rfp_id, item: "Addendum 2", actor_id: "nikki.parker" });
    inventory(db, rfp_id, ["  addendum   2 ", "Form W-9"]);
    const state = missingState(db, rfp_id);
    expect(state.open).toEqual(["Form W-9"]);
    expect(state.handled.map((h) => h.item)).toEqual(["  addendum   2 "]);
    expect(state.handled[0].note).toBeNull();
  });

  it("needs a person and an open RFP", () => {
    const { db, rfp_id } = setup();
    expect(handleMissing(db, { rfp_id, item: "Addendum 2", actor_id: " " }).ok).toBe(false);
    expect(handleMissing(db, { rfp_id, item: " ", actor_id: "nikki.parker" }).ok).toBe(false);
    db.update(rfp_opportunities).set({ lifecycle_state: "won_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(handleMissing(db, { rfp_id, item: "Addendum 2", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("plainMissing", () => {
  it("says the usual kinds in fixed words and leaves a named document as the reader wrote it", () => {
    expect(plainMissing("Capture completeness is partial for all listed files")?.line).toBe("Some files may not have been read in full.");
    expect(plainMissing("Pricing workbook (Attachment B)")?.line).toBe("No pricing form came with the RFP.");
    expect(plainMissing("Any Q&A responses")?.line).toBe("The buyer's answers to questions are not in the files.");
    expect(plainMissing("Addendum 2")?.look).toMatch(/portal/);
    expect(plainMissing("Attachment C: Insurance certificate")).toBeNull();
  });
});

describe("suspected missing: one row per line", () => {
  it("names a numbered addendum, and shows items that read the same once", () => {
    expect(plainMissing("Addendum No. 2 referenced on page 4 but not included")?.line).toBe("Addendum 2 is not in the files.");
    expect(plainMissing("Addenda may have been issued")?.line).toBe("An addendum may exist that is not in the files.");
    expect(plainMissing("Addenda 1 and 2 are referenced but not attached")?.line).toBe("Addenda 1 and 2 are not in the files.");
    expect(plainMissing("Addenda 1-3 not in the package")?.line).toBe("Addenda 1, 2 and 3 are not in the files.");
    expect(plainMissing("Addendum 2 through 4")?.line).toBe("Addenda 2, 3 and 4 are not in the files.");
    expect(plainMissing("Addendum 1 to 2027-ITN-0008-AK referenced but not included")?.line).toBe("Addendum 1 is not in the files.");
    expect(plainMissing("Addendum 1, 2027 RFP for billing")?.line).toBe("Addendum 1 is not in the files.");

    const { db, rfp_id } = setup();
    inventory(db, rfp_id, ["Addendum #2 not in package", "Addendum 2 referenced but missing", "Addendum 3", "Any addenda issued after posting", "Possible addenda not included"]);
    expect(missingState(db, rfp_id).open).toEqual(["Addendum #2 not in package", "Addendum 3", "Any addenda issued after posting"]);
  });

  it("handling one of the words behind a row handles the row, and reopening brings it back", () => {
    const { db, rfp_id } = setup();
    inventory(db, rfp_id, ["Addendum 2 not in package", "Addendum No. 2"]);
    handleMissing(db, { rfp_id, item: "Addendum 2 not in package", actor_id: "nikki.parker" });
    expect(missingState(db, rfp_id)).toMatchObject({ open: [], handled: [{ item: "Addendum 2 not in package" }] });
    reopenMissing(db, { rfp_id, item: "Addendum 2 not in package", actor_id: "nikki.parker" });
    expect(missingState(db, rfp_id).open).toEqual(["Addendum 2 not in package"]);
  });
});
