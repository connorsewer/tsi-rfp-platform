import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision-record";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { libraryReviewQueue } from "@/lib/today/detail";
import { openActs } from "@/lib/today/acts";
import { cadenceMonths, cadenceWords, recheckDue, rechecksDue } from "./review-cadence";
import { teamViewer } from "@/lib/today/viewer";
import { peopleViewer } from "@/lib/today/viewer";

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
    expect(recheckDue({ next_review_due_at: "2026-10-01T12:00:00.000Z", last_reviewed_at: "2026-01-01T00:00:00.000Z", domain_tags: [] })).toBe("2026-10-01T12:00:00.000Z");
    expect(recheckDue({ next_review_due_at: null, last_reviewed_at: "2026-03-10T00:00:00.000Z", domain_tags: ["pricing"] })).toBe("2026-09-10T00:00:00.000Z");
    expect(recheckDue({ next_review_due_at: null, last_reviewed_at: null, domain_tags: [] })).toBeNull();
  });

  it("lets an entry's own cadence win over its subject areas'", () => {
    expect(cadenceMonths(["pricing"], "monthly")).toBe(1);
    expect(cadenceMonths(["legal"], "quarterly")).toBe(3);
    // Stored values that aren't a period keep the policy's.
    expect(cadenceMonths(["pricing"], "event_driven")).toBe(6);
    expect(cadenceMonths(["pricing"], null)).toBe(6);
    expect(recheckDue({ next_review_due_at: null, last_reviewed_at: "2026-03-10T00:00:00.000Z", domain_tags: ["pricing"], review_cadence: "quarterly" })).toBe("2026-06-10T00:00:00.000Z");
    expect(cadenceWords(1)).toBe("Every month");
    expect(cadenceWords(6)).toBe("Every 6 months");
    expect(cadenceWords(12)).toBe("Every year");
  });
});

describe("rechecks due", () => {
  it("lists approved answers past due or due within two weeks, and leaves documents and unapproved items out", () => {
    const db = openDb(":memory:");
    item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Headcount", { domain_tags: ["company_information"], next_review_due_at: "2026-10-01T12:00:00.000Z" });
    item(db, "History", { domain_tags: ["company_information"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Draft", { trust_status: "review_needed", next_review_due_at: "2026-01-01T12:00:00.000Z" });
    item(db, "COI", { content_type: "attachment", origin: "document_library", next_review_due_at: "2026-09-01T12:00:00.000Z" });
    expect(rechecksDue(db, NOW).map((i) => [i.title, i.overdue])).toEqual([["Rates", true], ["Headcount", false]]);
  });

  it("gives the recheck to the owner, else to whoever covers the subject area", () => {
    const db = openDb(":memory:");
    const shivam = db.insert(S.people).values({ name: "Shivam Raykhere" }).returning().get();
    db.insert(S.domain_owners).values({ person_id: shivam.person_id, domain: "pricing", role_type: "primary" }).run();
    item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    item(db, "Owned", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z", owner_id: "writer.one" });
    expect(rechecksDue(db, NOW).map((i) => [i.title, i.owner_id])).toEqual([["Owned", "writer.one"], ["Rates", shivam.person_id]]);
    expect(openActs(db, peopleViewer([shivam.person_id]), NOW).find((a) => a.kind === "recheck_library")?.title).toBe("Recheck 1 library answer");
  });

  it("puts every due answer in one act, and approving again restamps the date and closes it", () => {
    const db = openDb(":memory:");
    const rates = item(db, "Rates", { domain_tags: ["pricing"], last_reviewed_at: "2026-03-01T00:00:00.000Z" });
    const [act] = openActs(db, teamViewer(), NOW).filter((a) => a.kind === "recheck_library");
    expect(act).toMatchObject({ title: "Recheck 1 library answer", objectLabel: "Library · 1 late", formKind: "library_review" });
    expect(libraryReviewQueue(db, act.id, DEMO_ACTOR_ID).items.map((i) => i.title)).toEqual(["Rates"]);

    expect(recordTrustDecisionCore(db, { content_item_id: rates.content_item_id, choice: "approve_trusted", note: "Rates checked for this year", actor_id: DEMO_ACTOR_ID }).ok).toBe(true);
    const row = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, rates.content_item_id)).get()!;
    expect(Date.parse(row.next_review_due_at!) - Date.parse(row.last_reviewed_at!)).toBeGreaterThan(180 * 86_400_000);
    expect(rechecksDue(db)).toEqual([]);
  });

  it("brings an answer round early after a rework mark or an out-of-date read, until it is approved again (D-028)", () => {
    const db = openDb(":memory:");
    const reviewed = "2026-09-01T00:00:00.000Z";
    const soc = item(db, "SOC 2 report", { domain_tags: ["information_security"], last_reviewed_at: reviewed, next_review_due_at: "2027-09-01T12:00:00.000Z" });
    item(db, "Office count", { domain_tags: ["company_information"], last_reviewed_at: reviewed, next_review_due_at: "2027-09-01T12:00:00.000Z", metadata: { enrichment: { out_of_date: true, at: "2026-09-10T00:00:00.000Z" } } });
    item(db, "Old flag", { last_reviewed_at: reviewed, next_review_due_at: "2027-09-01T12:00:00.000Z", metadata: { enrichment: { out_of_date: true, at: "2026-08-01T00:00:00.000Z" } } });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI collections", issuer_name: "SGI" }).returning().get();
    const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "SOC 2?", normalized_requirement: "soc 2", category: "security" }).returning().get();
    const answer = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "Yes.", status: "approved", source_content_item_ids: [soc.content_item_id] }).returning().get();
    db.insert(S.answer_outcome_marks).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_item_id: answer.response_item_id, mark: "rework", note: "The report date was a year old.", marked_by: DEMO_ACTOR_ID, marked_at: "2026-09-15T00:00:00.000Z" }).run();

    expect(rechecksDue(db, NOW).map((i) => [i.title, i.why])).toEqual([
      ["Office count", "The fact checker reads it as out of date"],
      ["SOC 2 report", "Marked for rework on SGI collections: The report date was a year old"],
    ]);
    const [act] = openActs(db, teamViewer(), NOW).filter((a) => a.kind === "recheck_library");
    expect(act.objectLabel).toBe("Library · 2 flagged");
    expect(libraryReviewQueue(db, act.id, DEMO_ACTOR_ID).items[1].facts[0]).toEqual(["Why now", "Marked for rework on SGI collections: The report date was a year old"]);

    // A later reuse mark on the same answer takes the rework back.
    db.insert(S.answer_outcome_marks).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_item_id: answer.response_item_id, mark: "reuse", marked_by: DEMO_ACTOR_ID, marked_at: "2026-09-16T00:00:00.000Z" }).run();
    expect(rechecksDue(db, NOW).map((i) => i.title)).toEqual(["Office count"]);
  });
});
