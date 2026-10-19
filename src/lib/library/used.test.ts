import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { reindexAll } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { sortRows } from "./facets";
import { loadLibraryRows } from "./load";
import { reviewQueue, reviewQueueCount } from "./review-queue";
import { importShipped, type ShippedPiece } from "./shipped";
import { sentSince, usedOf, usedWords } from "./used";

const LICENSES =
  "TSI maintains collection agency licenses and registrations in every state that requires them, tracked by a dedicated licensing team that renews each one before it lapses and reports status to compliance every month.";
const SECURITY =
  "Client data is encrypted at rest and in transit, access is granted by role and reviewed every quarter, and the security team monitors the environment around the clock with alerts routed to an on call analyst.";

function entry(db: Db, title: string, body: string, usage: number | null, lastUsed: string | null = null) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", origin_ref: `R-${title}`, usage_count: usage, last_used_at: lastUsed, metadata: { responsive_updated: "2026-03-01" } })
    .returning()
    .get();
}

function piece(bid: string, answer: string, shipped_on: string): ShippedPiece {
  return { bid_key: `Government/${bid}`, buyer: bid, entity: "TSI", line_of_business: null, shipped_on, kind: "question", question: `Q for ${bid}`, section: "", answer, file: `${bid}/Final/TSI Response.docx`, ordinal: 1 };
}

/** An RFP in the app, its answers citing `sources` at `status`. */
function rfp(db: Db, name: string, state: string, due: string, sources: string[], status: "approved" | "drafted" = "approved") {
  const r = db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: name, lifecycle_state: state as typeof S.rfp_opportunities.$inferInsert.lifecycle_state, submission_deadline: due }).returning().get();
  // Two answers citing the same entry: one bid still counts once.
  for (const text of ["Licensing?", "Licenses again?"]) {
    const req = db.insert(S.requirements).values({ rfp_id: r.rfp_id, requirement_text: text, normalized_requirement: text, category: "other" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: r.rfp_id, requirement_id: req.requirement_id, response_text: "Yes.", status, source_content_item_ids: sources }).run();
  }
  return r;
}

describe("Used (D-256)", () => {
  it("adds each bid sent since July to Responsive's count, and says where each part came from", () => {
    const u = usedOf({ usage_count: 58, last_used_at: "2026-05-10T00:00:00Z" }, { bids: 3, last: "2026-09-15" });
    expect(u).toEqual({ total: 61, responsive: 58, sent: 3, last: "2026-09-15" });
    expect(usedWords(u, "responsive_export")).toBe("61 times (58 in Responsive, 3 bids sent since July)");
    expect(usedWords(usedOf({ usage_count: null, last_used_at: null }, { bids: 1, last: "2026-09-15" }), "uploaded")).toBe("1 time (1 bid sent since July)");
    expect(usedWords(usedOf({ usage_count: 1200, last_used_at: null }, undefined), "responsive_export")).toBe("1,200 times in Responsive");
    expect(usedWords(usedOf({ usage_count: 0, last_used_at: null }, undefined), "responsive_export")).toBeNull();
    // Responsive's date stands when it is the later one.
    expect(usedOf({ usage_count: 2, last_used_at: "2026-06-20T00:00:00Z" }, { bids: 1, last: "2026-06-01" }).last).toBe("2026-06-20T00:00:00Z");
  });

  it("counts bids sent from Signet and added proposals after July once each, never an unsent RFP or an unapproved answer", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES, 58, "2026-05-10T00:00:00Z");
    const sec = entry(db, "Security", SECURITY, 59, "2026-05-01T00:00:00Z");
    // Before July: Responsive already counted it.
    importShipped(db, [piece("Springfield Water", LICENSES, "2026-05-01")]);
    // After July: an added proposal and an RFP sent from Signet.
    importShipped(db, [piece("City of Aurora", LICENSES, "2026-08-01")]);
    rfp(db, "Denver Health", "submitted", "2026-09-15", [lic.content_item_id]);
    // Not counted: an RFP still being drafted, an answer nobody approved.
    rfp(db, "Still drafting", "drafting", "2026-10-30", [lic.content_item_id]);
    rfp(db, "Unapproved", "submitted", "2026-09-20", [lic.content_item_id], "drafted");

    expect(sentSince(db).get(lic.content_item_id)).toEqual({ bids: 2, last: "2026-09-15" });
    expect(sentSince(db).has(sec.content_item_id)).toBe(false);

    // The list, its Most used sort and Last used all read the one number.
    const rows = loadLibraryRows(db);
    const row = rows.find((r) => r.id === lic.content_item_id)!;
    expect(row.used).toBe(60);
    expect(row.lastUsed).toBe("2026-09-15");
    expect(sortRows(rows, "used").map((r) => r.title)).toEqual(["Licenses", "Security"]);
    expect(sortRows(rows, "recent").map((r) => r.title)).toEqual(["Licenses", "Security"]);

    // Drafting's ranking reads it too.
    reindexAll(db);
    const hit = searchContent(db, { query: "licenses registrations state", limit: 5 }).find((h) => h.content_item_id === lic.content_item_id)!;
    expect(hit.usage_count).toBe(60);
  });

  it("counts a bid sent from Signet and then added as a proposal once", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES, 58);
    rfp(db, "Denver Health", "submitted", "2026-09-15", [lic.content_item_id]);
    // The same buyer within 120 days: matchBid takes it for the Signet bid.
    importShipped(db, [piece("Denver Health", LICENSES, "2026-09-20")]);
    expect(sentSince(db).get(lic.content_item_id)).toEqual({ bids: 1, last: "2026-09-20" });
    expect(usedOf(lic, sentSince(db).get(lic.content_item_id)).total).toBe(59);
  });

  it("clears No recorded use once an entry goes out in a bid", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES, 0);
    expect(loadLibraryRows(db)[0].cleanup).toContain("never_used");
    rfp(db, "Denver Health", "submitted", "2026-09-15", [lic.content_item_id]);
    expect(loadLibraryRows(db)[0].cleanup).not.toContain("never_used");
  });

  it("gives the To review badge the queue's own count", () => {
    const db = openDb(":memory:");
    entry(db, "Licenses", LICENSES, 3);
    entry(db, "Security", SECURITY, 1);
    const rows = loadLibraryRows(db);
    expect(reviewQueueCount(rows)).toBe(reviewQueue(db, "all", rows).counts.all);
    expect(reviewQueueCount(rows)).toBe(2);
  });
});
