import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { rerankWithJudge } from "@/lib/retrieve/rerank";
import type { SearchHit } from "@/lib/retrieve/search";
import { sentBefore, sentBeforeSince } from "./sent-before";

const NOW = new Date("2026-11-04T12:00:00Z");
const LICENSES =
  "TSI maintains collection agency licenses and registrations in every state that requires them, tracked by a dedicated licensing team that renews each one before it lapses and reports status to compliance every month.";

function entry(db: Db, title: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: LICENSES, content_hash: `h-${title}`, origin: "responsive_export", ...extra })
    .returning()
    .get().content_item_id;
}

let n = 0;
function shipped(db: Db, item: string, bid: string, on: string, match: "same" | "newer" = "same") {
  n++;
  db.insert(S.shipped_answers)
    .values({ bid_key: `Government/${bid}`, buyer: bid, shipped_on: on, kind: "question", question: `Q${n}`, answer_text: LICENSES, piece_hash: `p${n}`, source_file: `${bid}.docx`, ordinal: n, content_item_id: item, match })
    .run();
}

function sentRfp(db: Db, item: string, due: string, text: string, status: "approved" | "drafted" = "approved") {
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: `Bid ${due}`, issuer_name: "Buyer", lifecycle_state: "won_closed", submission_deadline: `${due}T16:00:00.000Z` }).returning().get().rfp_id;
  const requirement_id = db.insert(S.requirements).values({ rfp_id, requirement_text: "Licenses?", normalized_requirement: "licenses", category: "compliance" }).returning().get().requirement_id;
  db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: text, status, source_content_item_ids: [item] }).run();
}

describe("Sent before (D-378)", () => {
  it("needs two bids inside the last twelve months that sent the entry's words", () => {
    const db = openDb(":memory:");
    const two = entry(db, "two");
    shipped(db, two, "Denver", "2026-03-01");
    shipped(db, two, "Oakland", "2026-08-15");
    const one = entry(db, "one");
    shipped(db, one, "Denver", "2026-03-01");
    shipped(db, one, "Denver", "2026-03-01");
    const old = entry(db, "old");
    shipped(db, old, "Denver", "2025-10-01");
    shipped(db, old, "Oakland", "2026-08-15");
    const reworded = entry(db, "reworded");
    shipped(db, reworded, "Denver", "2026-03-01", "newer");
    shipped(db, reworded, "Oakland", "2026-08-15", "newer");

    expect(sentBeforeSince(NOW)).toBe("2025-11-04");
    const out = sentBefore(db, { now: NOW });
    expect([...out.keys()]).toEqual([two]);
    expect(out.get(two)).toMatchObject({ bids: 2, last: "2026-08-15" });
  });

  it("counts an RFP sent from Signet only when its approved answer holds the entry's words", () => {
    const db = openDb(":memory:");
    const item = entry(db, "in app");
    shipped(db, item, "Denver", "2026-03-01");
    sentRfp(db, item, "2026-10-01", "Short version: we hold the licenses.");
    sentRfp(db, item, "2026-10-02", LICENSES, "drafted");
    expect(sentBefore(db, { now: NOW }).has(item)).toBe(false);
    sentRfp(db, item, "2026-10-20", `As our proposal says: ${LICENSES}`);
    expect(sentBefore(db, { now: NOW }).get(item)).toMatchObject({ bids: 2, last: "2026-10-20" });
  });

  it("D-613: an approved version replaced by a newer draft does not count", () => {
    const db = openDb(":memory:");
    const item = entry(db, "redrafted");
    shipped(db, item, "Denver", "2026-03-01");
    sentRfp(db, item, "2026-10-20", LICENSES);
    expect(sentBefore(db, { now: NOW }).has(item)).toBe(true);
    const v1 = db.select().from(S.response_items).get()!;
    db.insert(S.response_items).values({ rfp_id: v1.rfp_id, requirement_id: v1.requirement_id, version: 2, response_text: "Different words.", status: "drafted", source_content_item_ids: [item] }).run();
    expect(sentBefore(db, { now: NOW }).has(item)).toBe(false);
  });

  it("never counts a practice RFP, nor a bid on the day a person changed the words", () => {
    const db = openDb(":memory:");
    const item = entry(db, "practice");
    shipped(db, item, "Denver", "2026-03-01");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice", issuer_name: "Buyer", lifecycle_state: "won_closed", submission_deadline: "2026-09-01T16:00:00.000Z" }).returning().get().rfp_id;
    db.insert(S.practice_rfps).values({ rfp_id, actor_id: "joana.neal" }).run();
    n++;
    db.insert(S.shipped_answers).values({ rfp_id, bid_key: "Practice", buyer: "Buyer", shipped_on: "2026-09-01", kind: "question", question: `Q${n}`, answer_text: LICENSES, piece_hash: `p${n}`, source_file: "p.docx", ordinal: n, content_item_id: item, match: "same" }).run();
    expect(sentBefore(db, { now: NOW }).has(item)).toBe(false);

    const sameDay = entry(db, "same day");
    shipped(db, sameDay, "Denver", "2026-03-01");
    shipped(db, sameDay, "Oakland", "2026-08-15");
    db.insert(S.content_item_versions).values({ content_item_id: sameDay, version: 2, title: "same day", body: LICENSES, content_hash: "h3", actor_id: "nikki.parker", via: "app", created_at: "2026-08-15T16:00:00Z" }).run();
    expect(sentBefore(db, { now: NOW }).has(sameDay)).toBe(false);
  });

  it("is never an approved, sent-back or flagged entry, nor one whose words changed after the bids", () => {
    const db = openDb(":memory:");
    const approved = entry(db, "approved", { trust_status: "approved_trusted" });
    const sentBack = entry(db, "sent back", { trust_status: "review_needed" });
    const folded = entry(db, "folded", { metadata: { refine: { duplicate_of: "x" } } });
    const oneClient = entry(db, "one client", { metadata: { one_client: { value: true, by: "neil.carter", at: "2026-10-01" } } });
    const edited = entry(db, "edited");
    for (const id of [approved, sentBack, folded, oneClient, edited]) {
      shipped(db, id, "Denver", "2026-03-01");
      shipped(db, id, "Oakland", "2026-08-15");
    }
    db.insert(S.content_item_versions).values({ content_item_id: edited, version: 2, title: "edited", body: "New words.", content_hash: "h2", actor_id: "nikki.parker", via: "app" }).run();
    expect([...sentBefore(db, { now: NOW }).keys()]).toEqual([]);
  });

  it("lifts a Sent before entry above an unreviewed one the fact checker read the same, and below an approved one", async () => {
    const db = openDb(":memory:");
    const plain = entry(db, "plain");
    const proven = entry(db, "proven");
    const approved = entry(db, "approved", { trust_status: "approved_trusted" });
    shipped(db, proven, "Denver", new Date().toISOString().slice(0, 10));
    shipped(db, proven, "Oakland", new Date().toISOString().slice(0, 10));
    const hit = (id: string, title: string, trust_status: string, lexical_rank: number): SearchHit => ({ content_item_id: id, title, content_hash: id, trust_status, usage_count: 0, origin: "responsive_export", line_of_business_tags: [], domain_tags: [], lexical_rank, score: null, snippet: "" });
    const result: JudgeResult = {
      adapter: "typesafe",
      calibrated: true,
      answers: ["c1", "c2", "c3"].map((id) => ({ kind: "score" as const, id, score: 4 })),
      usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
      ai_run_id: "run-1",
    };
    const ranked = await rerankWithJudge({ judge: async () => result }, "Which licenses do you hold?", [hit(plain, "plain", "imported_unreviewed", 1), hit(proven, "proven", "imported_unreviewed", 2), hit(approved, "approved", "approved_trusted", 3)], {
      rfp_id: null,
      correlation_id: "c",
      db,
      mode: "scale",
    });
    expect(ranked.map((h) => h.title)).toEqual(["approved", "proven", "plain"]);
    expect(ranked.map((h) => h.score)).toEqual([4, 4, 4]);
  });
});
