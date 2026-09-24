import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { reindexAll } from "./fts";
import { contentHash } from "./import";
import { findCandidates, poolCandidates } from "./candidates";
import { cachedExpansion } from "./expand";
import { goldenFromAlternates, runEval } from "./eval";

const ITEMS = [
  { title: "Describe your privileged access management controls", body: "Administrator logins are vaulted and every session is recorded.", alternates: "How do you control and audit administrator and other high-impact accounts?" },
  { title: "Describe your password policy", body: "Passwords are at least 14 characters and rotate yearly.", alternates: "" },
  { title: "Describe your user access review process", body: "Managers recertify entitlements every quarter.", alternates: "" },
  { title: "What is your company address?", body: "500 Virginia Drive, Fort Washington, PA.", alternates: "" },
];

function seed(): { db: Db; ids: string[] } {
  const db = openDb(":memory:");
  const ids = ITEMS.map((item) => {
    const row = db
      .insert(content_items)
      .values({
        title: item.title,
        content_type: "atomic_answer",
        content_text_or_reference: item.body,
        content_hash: contentHash(item.title, item.body),
        origin: "responsive_export",
        metadata: { alternate_questions: item.alternates },
      })
      .returning()
      .get();
    return row.content_item_id;
  });
  reindexAll(db);
  return { db, ids };
}

const QUESTION = "How do you oversee high-impact accounts?";

describe("poolCandidates (D-080)", () => {
  it("finds an entry in other words only through the expansion", () => {
    const { db, ids } = seed();
    reindexAll(db, { omitAlternates: true });
    const plain = poolCandidates(db, { question: QUESTION, filters: { usableOnly: true } });
    expect(plain.map((h) => h.content_item_id)).not.toContain(ids[0]);
    const pooled = poolCandidates(db, { question: QUESTION, filters: { usableOnly: true }, expansion: ["privileged access", "administrator accounts"] });
    expect(pooled[0].content_item_id).toBe(ids[0]);
    expect(pooled[0].found_by.expanded).toBe(1);
  });

  it("adds entries only the meaning search found, and caps the pool", () => {
    const { db, ids } = seed();
    const pooled = poolCandidates(db, { question: "office location", filters: {}, meaning: [ids[3], ids[1]], pool: 1 });
    expect(pooled).toHaveLength(1);
    expect(pooled[0].content_item_id).toBe(ids[3]);
    expect(pooled[0].found_by.meaning).toBe(1);
  });

  it("drops a one-client entry down the meaning list, as the word search does (audit R4)", () => {
    const { db, ids } = seed();
    const tag = (id: string, text: string) => {
      const row = db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;
      db.update(content_items)
        .set({ metadata: { ...row.metadata, enrichment: { client_specific: true, content_hash: text } } })
        .where(eq(content_items.content_item_id, id))
        .run();
      return row.content_hash;
    };
    // Tagged on its current text: demoted below the entry the meaning search put second.
    tag(ids[3], tag(ids[3], ""));
    const pooled = poolCandidates(db, { question: "office location", filters: {}, meaning: [ids[3], ids[1]] });
    expect(pooled.map((h) => h.content_item_id)).toEqual([ids[1], ids[3]]);
    // A tag read on text since edited no longer counts.
    tag(ids[3], "an older text");
    const stale = poolCandidates(db, { question: "office location", filters: {}, meaning: [ids[3], ids[1]] });
    expect(stale[0].content_item_id).toBe(ids[3]);
  });
});

describe("findCandidates (D-080)", () => {
  it("runs on the buyer's words when there is no gateway", async () => {
    const { db, ids } = seed();
    const hits = await findCandidates(db, {}, { question: "password policy", filters: {}, rfp_id: null, correlation_id: "t" });
    expect(hits[0].content_item_id).toBe(ids[1]);
  });

  it("expands once and reuses the run for the same question", async () => {
    const { db, ids } = seed();
    reindexAll(db, { omitAlternates: true });
    let calls = 0;
    const gateway = {
      generate: (async () => {
        calls++;
        const { ai_runs } = await import("@/lib/domain/schema");
        const { queryExpanderTask } = await import("@/lib/ai-gateway/tasks/query-expander");
        const { createHash } = await import("node:crypto");
        const { system, user } = queryExpanderTask.buildPrompt({ question: QUESTION });
        const output = { status: "ok" as const, result: { terms: ["privileged access"] }, failure: null };
        db.insert(ai_runs)
          .values({ correlation_id: "t", task_id: "AI-TASK-013", task_version: queryExpanderTask.version, kind: "generate", provider: "openai", model_id: "m", prompt_hash: createHash("sha256").update(`${system}\n\n${user}`, "utf8").digest("hex"), schema_version: "1", status: "ok", output: { result: output } })
          .run();
        return { ai_run_id: "r", output, provenance: {}, usage: {} };
      }) as unknown as AiGateway["generate"],
    };
    const first = await findCandidates(db, { gateway }, { question: QUESTION, filters: {}, rfp_id: null, correlation_id: "t" });
    expect(first[0].content_item_id).toBe(ids[0]);
    expect(cachedExpansion(db, QUESTION)).toEqual(["privileged access"]);
    await findCandidates(db, { gateway }, { question: QUESTION, filters: {}, rfp_id: null, correlation_id: "t" });
    expect(calls).toBe(1);
  });
});

describe("retrieval test (D-080)", () => {
  it("asks alternate questions held out and scores where the entry lands", () => {
    const { db, ids } = seed();
    reindexAll(db, { omitAlternates: true });
    const cases = goldenFromAlternates(db);
    expect(cases).toHaveLength(1);
    expect(cases[0].expected).toEqual([ids[0]]);
    const report = runEval(db, cases, { expansions: new Map([[cases[0].question, ["privileged access"]]]) });
    expect(report.by_source.alternate?.expanded?.top1).toBe(100);
    expect(report.by_source.alternate?.pooled?.top1).toBe(100);
  });
});
