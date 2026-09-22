import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, retrieval_snapshots } from "@/lib/domain/schema";
import type { JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { STOPWORDS, reindexAll, toFtsQuery } from "./fts";
import { USAGE_PRIOR_WEIGHT, searchContent } from "./search";
import { rerankWithJudge } from "./rerank";
import { createRetrievalSnapshot, loadSnapshotSources, snapshotId } from "./snapshot";
import { contentHash } from "./import";

const ITEMS = [
  {
    title: "Do you enforce multi-factor authentication for remote access?",
    body: "TSI uses Entrust Identity Guard for two-factor authentication for remote users.",
    lob: ["ARM"],
    domains: ["information_security"],
    usage_count: 4,
  },
  {
    title: "Describe your role-based access control model",
    body: "Access is granted by role. Entitlements are reviewed quarterly.",
    lob: ["ARM"],
    domains: ["information_security"],
    usage_count: 40,
  },
  {
    title: "Authentication of borrowers on inbound calls",
    body: "Agents authenticate the consumer with two identifiers before discussing the account.",
    lob: ["ARM"],
    domains: ["service_and_solution"],
    usage_count: 2,
  },
  {
    title: "What is your company address?",
    body: "500 Virginia Drive, Suite 514, Fort Washington, PA 19034.",
    lob: ["OTHER"],
    domains: ["company_information"],
    usage_count: 295,
  },
  {
    title: "Multi-factor authentication in Canada",
    body: "TSI Canada enforces multi-factor authentication for all remote sessions.",
    lob: ["TSI_CANADA"],
    domains: ["information_security"],
    usage_count: 1,
  },
];

function seed(): Db {
  const db = openDb(":memory:");
  for (const item of ITEMS) {
    db.insert(content_items)
      .values({
        title: item.title,
        content_type: "atomic_answer",
        content_text_or_reference: item.body,
        content_hash: contentHash(item.title, item.body),
        trust_status: "imported_unreviewed",
        line_of_business_tags: item.lob,
        domain_tags: item.domains,
        origin: "responsive_export",
        origin_ref: item.title,
        usage_count: item.usage_count,
      })
      .run();
  }
  reindexAll(db);
  return db;
}

describe("toFtsQuery", () => {
  it("quotes every term and keeps explicit phrases", () => {
    expect(toFtsQuery('multi-factor "access control" (RBAC)?')).toBe('"access control" OR "multi" OR "factor" OR "rbac"');
    expect(toFtsQuery("!!!")).toBe("");
  });

  it("drops stopwords outside quoted phrases", () => {
    expect(STOPWORDS.has("your")).toBe(true);
    expect(toFtsQuery('Describe your approach to "the audit" for the client')).toBe('"the audit" OR "describe" OR "approach" OR "client"');
    expect(toFtsQuery("the and of")).toBe("");
  });
});

describe("searchContent", () => {
  it("ranks the multi-factor answer first", () => {
    const db = seed();
    const hits = searchContent(db, { query: "multi-factor authentication for remote access", limit: 10 });
    expect(hits.length).toBeGreaterThan(1);
    expect(hits[0].title).toContain("multi-factor authentication for remote access");
    expect(hits[0].lexical_rank).toBe(1);
    expect(hits[0].snippet).not.toBe("");
  });

  it("filters by line of business before ranking", () => {
    const db = seed();
    const hits = searchContent(db, { query: "multi-factor authentication", lob: ["TSI_CANADA"], limit: 10 });
    expect(hits.map((h) => h.title)).toEqual(["Multi-factor authentication in Canada"]);
  });

  it("filters by domain and trust status", () => {
    const db = seed();
    expect(searchContent(db, { query: "authentication", domains: ["service_and_solution"] }).map((h) => h.title)).toEqual([
      "Authentication of borrowers on inbound calls",
    ]);
    expect(searchContent(db, { query: "authentication", trust: ["approved_trusted"] })).toEqual([]);
  });

  it("breaks bm25 ties by usage count", () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 10 });
    for (let i = 1; i < hits.length; i++) {
      const [a, b] = [hits[i - 1], hits[i]];
      if (a.score === b.score) expect(a.usage_count ?? 0).toBeGreaterThanOrEqual(b.usage_count ?? 0);
    }
  });
});

describe("usage prior", () => {
  function withEncryption(usage: { exact: number; wordy: number }) {
    const db = seed();
    const add = (title: string, usage_count: number) =>
      db.insert(content_items).values({
        title,
        content_type: "atomic_answer",
        content_text_or_reference: "Data is encrypted at rest with AES-256.",
        content_hash: contentHash(title, "x"),
        trust_status: "imported_unreviewed",
        origin: "responsive_export",
        origin_ref: title,
        usage_count,
      }).run();
    add("Encryption at rest", usage.exact);
    add("Encryption at rest for backups and archived client files", usage.wordy);
    reindexAll(db);
    return searchContent(db, { query: "encryption at rest", limit: 2 });
  }

  it("lets a heavily used answer beat a marginally better bm25 match", () => {
    expect(USAGE_PRIOR_WEIGHT).toBeLessThan(1);
    const hits = withEncryption({ exact: 0, wordy: 295 });
    const exact = hits.find((h) => h.title === "Encryption at rest")!;
    const wordy = hits.find((h) => h.title !== "Encryption at rest")!;
    expect(exact.score!).toBeLessThan(wordy.score!); // the exact title is the better lexical match
    expect(hits[0].title).toBe(wordy.title);
  });

  it("keeps bm25 order when usage is equal", () => {
    expect(withEncryption({ exact: 5, wordy: 5 })[0].title).toBe("Encryption at rest");
  });
});

describe("snapshots", () => {
  it("is deterministic for the same ordered set and changes when the order changes", () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 5 });
    const first = createRetrievalSnapshot(db, { rfp_id: "r1", requirement_id: "q1", query: "authentication", hits });
    const same = createRetrievalSnapshot(db, { rfp_id: "r1", requirement_id: "q1", query: "authentication", hits });
    expect(same.retrieval_snapshot_id).toBe(first.retrieval_snapshot_id);
    expect(db.select().from(retrieval_snapshots).all()).toHaveLength(1);

    const reversed = createRetrievalSnapshot(db, {
      rfp_id: "r1",
      requirement_id: "q1",
      query: "authentication",
      hits: [...hits].reverse(),
    });
    expect(reversed.retrieval_snapshot_id).not.toBe(first.retrieval_snapshot_id);
    expect(snapshotId({ rfp_id: first.rfp_id, requirement_id: first.requirement_id }, first.source_set)).toBe(first.retrieval_snapshot_id);
  });

  it("flags an item whose text changed after the snapshot was frozen", () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 3 });
    const snap = createRetrievalSnapshot(db, { rfp_id: "r1", requirement_id: "q1", query: "authentication", hits });
    expect(loadSnapshotSources(db, snap.retrieval_snapshot_id).every((s) => !s.stale)).toBe(true);

    const target = hits[0].content_item_id;
    db.update(content_items)
      .set({ content_text_or_reference: "Rewritten.", content_hash: contentHash(hits[0].title, "Rewritten.") })
      .where(eq(content_items.content_item_id, target))
      .run();

    const sources = loadSnapshotSources(db, snap.retrieval_snapshot_id);
    expect(sources.filter((s) => s.stale).map((s) => s.content_item_id)).toEqual([target]);
    expect(sources.find((s) => s.content_item_id === target)?.body).toBe("Rewritten.");
    expect(sources.every((s) => !s.missing)).toBe(true);
  });
});

describe("rerankWithJudge", () => {
  const throwingGateway = {
    judge: async (): Promise<JudgeResult> => {
      throw new Error("gateway unavailable");
    },
  };

  it("keeps lexical order and a null score when the gateway throws", async () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 5 });
    const ranked = await rerankWithJudge(throwingGateway, "Describe your MFA controls.", hits, {
      rfp_id: null,
      correlation_id: "c1",
      db,
    });
    expect(ranked.map((h) => h.content_item_id)).toEqual(hits.map((h) => h.content_item_id));
    expect(ranked.every((h) => h.score === null)).toBe(true);
    expect(ranked.map((h) => h.rank)).toEqual(hits.map((_, i) => i + 1));
  });

  it("keeps lexical order when no gateway is passed", async () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 5 });
    const ranked = await rerankWithJudge(undefined, "Describe your MFA controls.", hits, { rfp_id: null, correlation_id: "c1", db });
    expect(ranked.map((h) => h.lexical_rank)).toEqual(hits.map((h) => h.lexical_rank));
  });

  it("reorders by judge score, then usage count", async () => {
    const db = seed();
    const hits = searchContent(db, { query: "authentication", limit: 5 });
    // Score the LAST lexical hit best, so a real reorder has to happen.
    const stub = {
      judge: async (_state: Record<string, unknown>, questions: JudgeQuestion[]): Promise<JudgeResult> => ({
        adapter: "typesafe" as const,
        calibrated: true,
        answers: questions.map((q, i) => ({ kind: "score" as const, id: q.id, score: i + 1 })),
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
        ai_run_id: "run-1",
      }),
    };
    const ranked = await rerankWithJudge(stub, "Describe your MFA controls.", hits, { rfp_id: null, correlation_id: "c1", db });
    expect(ranked.map((h) => h.content_item_id)).toEqual([...hits].reverse().map((h) => h.content_item_id));
    expect(ranked[0].score).toBe(hits.length);
    expect(ranked.at(-1)!.score).toBe(1);
    expect(ranked.map((h) => h.rank)).toEqual(hits.map((_, i) => i + 1));
  });
});
