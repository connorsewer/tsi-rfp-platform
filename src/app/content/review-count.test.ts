import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import LibraryPage from "./page";
import ReviewPage from "./review/page";

const open = vi.hoisted(() => ({ db: null as unknown }));
const viewer = { personId: "p-1", actorId: "wren.writer", name: "Wren Writer", role: "writer" };
vi.mock("@/lib/domain/db", async (orig) => ({ ...(await orig<object>()), getDb: () => open.db }));
vi.mock("@/lib/shell/me", async (orig) => ({ ...(await orig<object>()), me: async () => viewer, shownMe: async () => viewer, currentMe: async () => viewer }));
vi.mock("@/lib/shell/viewer-zone", () => ({ showViewerTimes: async () => "UTC" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }),
  usePathname: () => "/content",
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * Two approved, one sent back, three unreviewed and one stale: five to review. The folded copy is unreviewed too, but the
 * shared rule leaves it out, so a page that counts by trust state alone says six.
 */
function seed(): Db {
  const db = openDb(":memory:");
  const trust = ["approved_trusted", "approved_with_conditions", "review_needed", "imported_unreviewed", "imported_unreviewed", "imported_unreviewed", "stale"] as const;
  db.insert(S.content_items)
    .values(trust.map((trust_status, i) => ({ title: `Entry ${i}`, content_type: "atomic_answer" as const, content_text_or_reference: `Words ${i}`, content_hash: `h${i}`, origin: "responsive_export" as const, trust_status })))
    .run();
  db.insert(S.content_items)
    .values({ title: "Folded copy", content_type: "atomic_answer", content_text_or_reference: "Words 3", content_hash: "folded", origin: "responsive_export", trust_status: "imported_unreviewed", metadata: { refine: { duplicate_of: "x" } } })
    .run();
  return db;
}

/** The words a person reads on the page. */
async function words(page: Promise<ReactElement>) {
  return renderToStaticMarkup(createElement(NuqsTestingAdapter, null, await page)).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
}
const at = { params: Promise.resolve({}), searchParams: Promise.resolve({}) };

describe("the library review count on its pages", () => {
  it("Entries' count line says each trust state's number in the shared words", async () => {
    open.db = seed();
    expect(await words(LibraryPage(at))).toContain("7 entries · 2 approved · 1 in review · 3 unreviewed · 1 stale");
  });

  it("To review's count line says the one to-review count, and never calls it waiting", async () => {
    const db = seed();
    open.db = db;
    const said = await words(ReviewPage(at));
    expect(libraryReviewProgress(db).toReview).toBe(5);
    expect(said).toContain("5 to review · 3 unreviewed");
    expect(said).not.toMatch(/\bwaiting\b/);
  });
});
