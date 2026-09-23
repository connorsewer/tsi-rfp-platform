import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { searchContent } from "@/lib/retrieve/search";
import { createReviewRequest, recordReview, resolveReviewLink } from "@/lib/review/review-links";
import { contentHash, contentVersions, createContentItem, editContentItem } from "./edit";

function seed() {
  const db: Db = openDb(":memory:");
  const item = db
    .insert(S.content_items)
    .values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "We use MFA.", content_hash: contentHash("MFA", "We use MFA."), origin: "responsive_export", origin_ref: "42", domain_tags: ["information_security"] })
    .returning()
    .get();
  return { db, id: item.content_item_id };
}

const itemOf = (db: Db, id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;
const eventsOf = (db: Db, type: string) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type as never)).all();

describe("library edits", () => {
  it("writes the next version, keeps the imported words as version 1, and records the editor", () => {
    const { db, id } = seed();
    const r = editContentItem(db, { content_item_id: id, body: "We use MFA for every user, including admins.", actor_id: "nikki.parker", note: "Covers admins" });
    expect(r.ok).toBe(true);
    const item = itemOf(db, id);
    expect(item).toMatchObject({ version: 2, content_text_or_reference: "We use MFA for every user, including admins.", content_hash: contentHash("MFA", "We use MFA for every user, including admins.") });
    expect(item.metadata).toMatchObject({ edited_in_app: { version: 2, by: "nikki.parker" } });
    const versions = contentVersions(db, id);
    expect(versions.map((v) => [v.version, v.via, v.actor_id, v.body])).toEqual([
      [1, "import", "retrieve.import", "We use MFA."],
      [2, "app", "nikki.parker", "We use MFA for every user, including admins."],
    ]);
    const [event] = eventsOf(db, "content.edited");
    expect(event).toMatchObject({ actor_type: "user", actor_id: "nikki.parker", reason: "Covers admins", related_object_id: id });
  });

  it("refuses an empty edit, an unchanged edit, and a stale base version, writing nothing", () => {
    const { db, id } = seed();
    expect(editContentItem(db, { content_item_id: id, body: "  ", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(editContentItem(db, { content_item_id: id, body: "We use MFA.", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(editContentItem(db, { content_item_id: id, body: "New", actor_id: "nikki.parker", base_version: 3 })).toMatchObject({ ok: false });
    expect(editContentItem(db, { content_item_id: id, body: "New", actor_id: "" }).ok).toBe(false);
    expect(contentVersions(db, id)).toHaveLength(0);
    expect(itemOf(db, id).version).toBe(1);
  });

  it("sends an approved entry back to review, as the person who edited it", () => {
    const { db, id } = seed();
    promoteContentItem(db, { content_item_id: id, to: "approved_trusted", actor_id: "joana.x" });
    const r = editContentItem(db, { content_item_id: id, body: "We use MFA everywhere.", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, demoted: true });
    expect(itemOf(db, id).trust_status).toBe("review_needed");
    const ledger = db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, id)).all();
    expect(ledger.at(-1)).toMatchObject({ from_trust_status: "approved_trusted", to_trust_status: "review_needed", actor_id: "nikki.parker" });
    expect(eventsOf(db, "content.trust_status_changed").at(-1)).toMatchObject({ actor_type: "user", new_state: "review_needed" });
  });

  it("never raises trust: an unreviewed entry stays unreviewed", () => {
    const { db, id } = seed();
    expect(editContentItem(db, { content_item_id: id, body: "Edited.", actor_id: "nikki.parker" })).toMatchObject({ ok: true, demoted: false });
    expect(itemOf(db, id).trust_status).toBe("imported_unreviewed");
  });

  it("keeps search in step with the new words", () => {
    const { db, id } = seed();
    editContentItem(db, { content_item_id: id, body: "Hardware tokens and authenticator apps.", actor_id: "nikki.parker" });
    expect(searchContent(db, { query: "authenticator", limit: 5 }).map((h) => h.content_item_id)).toContain(id);
  });

  it("creates a hand-written entry as version 1, unreviewed, searchable", () => {
    const { db } = seed();
    const r = createContentItem(db, { title: "Single sign-on", body: "TSI supports SAML 2.0 single sign-on.", domain_tags: ["information_security"], actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(r.item).toMatchObject({ origin: "manual", trust_status: "imported_unreviewed", version: 1 });
    expect(contentVersions(db, r.item.content_item_id).map((v) => [v.version, v.via, v.actor_id])).toEqual([[1, "app", "nikki.parker"]]);
    expect(eventsOf(db, "content.created")).toHaveLength(1);
    expect(searchContent(db, { query: "SAML", limit: 5 }).map((h) => h.content_item_id)).toContain(r.item.content_item_id);
    expect(createContentItem(db, { title: "", body: "x", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("library review links carry a version", () => {
  function withReviewer() {
    const s = seed();
    const dani = s.db.insert(S.people).values({ name: "Dani Smathers" }).returning().get();
    const link = createReviewRequest(s.db, { target_type: "content_item", target_id: s.id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker" });
    if (!link.ok) throw new Error(link.message);
    return { ...s, dani, link };
  }

  it("an edit through the link writes the entry's next version as the reviewer, and never promotes", () => {
    const { db, id, dani, link } = withReviewer();
    expect(link.request.version).toBe(1);
    const r = recordReview(db, { token: link.token, action: "edit_and_approve", edited_text: "We use MFA with FIDO2 keys.", reason: "Current method" });
    expect(r.ok).toBe(true);
    const item = itemOf(db, id);
    expect(item).toMatchObject({ version: 2, content_text_or_reference: "We use MFA with FIDO2 keys.", trust_status: "imported_unreviewed" });
    expect(contentVersions(db, id).at(-1)).toMatchObject({ via: "review_link", actor_id: dani.person_id, note: "Current method", related_object_id: link.request.review_id });
  });

  it("an edit in the app after the link was made supersedes it", () => {
    const { db, id, link } = withReviewer();
    editContentItem(db, { content_item_id: id, body: "Changed first.", actor_id: "nikki.parker" });
    const state = resolveReviewLink(db, link.token);
    expect(state.state === "open" && state.superseded?.latest_version).toBe(2);
    expect(recordReview(db, { token: link.token, action: "approve_accurate" }).ok).toBe(false);
  });
});
