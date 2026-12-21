import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { undoBulkChange } from "./bulk";
import { idsNamedIn, retireListed, retireReview } from "./retire-rule";

/** A fixed day, so the year-old line does not move under the tests. */
const NOW = new Date("2026-11-18T12:00:00Z");
const BODY = "TSI keeps a licensing team that renews every state license before it lapses and reports to compliance each month.";

function entry(db: Db, title: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: BODY, content_hash: `h-${title}`, origin: "responsive_export", metadata: { created_date: "2024-05-01" }, ...extra })
    .returning()
    .get().content_item_id;
}

function draftCites(db: Db, item: string, lifecycle_state: "drafting" | "won_closed" = "drafting") {
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "PECO", issuer_name: "PECO", lifecycle_state }).returning().get().rfp_id;
  const requirement_id = db.insert(S.requirements).values({ rfp_id, requirement_text: "Licenses?", normalized_requirement: "licenses", category: "compliance" }).returning().get().requirement_id;
  db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: BODY, status: "drafted", source_content_item_ids: [item] }).run();
}

const trust = (db: Db, id: string) => db.select({ t: S.content_items.trust_status }).from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!.t;

/** One entry the rule retires, and one for each thing that keeps an entry in use. */
function library() {
  const db = openDb(":memory:");
  const ids = {
    unused: entry(db, "unused"),
    used: entry(db, "used", { usage_count: 3 }),
    usedOnce: entry(db, "used, no count", { last_used_at: "2025-02-01" }),
    sent: entry(db, "sent"),
    cited: entry(db, "cited"),
    reviewed: entry(db, "reviewed", { trust_status: "review_needed" }),
    edited: entry(db, "edited"),
    proposed: entry(db, "proposed"),
    named: entry(db, "named in the backtest"),
    written: entry(db, "written here", { origin: "rfp_answer" }),
    retired: entry(db, "retired", { trust_status: "archived" }),
    recent: entry(db, "added less than a year ago", { metadata: { created_date: "2026-03-01" } }),
    undated: entry(db, "no Responsive date", { metadata: {} }),
  };
  db.insert(S.shipped_answers)
    .values({ bid_key: "Government/Denver", buyer: "Denver", shipped_on: "2025-05-01", kind: "question", question: "Licenses?", answer_text: BODY, piece_hash: "p1", source_file: "d.docx", ordinal: 1, content_item_id: ids.sent, match: "newer" })
    .run();
  draftCites(db, ids.cited, "won_closed");
  db.insert(S.content_item_versions).values({ content_item_id: ids.edited, version: 2, title: "edited", body: BODY, content_hash: "h2", actor_id: "joana.x", via: "app" }).run();
  db.insert(S.proposed_changes)
    .values({ source: "notes", batch_id: "b1", target_type: "content_item", target_id: ids.proposed, base_version: 1, base_text: BODY, current_version: 1, proposed_text: `${BODY} Updated.`, created_by: "neil.x" })
    .run();
  return { db, ids, named: new Set([ids.named]) };
}

describe("Retire by rule (D-546)", () => {
  it("lists only imported entries a year old that nobody used, sent, cited, reviewed, edited or named in the backtest", () => {
    const { db, ids, named } = library();
    const r = retireReview(db, { named, now: NOW });
    expect(r.candidates.map((c) => c.id)).toEqual([ids.unused]);
    expect(r.kept).toMatchObject({ used: 2, sent: 1, cited: 1, reviewed: 1, edited: 1, proposed: 1, backtest: 1, not_imported: 1, retired: 1, recent: 2 });
  });

  it("keeps an entry a draft in progress cites, so no bid loses a source", () => {
    const { db, ids } = library();
    const extra = entry(db, "cited by a draft not yet sent");
    draftCites(db, extra, "drafting");
    expect(retireReview(db, { now: NOW }).candidates.map((c) => c.id)).not.toContain(extra);
    expect(retireReview(db, { now: NOW }).candidates.map((c) => c.id)).toContain(ids.unused);
  });

  it("keeps a document an RFP attaches as a required file", () => {
    const { db } = library();
    const doc = entry(db, "insurance certificate");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "NJNG", issuer_name: "NJNG", lifecycle_state: "drafting" }).returning().get().rfp_id;
    db.insert(S.required_artifacts).values({ rfp_id, name: "Certificate of insurance", content_item_id: doc }).run();
    expect(retireReview(db, { now: NOW }).candidates.map((c) => c.id)).not.toContain(doc);
  });

  it("retires the approved list as one batch, and Undo on the batch puts every entry back", () => {
    const { db, ids } = library();
    const second = entry(db, "unused too");
    const r = retireListed(db, { ids: [ids.unused, second], actor_id: "connor.laughlin", now: NOW });
    expect(r.ok && r.retired).toBe(2);
    expect(trust(db, ids.unused)).toBe("archived");
    expect(trust(db, second)).toBe("archived");
    expect(trust(db, ids.used)).toBe("imported_unreviewed");
    const undo = undoBulkChange(db, { batch_id: r.ok ? r.batch_id : "", actor_id: "connor.laughlin", may_edit: true });
    expect(undo.ok).toBe(true);
    expect(trust(db, ids.unused)).toBe("imported_unreviewed");
    expect(trust(db, second)).toBe("imported_unreviewed");
  });

  it("leaves out a listed entry that someone used, cited or reviewed since the list was made, and says why", () => {
    const { db, ids } = library();
    const since = entry(db, "cited after the dry run");
    draftCites(db, since);
    const r = retireListed(db, { ids: [ids.unused, since, ids.reviewed], actor_id: "connor.laughlin", now: NOW });
    expect(r.ok && r.retired).toBe(1);
    expect(r.left).toEqual(expect.arrayContaining([{ id: since, reason: "cited" }, { id: ids.reviewed, reason: "reviewed" }]));
    expect(trust(db, since)).toBe("imported_unreviewed");
  });

  it("refuses to write without a person's name", () => {
    const { db, ids } = library();
    expect(retireListed(db, { ids: [ids.unused], actor_id: " ", now: NOW }).ok).toBe(false);
    expect(trust(db, ids.unused)).toBe("imported_unreviewed");
  });

  it("reads every entry id a backtest file names", () => {
    const a = "bb3e197c-6aae-4be0-827c-8b061b388e7e";
    const b = "0162ddbb-5529-46a6-93b4-c86b6afdbb9c";
    expect([...idsNamedIn(`bid,cited,closest_entry\nSUNY,"${a}; ${b}",${a.toUpperCase()}\n`)].sort()).toEqual([b, a].sort());
  });
});
