import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items, practice_rfps, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { reindexAll } from "@/lib/retrieve/fts";
import { activePractice, practiceProgress, startPractice } from "./practice";
import { hiddenPractice, practiceIds } from "./practice-scope";

function seeded() {
  const db = openDb(":memory:");
  db.insert(content_items)
    .values({
      title: "Encryption of personal information",
      content_type: "atomic_answer",
      content_text_or_reference: "TSI encrypts personal information in transit with TLS 1.2 or higher. Data at rest is encrypted with AES-256. Keys are rotated yearly.",
      content_hash: "h1",
      trust_status: "approved_trusted",
      origin: "responsive_export",
      origin_ref: "row 1",
    })
    .run();
  reindexAll(db);
  return db;
}

describe("practice RFP", () => {
  it("makes a bid at Triage for one person, with a draft built from the library's best match", () => {
    const db = seeded();
    const id = startPractice(db, "dani.smathers");
    expect(activePractice(db, "dani.smathers")).toBe(id);
    expect(activePractice(db, "nikki.parker")).toBeNull();
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()!;
    expect(rfp.lifecycle_state).toBe("decision_pending");
    expect(db.select().from(requirements).where(eq(requirements.rfp_id, id)).all()).toHaveLength(6);
    const drafts = db.select().from(response_items).where(eq(response_items.rfp_id, id)).all();
    expect(drafts.length).toBeGreaterThanOrEqual(1);
    expect(drafts.find((d) => d.response_text.startsWith("TSI encrypts"))?.response_text).toBe(
      "TSI encrypts personal information in transit with TLS 1.2 or higher. Data at rest is encrypted with AES-256.",
    );
    expect(practiceProgress(db, id)).toEqual({ decide: false, lead: false, approve: false, ask: false });
  });

  it("starting over retires the old one, which stays hidden from everyone, its maker too", () => {
    const db = seeded();
    const first = startPractice(db, "dani.smathers");
    const second = startPractice(db, "dani.smathers");
    expect(activePractice(db, "dani.smathers")).toBe(second);
    expect(db.select().from(practice_rfps).where(eq(practice_rfps.rfp_id, first)).get()?.retired_at).not.toBeNull();
    expect(practiceIds(db)).toEqual(new Set([first, second]));
    expect(hiddenPractice(db, ["dani.smathers"])).toEqual(new Set([first]));
    expect(hiddenPractice(db, ["nikki.parker"])).toEqual(new Set([first, second]));
    expect(hiddenPractice(db, null)).toEqual(new Set([first, second]));
  });

  it("ticks an act once it's done on the practice RFP", () => {
    const db = seeded();
    const id = startPractice(db, "a");
    db.update(rfp_opportunities).set({ rfp_lead_id: "a" }).where(eq(rfp_opportunities.rfp_id, id)).run();
    db.update(response_items).set({ status: "approved" }).where(eq(response_items.rfp_id, id)).run();
    expect(practiceProgress(db, id)).toMatchObject({ lead: true, approve: true, decide: false });
  });
});
