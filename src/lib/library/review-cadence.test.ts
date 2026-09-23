import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { libraryReviewQueue } from "@/lib/today/detail";
import { openActs } from "@/lib/today/acts";
import { cadenceMonths, recheckDue, rechecksDue } from "./review-cadence";

const NOW = new Date("2026-09-23T15:00:00Z");

function item(db: Db, title: string, over: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "fact", content_text_or_reference: title, content_hash: title, origin: "kb_wiki", trust_status: "approved_trusted", ...over })
    .returning()
    .get();
}

describe("recheck cadence", () => {
  it("uses the shortest cadence among an item's subject areas, else a year", () => {
    expect(cadenceMonths(["pricing", "legal"])).toBe(6);
    expect(cadenceMonths(["legal"])).toBe(12);
    expect(cadenceMonths([])).toBe(12);
  });

  it("dates a recheck from the item's own date, else its last review plus the cadence", () => {
    expect(recheckDue({ next_review_due_at: "2026-10-01", last_reviewed_at: "2026-01-01T00:00:00.000Z", domain_tags: [] })).toBe("2026-10-01");
    expect(recheckDue({ next_review_due_at: null, last_reviewed_at: "2026-03-10T00:00:00.000Z", domain_tags: ["pricing"] })).toBe("2026-09-10T00:00:00.000Z");
    expect(recheckDue({ next_review_due_at: null, last_reviewed_at: null, domain_tags: [] })).toBeNull();
  });
});

describe("rechecks due", () => {
  it("lists approved answers past due or due within two weeks, and leaves documents and unapproved items out", () => {
    const db = openDb(":memory:");
    item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Headcount", { domain_tags: ["company_information"], next_review_due_at: "2026-10-01" });
    item(db, "History", { domain_tags: ["company_information"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Draft", { trust_status: "review_needed", next_review_due_at: "2026-01-01" });
    item(db, "COI", { content_type: "attachment", origin: "document_library", next_review_due_at: "2026-09-01" });
    expect(rechecksDue(db, NOW).map((i) => [i.title, i.overdue])).toEqual([["Rates", true], ["Headcount", false]]);
  });

  it("gives the recheck to the owner, else to whoever covers the subject area", () => {
    const db = openDb(":memory:");
    const shivam = db.insert(S.people).values({ name: "Shivam Raykhere" }).returning().get();
    db.insert(S.domain_owners).values({ person_id: shivam.person_id, domain: "pricing", role_type: "primary" }).run();
    item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Owned", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z", owner_id: "writer.one" });
    expect(rechecksDue(db, NOW).map((i) => [i.title, i.owner_id])).toEqual([["Owned", "writer.one"], ["Rates", shivam.person_id]]);
    expect(openActs(db, shivam.person_id, NOW).find((a) => a.kind === "recheck_library")?.title).toBe("Recheck 1 library answer");
  });

  it("puts every due answer in one act, and approving again restamps the date and closes it", () => {
    const db = openDb(":memory:");
    const rates = item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    const [act] = openActs(db, DEMO_ACTOR_ID, NOW).filter((a) => a.kind === "recheck_library");
    expect(act).toMatchObject({ title: "Recheck 1 library answer", objectLabel: "Library · 1 past due", formKind: "library_review" });
    expect(libraryReviewQueue(db, act.id, DEMO_ACTOR_ID).items.map((i) => i.title)).toEqual(["Rates"]);

    expect(recordTrustDecisionCore(db, { content_item_id: rates.content_item_id, choice: "approve_trusted", actor_id: DEMO_ACTOR_ID }).ok).toBe(true);
    const row = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, rates.content_item_id)).get()!;
    expect(Date.parse(row.next_review_due_at!) - Date.parse(row.last_reviewed_at!)).toBeGreaterThan(180 * 86_400_000);
    expect(rechecksDue(db)).toEqual([]);
  });
});
