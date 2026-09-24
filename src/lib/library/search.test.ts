import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { searchContent } from "@/lib/retrieve/search";
import { MARK_CLOSE, MARK_OPEN, librarySnippets, searchLibrary } from "./search";

const plain = (s?: string) => s?.replace(/[\u0002\u0003]/g, "");

function seed(n: number) {
  const db = openDb(":memory:");
  for (let i = 0; i < n; i++) {
    const text = `TSI encrypts **client data** at rest and in transit, entry ${i}. Keys rotate every ninety days.`;
    db.insert(content_items)
      .values({ title: `Encryption answer ${i}`, content_type: "atomic_answer", content_text_or_reference: text, content_hash: contentHash(`e${i}`, text), origin: "responsive_export", trust_status: "imported_unreviewed" })
      .run();
  }
  ensureFts(db);
  reindexAll(db);
  return db;
}

describe("searchLibrary (audit L-09)", () => {
  it("returns every match, past the old 200 cap, with snippets for the first rows only", () => {
    const db = seed(260);
    const hits = searchLibrary(db, "encrypts", { snippets: 5 });
    expect(hits).toHaveLength(260);
    expect(hits.map((h) => h.rank)).toEqual(Array.from({ length: 260 }, (_, i) => i + 1));
    expect(hits.slice(0, 5).every((h) => plain(h.snippet)?.includes("encrypts client data"))).toBe(true);
    expect(hits[5].snippet).toBeUndefined();
  });

  it("builds snippets for the rows asked for, in plain words", () => {
    const db = seed(3);
    const ids = searchLibrary(db, "rotate", { snippets: 0 }).map((h) => h.id);
    const snippets = librarySnippets(db, "rotate", [...ids, "not-an-id"]);
    expect(Object.keys(snippets)).toHaveLength(4);
    expect(snippets[ids[0]]).toContain(`Keys ${MARK_OPEN}rotate${MARK_CLOSE} every ninety days`);
    expect(librarySnippets(db, "rotate", ids, { marks: false })[ids[0]]).toContain("Keys rotate every ninety days");
    expect(snippets[ids[0]]).not.toContain("**");
    expect(snippets["not-an-id"]).toBe("");
    expect(librarySnippets(db, "   ", ids)).toEqual({});
  });
});

describe("Library search quality (audit L-10)", () => {
  function library() {
    const db = openDb(":memory:");
    const add = (title: string, body: string, usage = 0) =>
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", usage_count: usage }).returning().get().content_item_id;
    const both = add("Data retention", "Customer records are retained for seven years.");
    // Only one of the words, but used far more: any-word ranking put it first.
    const one = add("Customer onboarding", "Every customer gets a named account manager.", 400);
    const titleOnly = add("Disaster recovery plan", "See the attached plan.");
    ensureFts(db);
    reindexAll(db);
    return { db, both, one, titleOnly };
  }

  it("ranks entries with every word first and marks the rest as near", () => {
    const { db, both, one } = library();
    const hits = searchLibrary(db, "customer retained", { snippets: 0 });
    expect(hits.map((h) => h.id)).toEqual([both, one]);
    expect(hits.map((h) => !!h.near)).toEqual([false, true]);
  });

  it("matches the last word as a prefix, so a half-typed word finds its entries", () => {
    const { db, both, one } = library();
    expect(searchLibrary(db, "custo", { snippets: 0 }).map((h) => h.id).sort()).toEqual([both, one].sort());
    // Only the last word: an earlier half word is a whole word.
    expect(searchLibrary(db, "custo retained", { snippets: 0 }).map((h) => h.id)).toEqual([both]);
  });

  it("takes the excerpt from the title when only the title matched", () => {
    const { db, titleOnly } = library();
    expect(librarySnippets(db, "disaster", [titleOnly])[titleOnly]).toBe(`${MARK_OPEN}Disaster${MARK_CLOSE} recovery plan`);
  });

  it("leaves drafting's any-word search as it was", () => {
    const { db, one } = library();
    const hits = searchContent(db, { query: "customer retained", limit: 5 });
    expect(hits[0].content_item_id).toBe(one);
    expect(hits.every((h) => h.near === undefined)).toBe(true);
    expect(searchContent(db, { query: "custo", limit: 5 })).toEqual([]);
  });
});
