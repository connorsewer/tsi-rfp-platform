import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { railCounts } from "@/lib/shell/counts";
import { openActs } from "@/lib/today/acts";
import { isRetired } from "./facets";
import { loadLibraryRows } from "./load";
import { REVIEW_COUNT_WORDS, reviewCount, topReviewLine } from "./progress";
import { libraryReviewProgress, libraryToReview } from "./review-progress";
import { reviewQueue } from "./review-queue";
import { actorId } from "@/lib/people/ids";

const NOW = new Date("2026-10-19T12:00:00Z");
const KEEPER = { ids: [actorId("nikki.parker")], keeper: true };

type Item = typeof S.content_items.$inferInsert;
const item = (title: string, trust: Item["trust_status"], extra: Partial<Item> = {}): Item => ({
  title,
  content_type: "atomic_answer",
  content_text_or_reference: `${title} words`,
  content_hash: title,
  origin: "responsive_export",
  trust_status: trust,
  ...extra,
});

/** Every state the count reads, and the edges where a hand-written count would drift from the queue. */
function seed() {
  const db = openDb(":memory:");
  db.insert(S.content_items)
    .values([
      item("approved", "approved_trusted", { usage_count: 50 }),
      item("conditions", "approved_with_conditions", { usage_count: 40 }),
      item("sent back", "review_needed", { usage_count: 30 }),
      item("sent back, folded", "review_needed", { metadata: { refine: { duplicate_of: "x" } } }),
      item("stale", "stale", { usage_count: 20 }),
      item("unreviewed", "imported_unreviewed", { usage_count: 10 }),
      item("unreviewed 2", "imported_unreviewed"),
      item("unreviewed, empty", "imported_unreviewed", { metadata: { refine: { quality: ["empty"] } } }),
      item("unreviewed, folded", "imported_unreviewed", { metadata: { refine: { duplicate_of: "x" } } }),
      item("unreviewed fact", "imported_unreviewed", { content_type: "fact" }),
      item("fact on the answers shelf", "imported_unreviewed", { content_type: "fact", metadata: { shelf: "answers" } }),
      item("answer on another shelf", "imported_unreviewed", { metadata: { shelf: "knowledge" } }),
      item("archived", "archived", { usage_count: 999 }),
      item("reference", "reference_only"),
    ])
    .run();
  return db;
}

describe("libraryReviewProgress", () => {
  it("is the review queue's count, and Entries' trust counts, in one set of numbers", () => {
    const db = seed();
    const p = libraryReviewProgress(db);
    const rows = loadLibraryRows(db);
    const live = rows.filter((r) => !isRetired(r));
    const at = (trust: string) => live.filter((r) => r.trust === trust).length;
    // To review is exactly the queue Library › To review lists.
    expect(p.toReview).toBe(reviewQueue(db, "all", rows).counts.all);
    expect(p.toReview).toBe(6);
    // The trust-state numbers are what Entries' Trust facet counts (entries in circulation).
    expect(p).toMatchObject({ inReview: at("review_needed"), unreviewed: at("imported_unreviewed"), stale: at("stale") });
    expect(p.approved).toBe(at("approved_trusted") + at("approved_with_conditions"));
    // The top-100 pool is the one To review's "Most used" view counts from.
    expect(p.top).toEqual({ size: reviewQueue(db, "all", rows).top, reviewed: 3 });
    expect(p.top.size).toBe(11);
  });

  it("moves as soon as a review is recorded, though the count is kept between reads (D-555)", () => {
    const db = seed();
    const before = libraryReviewProgress(db);
    db.update(S.content_items).set({ trust_status: "approved_trusted" }).where(eq(S.content_items.title, "stale")).run();
    const after = libraryReviewProgress(db);
    expect(after.toReview).toBe(before.toReview - 1);
    expect(after.approved).toBe(before.approved + 1);
  });

  it("gives the side menu the same to-review count without building the Library list", () => {
    const db = seed();
    expect(libraryToReview(db)).toBe(libraryReviewProgress(db).toReview);
    // Each kind of entry the rule counts or leaves out, moved one at a time.
    const moves: Array<[string, Partial<Item>]> = [
      ["approved", { trust_status: "review_needed" }],
      ["unreviewed 2", { metadata: { refine: { quality: ["pointer_only"] } } }],
      ["answer on another shelf", { metadata: { shelf: "answers" } }],
      ["unreviewed fact", { trust_status: "stale" }],
      ["sent back", { trust_status: "approved_trusted" }],
    ];
    for (const [title, set] of moves) {
      db.update(S.content_items).set(set).where(eq(S.content_items.title, title)).run();
      expect(libraryToReview(db), title).toBe(libraryReviewProgress(db).toReview);
    }
  });

  it("is the number on the To review tab and in Today's top-100 row", () => {
    const db = seed();
    const p = libraryReviewProgress(db);
    expect(railCounts(db, KEEPER, NOW).review).toBe(p.toReview);
    const act = openActs(db, KEEPER, NOW).find((a) => a.id === "library_review:top100")!;
    expect(act.objectLabel).toBe(`Library · ${topReviewLine(p)}`);
    expect(act.objectLabel).toBe("Library · 3 of 11 reviewed · 6 to review");
    expect(act.evidenceSummary).toContain(reviewCount(p.toReview, "toReview"));
  });
});

describe("every library review count reads the one selector, in its words", () => {
  const src = (path: string) => readFileSync(path, "utf8");
  const surfaces = {
    today: "src/lib/today/acts.ts",
    toReviewTab: "src/lib/shell/counts.ts",
    toReviewPage: "src/app/content/review/page.tsx",
    entries: "src/app/content/page.tsx",
  };

  it.each(Object.entries(surfaces))("%s calls libraryReviewProgress or its to-review count", (_, path) => {
    expect(src(path)).toMatch(/libraryReviewProgress\(db\)|libraryToReview\(db\)/);
  });

  it("draws Entries' count line and To review's facts line with the shared words", () => {
    const strip = src("src/components/library/health-strip.tsx");
    for (const w of ["approved", "unreviewed", "stale"]) expect(strip).toContain(`reviewCount(progress.${w}, "${w}")`);
    expect(src(surfaces.toReviewPage)).toContain(`reviewCount(total, "toReview")`);
  });

  it("never calls a library review count \"waiting\"", () => {
    expect(Object.values(REVIEW_COUNT_WORDS)).not.toContain("waiting");
    expect(src(surfaces.toReviewPage)).not.toMatch(/\bwaiting\b/);
    const today = src(surfaces.today);
    const libraryAct = today.slice(today.indexOf("function libraryReview("), today.indexOf("// D-155"));
    expect(libraryAct).not.toMatch(/waiting/);
  });
});
