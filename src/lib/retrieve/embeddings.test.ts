import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_items } from "@/lib/domain/schema";
import { EMBEDDING, type Embedder } from "@/lib/ai-gateway/embed";
import { reindexAll } from "./fts";
import { contentHash } from "./import";
import { embeddingCoverage, invalidateIndex, libraryMeaningSearch, nearest, refreshEmbeddings, unit } from "./embeddings";
import { findCandidates } from "./candidates";

/** A fake embedder: one axis per topic word, so "meaning" is which topic a text names. */
const AXES = ["admin", "password", "office", "backup"];
const WORDS: Record<string, string> = { privileged: "admin", administrator: "admin", "high-impact": "admin", password: "password", passphrase: "password", address: "office", headquarters: "office", backup: "backup", archived: "backup" };
function fakeEmbedder(calls: string[][]): Embedder {
  return async (texts) => {
    calls.push(texts);
    return texts.map((t) => {
      const v = new Float32Array(EMBEDDING.dimensions);
      for (const w of t.toLowerCase().split(/[^a-z-]+/)) {
        const axis = WORDS[w];
        if (axis) v[AXES.indexOf(axis)] += 1;
      }
      v[EMBEDDING.dimensions - 1] = 0.01;
      return v;
    });
  };
}

const ITEMS = [
  { title: "Describe your privileged access management controls", body: "Administrator logins are vaulted." },
  { title: "Describe your password policy", body: "Passwords are 14 characters." },
  { title: "What is your company address?", body: "500 Virginia Drive." },
  { title: "Old address", body: "A retired address.", trust: "archived" as const },
];

function seed(): { db: Db; ids: string[] } {
  const db = openDb(":memory:");
  const ids = ITEMS.map((i) =>
    db
      .insert(content_items)
      .values({ title: i.title, content_type: "atomic_answer", content_text_or_reference: i.body, content_hash: contentHash(i.title, i.body), origin: "responsive_export", trust_status: i.trust ?? "imported_unreviewed" })
      .returning()
      .get().content_item_id,
  );
  reindexAll(db);
  return { db, ids };
}

describe("meaning search (D-083)", () => {
  it("embeds what is pending, once, and redoes an entry whose text changed", async () => {
    const { db, ids } = seed();
    const calls: string[][] = [];
    expect(embeddingCoverage(db)).toEqual({ entries: 4, current: 0 });
    const first = await refreshEmbeddings(db, fakeEmbedder(calls), { correlation_id: "t" });
    expect(first.embedded).toBe(4);
    expect(embeddingCoverage(db).current).toBe(4);
    expect((await refreshEmbeddings(db, fakeEmbedder(calls), { correlation_id: "t" })).embedded).toBe(0);

    db.update(content_items).set({ content_text_or_reference: "Passphrases are 16 characters.", content_hash: contentHash(ITEMS[1].title, "Passphrases are 16 characters.") }).where(eq(content_items.content_item_id, ids[1])).run();
    invalidateIndex(db);
    expect(embeddingCoverage(db).current).toBe(3);
    // The stale vector is never searched.
    expect(nearest(db, unit(new Float32Array(EMBEDDING.dimensions).fill(1)), null, 10).map((n) => n.id)).not.toContain(ids[1]);
    const again = await refreshEmbeddings(db, fakeEmbedder(calls), { correlation_id: "t" });
    expect(again.embedded).toBe(1);
    expect(calls.at(-1)?.[0]).toContain("Passphrases");
  });

  it("finds the entry by meaning, honours drafting's filters, and costs nothing with no vectors", async () => {
    const { db, ids } = seed();
    const calls: string[][] = [];
    const search = libraryMeaningSearch(db, fakeEmbedder(calls));
    expect(await search("Where is your headquarters?", { usableOnly: true }, 5)).toEqual([]);
    expect(calls).toHaveLength(0);
    await refreshEmbeddings(db, fakeEmbedder(calls), { correlation_id: "t" });
    const found = await search("Where is your headquarters?", { usableOnly: true }, 5);
    expect(found[0]).toBe(ids[2]);
    expect(found).not.toContain(ids[3]);
  });

  it("brings an entry the words miss into drafting's pool", async () => {
    const { db, ids } = seed();
    await refreshEmbeddings(db, fakeEmbedder([]), { correlation_id: "t" });
    const meaning = libraryMeaningSearch(db, fakeEmbedder([]));
    const hits = await findCandidates(db, { meaning }, { question: "How do you oversee high-impact accounts?", filters: { usableOnly: true }, rfp_id: null, correlation_id: "t" });
    expect(hits[0].content_item_id).toBe(ids[0]);
    expect(hits[0].found_by.meaning).toBe(1);
    expect(db.select().from(ai_runs).all()).toHaveLength(0);
  });
});

describe("passage vectors (D-084)", () => {
  it("finds a long entry by the passage that answers the question", async () => {
    const db = openDb(":memory:");
    const filler = (w: string) => Array.from({ length: 30 }, () => `This section is about ${w} and nothing else at all.`).join(" ");
    const body = ["Overview", filler("office"), "Recovery", filler("backup")].join("\n");
    const title = "Company handbook";
    const id = db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export" }).returning().get().content_item_id;
    const calls: string[][] = [];
    await refreshEmbeddings(db, fakeEmbedder(calls), { correlation_id: "t" });
    expect(calls.flat().length).toBeGreaterThan(2);
    expect(embeddingCoverage(db)).toEqual({ entries: 1, current: 1 });
    const [hit] = nearest(db, unit(Float32Array.from({ length: EMBEDDING.dimensions }, (_, i) => (i === AXES.indexOf("backup") ? 1 : 0))), null, 5);
    expect(hit.id).toBe(id);
    // A passage matches it far better than the whole entry's blend would.
    expect(hit.similarity).toBeGreaterThan(0.9);
    expect(nearest(db, unit(new Float32Array(EMBEDDING.dimensions).fill(1)), null, 5)).toHaveLength(1);
  });
});
