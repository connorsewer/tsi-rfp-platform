import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { createRetrievalSnapshot } from "@/lib/retrieve/snapshot";
import type { SearchHit } from "@/lib/retrieve/search";
import { addedEntries, withAddedEntries } from "./added-entries";
import { frozenSourcesFor } from "./sources";

// D-589: entries a person points a rewrite to join its frozen set, and never cost the answer a source it cites.

type Db = ReturnType<typeof openDb>;

function bid(db: Db, line_of_business: string) {
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Added", issuer_name: "County of Testing", line_of_business, lifecycle_state: "drafting" } as never).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your payment options.", normalized_requirement: "x", category: "payments" }).returning().get();
  return { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id };
}

const entry = (db: Db, n: number, opts: { tags?: string[]; metadata?: Record<string, unknown> } = {}) => {
  const text = `Payment option ${n}: TSI accepts card, ACH and check payments online and by phone.`;
  return db
    .insert(content_items)
    .values({ title: `Payments ${n}`, content_type: "atomic_answer", content_text_or_reference: text, content_hash: contentHash(`pay-${n}`, text), trust_status: "approved_trusted", line_of_business_tags: opts.tags ?? ["ARM"], domain_tags: [], origin: "responsive_export", usage_count: 1, metadata: opts.metadata ?? {} } as never)
    .returning()
    .get();
};

const hit = (i: typeof content_items.$inferSelect): SearchHit => ({ content_item_id: i.content_item_id, title: i.title, content_hash: i.content_hash, trust_status: i.trust_status, usage_count: 1, origin: i.origin, line_of_business_tags: [], domain_tags: [], lexical_rank: 0, score: null, snippet: "" });

describe("library entries a person adds to a rewrite (D-589)", () => {
  it("keeps every source the answer was drafted from, however many entries are added", () => {
    const db = openDb(":memory:");
    const q = bid(db, "ARM");
    const own = Array.from({ length: 8 }, (_, n) => entry(db, n));
    const base = createRetrievalSnapshot(db, { ...q, query: "payments", hits: own.map(hit) });
    const added = [entry(db, 100), entry(db, 101), entry(db, 102)];
    const ok = addedEntries(db, q.rfp_id, added.map((a) => a.content_item_id));
    if (!ok.ok) throw new Error(ok.why);
    const frozen = frozenSourcesFor(db, withAddedEntries(db, base, ok.items).retrieval_snapshot_id);
    expect(frozen.ids).toEqual([...added, ...own].map((i) => i.content_item_id));
    // A later rewrite adding one more keeps the first three counted, so nothing of the answer's own drops.
    const more = entry(db, 103);
    const again = addedEntries(db, q.rfp_id, [more.content_item_id]);
    if (!again.ok) throw new Error(again.why);
    const widened = withAddedEntries(db, withAddedEntries(db, base, ok.items), again.items);
    expect(frozenSourcesFor(db, widened.retrieval_snapshot_id).ids).toEqual([more, ...added, ...own].map((i) => i.content_item_id));
  });

  it("refuses another TSI company's entry by name, and one that only points elsewhere", () => {
    const db = openDb(":memory:");
    const tsi = bid(db, "ARM");
    const debtnext = bid(db, "DEBTNEXT");
    const sister = entry(db, 1, { tags: ["DEBTNEXT"] });
    const tsiOnly = entry(db, 2, { tags: ["ARM"] });
    const pointer = entry(db, 3, { metadata: { refine: { quality: ["pointer_only"] } } });
    expect(addedEntries(db, tsi.rfp_id, [sister.content_item_id])).toEqual({ ok: false, why: `The library entry ${sister.content_item_id} is not one a TSI bid drafts from.` });
    expect(addedEntries(db, debtnext.rfp_id, [tsiOnly.content_item_id])).toEqual({ ok: false, why: `The library entry ${tsiOnly.content_item_id} is not one a DebtNext bid drafts from.` });
    expect(addedEntries(db, debtnext.rfp_id, [sister.content_item_id])).toMatchObject({ ok: true });
    expect(addedEntries(db, tsi.rfp_id, [pointer.content_item_id])).toEqual({ ok: false, why: `The library entry ${pointer.content_item_id} only points to words kept elsewhere, so drafting does not use it.` });
    // Another line of TSI's own business is the person's choice, open on a TSI bid.
    expect(addedEntries(db, tsi.rfp_id, [entry(db, 4, { tags: ["HEALTHCARE"] }).content_item_id])).toMatchObject({ ok: true });
  });
});
