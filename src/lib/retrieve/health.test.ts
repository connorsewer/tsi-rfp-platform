import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { textHash } from "@/lib/library/facts-check";
import { reindexAll, rawClient } from "./fts";
import { healthProblems, libraryHealth } from "./health";
import { contentHash } from "./import";

function seed() {
  const db = openDb(":memory:");
  const add = (title: string, body: string, metadata: Record<string, unknown> = {}) =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", metadata }).returning().get();
  const a = add("Password policy", "Passwords are at least 14 characters.", { facts_check: { text_hash: textHash("Passwords are at least 14 characters."), at: "t", flags: [] } });
  const b = add("Company address", "500 Virginia Drive.");
  reindexAll(db);
  return { db, a, b, add };
}

describe("libraryHealth (audit R2)", () => {
  it("reads a freshly indexed library as in step", () => {
    const { db } = seed();
    const h = libraryHealth(db);
    expect(h.entries).toBe(2);
    expect(healthProblems(h)).toEqual([]);
    // No vectors yet: waiting, which the background refresh handles, not a problem.
    expect(h.vectors_waiting).toBe(2);
  });

  it("counts what drifted from the entries", () => {
    const { db, a, b, add } = seed();
    const client = rawClient(db);
    // An entry added outside the import, so never indexed; its metadata breaks the contract.
    add("New entry", "Unindexed text.", { refine: { content_hash: "h", quality: "empty" } });
    // Text changed after the facts check read it.
    db.update(content_items).set({ content_text_or_reference: "Passwords are at least 16 characters." }).where(eq(content_items.content_item_id, a.content_item_id)).run();
    // A vector and a fact link for an entry that is then deleted, and a link to a fact not in the registry.
    client
      .prepare(`INSERT INTO content_embeddings (owner_type, owner_id, content_item_id, content_hash, model, dimensions, vector, created_at) VALUES ('item', ?, ?, 'h', 'm', 1, x'00000000', 't')`)
      .run(b.content_item_id, b.content_item_id);
    client
      .prepare(`INSERT INTO fact_links (content_item_id, fact_id, mention, claim_text, verdict, content_hash, created_at) VALUES (?, 'gone', 'x', 'x', 'green', ?, 't')`)
      .run(a.content_item_id, a.content_hash);
    db.delete(content_items).where(eq(content_items.content_item_id, b.content_item_id)).run();

    const h = libraryHealth(db);
    expect(h.word_index_missing).toBe(1);
    expect(h.word_index_orphans).toBe(1);
    expect(h.vectors_orphaned).toBe(1);
    expect(h.facts_checks_stale).toBe(1);
    expect(h.fact_links_stale).toBe(1);
    expect(h.metadata_off_contract).toBe(1);
    expect(healthProblems(h)).toEqual(["2 word-index rows out of step", "1 leftover vector", "1 facts check on old text", "1 stale fact link", "1 entry with malformed search data"]);
  });
});
