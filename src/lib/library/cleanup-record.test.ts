import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { moveTrustStatus, promoteContentItem } from "@/lib/domain/trust";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { refineLibrary, type RefineDeps } from "@/lib/retrieve/refine";
import { entryCleanup, openCleanupFlags } from "./cleanup-record";
import { resolvePair } from "./compare";
import { filterRows } from "./facets";
import { loadLibraryRows } from "./load";
import { setOneClient } from "./one-client";

const contradicts: RefineDeps = {
  judge: async (_s, questions): Promise<JudgeResult> => ({
    adapter: "typesafe",
    calibrated: true,
    ai_run_id: "j",
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
    answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: q.id === "interchangeable" ? 0.1 : 0.88 })),
  }),
};

function add(db: Db, title: string, body: string, metadata: Record<string, unknown> = {}) {
  return db
    .insert(content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "manual", metadata })
    .returning()
    .get().content_item_id;
}

const row = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;
const lines = (db: Db, id: string) => entryCleanup(db, row(db, id)).map((l) => [l.label, l.settled ? `${l.settled.words}${l.settled.by ? ` by ${l.settled.by}` : ""}` : "open"]);

describe("an entry's cleanup record", () => {
  it("lists each open flag by its filter name", () => {
    const db = openDb(":memory:");
    const id = add(db, "Bylaw debts", "See attached.", { refine: { quality: ["pointer_only"] }, enrichment: { client_specific: true } });
    expect(lines(db, id)).toEqual([
      ["No real answer", "open"],
      ["One client only", "open"],
    ]);
  });

  it("names who marked an entry general or one client, and takes it off the open list either way", () => {
    const db = openDb(":memory:");
    const general = add(db, "Bylaw debts", "We collect bylaw debts for [ClientName].", { enrichment: { client_specific: true } });
    const reference = add(db, "Reference: City of X", "TSI has served the City of X since 2019.", { enrichment: { client_specific: true } });
    setOneClient(db, { content_item_id: general, one_client: false, actor_id: "joana.writer" });
    setOneClient(db, { content_item_id: reference, one_client: true, actor_id: "joana.writer" });
    expect(lines(db, general)).toEqual([["One client only", "Marked general by Joana Writer"]]);
    expect(lines(db, reference)).toEqual([["One client only", "Kept as one client by Joana Writer"]]);
    const item = row(db, reference);
    expect(openCleanupFlags({ metadata: item.metadata as Record<string, unknown>, last_reviewed_at: item.last_reviewed_at, content_hash: item.content_hash })).toEqual([]);
  });

  it("names the review that settled a facts read, and opens the flag again on a newer read", () => {
    const db = openDb(":memory:");
    const flag = { kind: "d3_certification", verdict: "blocked", detail: "ISO 27001" };
    const id = add(db, "Certifications", "TSI is ISO 27001 certified.", { facts_check: { flags: [flag], at: "2026-10-01T00:00:00.000Z" } });
    expect(lines(db, id)).toEqual([["Facts to check", "open"]]);
    promoteContentItem(db, { content_item_id: id, to: "approved_trusted", actor_id: "joana.writer" });
    expect(lines(db, id)).toEqual([["Facts to check", "Facts checked by Joana Writer"]]);
    db.update(content_items).set({ metadata: { facts_check: { flags: [flag], at: "2099-01-01T00:00:00.000Z" } } }).where(eq(content_items.content_item_id, id)).run();
    expect(lines(db, id)).toEqual([["Facts to check", "open"]]);
  });

  it("names the review that settled an out-of-date read, never Signet's own move before it (D-613)", () => {
    const db = openDb(":memory:");
    const id = add(db, "Office count", "TSI has 20 offices as of 2019.", { enrichment: { out_of_date: true, at: "2026-10-01T00:00:00.000Z" } });
    moveTrustStatus(db, { content_item_id: id, to: "stale", actor_id: "retrieve.importDocuments", actor_type: "system", note: "Past its valid-through date.", correlation_id: "t" });
    promoteContentItem(db, { content_item_id: id, to: "approved_trusted", actor_id: "neil.writer" });
    expect(lines(db, id)).toEqual([["Likely out of date", "Dates checked by Neil Writer"]]);
  });

  it("records a pair settled in Compare on both entries, by the flag it cleared", async () => {
    const db = openDb(":memory:");
    const a = add(db, "How many employees does TSI have?", "TSI employs approximately 3,200 people across 20 offices in the United States and Canada.");
    const b = add(db, "How many employees does TSI have", "TSI has about 1,900 employees working from 14 offices.");
    ensureFts(db);
    reindexAll(db);
    await refineLibrary(db, contradicts);
    expect(lines(db, a)).toEqual([["Conflicting facts", "open"]]);
    await resolvePair(db, { a, b, act: "keep_both", actor_id: "neil.writer" });
    expect(lines(db, a)).toEqual([["Conflicting facts", "Kept apart from “How many employees does TSI have” by Neil Writer"]]);
    expect(lines(db, b)).toEqual([["Conflicting facts", "Kept apart from “How many employees does TSI have” by Neil Writer"]]);
  });

  it("records Keep one on the entry that stays", async () => {
    const db = openDb(":memory:");
    const a = add(db, "How many employees does TSI have?", "TSI employs approximately 3,200 people across 20 offices in the United States and Canada.");
    const b = add(db, "How many employees does TSI have", "TSI has about 1,900 employees working from 14 offices.");
    ensureFts(db);
    reindexAll(db);
    await refineLibrary(db, contradicts);
    await resolvePair(db, { a, b, act: "keep_a", actor_id: "neil.writer" });
    expect(lines(db, a)).toEqual([["Compared side by side", "Kept over “How many employees does TSI have”, which is retired by Neil Writer"]]);
  });

  it("takes a version kept apart from its main answer off the open list", () => {
    const db = openDb(":memory:");
    const main = add(db, "Main", "TSI answers.");
    const meta = { family: { main_id: main, size: 2, probability: 0.9, at: "2026-10-01T00:00:00.000Z" } };
    expect(openCleanupFlags({ metadata: meta, last_reviewed_at: null })).toEqual(["variant"]);
    expect(openCleanupFlags({ metadata: { ...meta, refine_keep_separate: [main] }, last_reviewed_at: null })).toEqual([]);
  });

  it("leaves a settled flag out of the Library's cleanup filter, so a filter never opens an entry it has settled", () => {
    const db = openDb(":memory:");
    const marked = add(db, "Reference: City of X", "TSI has served the City of X since 2019.", { enrichment: { client_specific: true } });
    add(db, "Bylaw debts", "We collect bylaw debts for [ClientName].", { enrichment: { client_specific: true } });
    setOneClient(db, { content_item_id: marked, one_client: true, actor_id: "joana.writer" });
    expect(filterRows(loadLibraryRows(db), { cleanup: ["one_client"] }, new Date()).map((r) => r.title)).toEqual(["Bylaw debts"]);
  });
});
