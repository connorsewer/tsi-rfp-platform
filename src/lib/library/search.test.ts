import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { librarySnippets, searchLibrary } from "./search";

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
    expect(hits.slice(0, 5).every((h) => h.snippet?.includes("encrypts client data"))).toBe(true);
    expect(hits[5].snippet).toBeUndefined();
  });

  it("builds snippets for the rows asked for, in plain words", () => {
    const db = seed(3);
    const ids = searchLibrary(db, "rotate", { snippets: 0 }).map((h) => h.id);
    const snippets = librarySnippets(db, "rotate", [...ids, "not-an-id"]);
    expect(Object.keys(snippets)).toHaveLength(4);
    expect(snippets[ids[0]]).toContain("Keys rotate every ninety days");
    expect(snippets[ids[0]]).not.toContain("**");
    expect(snippets["not-an-id"]).toBe("");
    expect(librarySnippets(db, "   ", ids)).toEqual({});
  });
});
