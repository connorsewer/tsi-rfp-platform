import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, facts_registry } from "@/lib/domain/schema";
import { reindexAll, rawClient } from "./fts";
import { contentHash } from "./import";
import { lastSweep, maybeSweep, runLibrarySweep } from "./sweep";

const DAY = 86_400_000;

function seed() {
  const db = openDb(":memory:");
  const add = (title: string, body: string) =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export" }).returning().get();
  db.insert(facts_registry).values({ fact_id: "headcount", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
  const a = add("Sites", "We run 20 sites.");
  const b = add("Gone", "Soon deleted.");
  reindexAll(db);
  return { db, add, a, b };
}

describe("weekly library sweep (D-101)", () => {
  it("puts back in step what drifted without a person, and counts what needs one", async () => {
    const { db, add, a, b } = seed();
    const client = rawClient(db);
    add("New", "Never indexed.");
    client.prepare(`INSERT INTO content_embeddings (owner_type, owner_id, content_item_id, content_hash, model, dimensions, vector, created_at) VALUES ('item', ?, ?, 'h', 'm', 1, x'00000000', 't')`).run(b.content_item_id, b.content_item_id);
    client.prepare(`INSERT INTO fact_links (content_item_id, fact_id, mention, claim_text, verdict, content_hash, created_at) VALUES (?, 'retired-fact', 'x', 'x', 'green', ?, 't')`).run(a.content_item_id, a.content_hash);
    db.delete(content_items).where(eq(content_items.content_item_id, b.content_item_id)).run();

    const r = await runLibrarySweep(db);
    expect(r.fixed).toEqual({ word_index: 2, vectors: 1, fact_links: 1 });
    expect(r.after).toMatchObject({ word_index_missing: 0, word_index_orphans: 0, vectors_orphaned: 0, fact_links_stale: 0 });
    // The one registry fact has no owner.
    expect(r.facts).toMatchObject({ total: 1, unowned: 1 });
    expect(lastSweep(db)?.report.fixed.vectors).toBe(1);
    // Learn from edits (D-096) ran too: nothing drafted yet, so nothing to compare.
    expect(r.edits).toEqual({ compared: 0, proposals: 0 });
  });

  it("runs once a week", async () => {
    const { db } = seed();
    expect(await maybeSweep(db)).not.toBeNull();
    expect(await maybeSweep(db)).toBeNull();
    expect(await maybeSweep(db, Date.now() + 8 * DAY)).not.toBeNull();
  });
});
