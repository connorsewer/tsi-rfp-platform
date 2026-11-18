import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { contentHash, editContentItem } from "./edit";
import { acceptSuggestions, editAndApprove, openSuggestions, replaceEntry, setEntryRecheck, setEntryTags, setEntryType } from "./entry-acts";
import { recordTrustDecisionCore } from "./trust-decision-record";

function seed(over: Partial<typeof S.content_items.$inferInsert> = {}) {
  const db: Db = openDb(":memory:");
  const add = (title: string, body: string, more: Partial<typeof S.content_items.$inferInsert> = {}) =>
    db
      .insert(S.content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...more })
      .returning()
      .get().content_item_id;
  const id = add("MFA", "We use MFA.", over);
  return { db, id, add };
}

const itemOf = (db: Db, id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;
const eventsOf = (db: Db, type: string) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type as never)).all();

describe("an entry's own acts", () => {
  it("sets topics, line of business and type as events, leaving an approval in place", () => {
    const { db, id } = seed({ trust_status: "approved_trusted", domain_tags: ["pricing"] });
    expect(setEntryTags(db, { content_item_id: id, field: "topic", values: ["information_security"], actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(setEntryTags(db, { content_item_id: id, field: "lob", values: ["ARM", "HCRCM"], actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(setEntryType(db, { content_item_id: id, content_type: "policy_or_control", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const item = itemOf(db, id);
    expect(item).toMatchObject({ domain_tags: ["information_security"], line_of_business_tags: ["ARM", "HCRCM"], content_type: "policy_or_control", trust_status: "approved_trusted" });
    expect((item.metadata as { set_in_app: Record<string, unknown> }).set_in_app).toHaveProperty("content_type");
    expect(eventsOf(db, "content.retagged").map((e) => (e.metadata as { field: string }).field)).toEqual(["domain_tags", "line_of_business_tags", "content_type"]);
  });

  it("refuses an unknown tag, no change, and a document's type", () => {
    const { db, id, add } = seed();
    expect(setEntryTags(db, { content_item_id: id, field: "topic", values: ["astrology"], actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setEntryTags(db, { content_item_id: id, field: "topic", values: [], actor_id: "neil.brooks" }).ok).toBe(false);
    const doc = add("SOC 2 report", "", { content_type: "source_document", origin: "document_library" });
    expect(setEntryType(db, { content_item_id: doc, content_type: "fact", actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setEntryType(db, { content_item_id: id, content_type: "source_document", actor_id: "neil.brooks" }).ok).toBe(false);
  });

  it("adds the tagging pass's open suggestions", () => {
    const { db, id } = seed({ metadata: { enrichment: { topic_suggestion: { value: "pricing", probability: 0.77 }, lob_suggestion: { value: "ARM", probability: 0.9 } } } });
    expect(openSuggestions(itemOf(db, id))).toEqual({ topic: "pricing", lob: "ARM" });
    expect(acceptSuggestions(db, { content_item_id: id, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(itemOf(db, id)).toMatchObject({ domain_tags: ["pricing"], line_of_business_tags: ["ARM"] });
    expect(openSuggestions(itemOf(db, id))).toEqual({ topic: null, lob: null });
    expect(acceptSuggestions(db, { content_item_id: id, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("saves new words on an approved entry and approves them in one act, keeping its conditions", () => {
    const { db, id } = seed();
    recordTrustDecisionCore(db, { content_item_id: id, choice: "approve_conditions", conditions: "Canada only.", actor_id: "joana.x" });
    const r = editAndApprove(db, { content_item_id: id, body: "We use MFA for every user.", base_version: 1, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, version: 2 });
    expect(r.message).toContain("same conditions");
    const item = itemOf(db, id);
    expect(item).toMatchObject({ version: 2, trust_status: "approved_with_conditions", approver_id: "nikki.parker" });
    const last = db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, id)).all().at(-1)!;
    expect(last.note).toContain("Conditions: Canada only.");
  });

  it("only saves and approves an approved entry", () => {
    const { db, id } = seed();
    expect(editAndApprove(db, { content_item_id: id, body: "New", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(itemOf(db, id).version).toBe(1);
  });

  it("retires an entry as replaced by a newer one, and links it", () => {
    const { db, id, add } = seed({ trust_status: "approved_trusted" });
    const newer = add("MFA (2026)", "We use phishing-resistant MFA.", { trust_status: "approved_trusted" });
    expect(replaceEntry(db, { content_item_id: id, replacement_id: id, actor_id: "neil.brooks" }).ok).toBe(false);
    expect(replaceEntry(db, { content_item_id: id, replacement_id: newer, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const item = itemOf(db, id);
    expect(item.trust_status).toBe("superseded");
    expect(item.metadata).toMatchObject({ replaced_by: { id: newer, by: "nikki.parker" } });
    const last = db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, id)).all().at(-1)!;
    expect(last.note).toContain("MFA (2026)");
    promoteContentItem(db, { content_item_id: newer, to: "archived", actor_id: "neil.brooks", note: "gone" });
    const third = add("Other", "Other words.");
    expect(replaceEntry(db, { content_item_id: third, replacement_id: newer, actor_id: "neil.brooks" }).ok).toBe(false);
  });
});

describe("editing drops marks read from the old words", () => {
  it("keeps the folded variants and sets the rest aside with the version they were read at", () => {
    const { db, id } = seed({ metadata: { refine: { content_hash: "old", duplicate_of: "x", quality: ["placeholder"], variants: ["v1"] } } });
    expect(editContentItem(db, { content_item_id: id, body: "We use MFA everywhere.", actor_id: "nikki.parker" }).ok).toBe(true);
    const m = itemOf(db, id).metadata as { refine?: unknown; refine_before_edit?: { version: number; duplicate_of: string } };
    expect(m.refine).toEqual({ variants: ["v1"] });
    expect(m.refine_before_edit).toMatchObject({ version: 1, duplicate_of: "x" });
  });
});

describe("an entry's recheck date and cadence", () => {
  it("sets the next recheck date and the entry's own cadence, each as an event with both sides", () => {
    const { db, id } = seed({ trust_status: "approved_trusted", domain_tags: ["legal"], next_review_due_at: "2027-01-10T12:00:00.000Z" });
    const r = setEntryRecheck(db, { content_item_id: id, date: "2026-11-02", cadence: "quarterly", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Next recheck date saved. Schedule saved." });
    const item = itemOf(db, id);
    expect(item).toMatchObject({ next_review_due_at: "2026-11-02T12:00:00.000Z", review_cadence: "quarterly", trust_status: "approved_trusted" });
    expect((item.metadata as { set_in_app: Record<string, { by: string }> }).set_in_app).toMatchObject({ next_review_due_at: { by: "nikki.parker" }, review_cadence: { by: "nikki.parker" } });
    expect(eventsOf(db, "content.review_date_set")[0]).toMatchObject({ previous_state: "2027-01-10T12:00:00.000Z", new_state: "2026-11-02T12:00:00.000Z", actor_id: "nikki.parker" });
    expect(eventsOf(db, "content.review_cadence_set")[0]).toMatchObject({ previous_state: null, new_state: "quarterly", actor_id: "nikki.parker", related_object_id: id });
  });

  it("clears the cadence back to the policy's and leaves the date alone when it isn't given", () => {
    const { db, id } = seed({ trust_status: "approved_trusted", review_cadence: "monthly", next_review_due_at: "2026-10-01T12:00:00.000Z" });
    expect(setEntryRecheck(db, { content_item_id: id, cadence: null, actor_id: "nikki.parker" })).toMatchObject({ ok: true, message: "Schedule back to the policy's." });
    expect(itemOf(db, id)).toMatchObject({ review_cadence: null, next_review_due_at: "2026-10-01T12:00:00.000Z" });
    expect(eventsOf(db, "content.review_date_set")).toHaveLength(0);
    expect(eventsOf(db, "content.review_cadence_set")[0]).toMatchObject({ previous_state: "monthly", new_state: null });
  });

  it("refuses no change, a bad date, an unknown cadence, a document and an empty actor", () => {
    const { db, id, add } = seed({ trust_status: "approved_trusted", next_review_due_at: "2026-10-01T12:00:00.000Z" });
    expect(setEntryRecheck(db, { content_item_id: id, date: "2026-10-01", actor_id: "neil.brooks" })).toMatchObject({ ok: false, message: "Nothing changed." });
    expect(setEntryRecheck(db, { content_item_id: id, date: "next week", actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setEntryRecheck(db, { content_item_id: id, cadence: "per_use", actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setEntryRecheck(db, { content_item_id: id, date: "2026-12-01", actor_id: " " }).ok).toBe(false);
    const doc = add("Insurance certificate", "", { content_type: "attachment", origin: "document_library" });
    expect(setEntryRecheck(db, { content_item_id: doc, date: "2026-12-01", actor_id: "neil.brooks" }).ok).toBe(false);
    expect(db.select().from(S.workflow_events).all()).toHaveLength(0);
  });

  it("uses the entry's own cadence for the next date when it's approved again", () => {
    const { db, id } = seed({ trust_status: "review_needed", domain_tags: ["legal"] });
    setEntryRecheck(db, { content_item_id: id, cadence: "quarterly", actor_id: "nikki.parker" });
    promoteContentItem(db, { content_item_id: id, to: "approved_trusted", actor_id: "nikki.parker" });
    const item = itemOf(db, id);
    const months = (new Date(item.next_review_due_at!).getTime() - new Date(item.last_reviewed_at!).getTime()) / 86_400_000 / 30.4;
    expect(Math.round(months)).toBe(3);
  });
});
