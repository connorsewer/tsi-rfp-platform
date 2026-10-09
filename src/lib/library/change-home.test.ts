import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { changedEntries, mayDecide, placeChange, placeChangePreview, touchedEntries, waitingOnEntry } from "./change-home";

const NEIL = "neil.ortiz";

function setup() {
  const db = openDb(":memory:");
  const owner = db.insert(S.people).values({ name: "Joel Petersen" }).returning().get();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", line_of_business: "ARM" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe recovery rates.", normalized_requirement: "Describe recovery rates.", category: "other", source_label: "3.3" }).returning().get();
  const entry = db
    .insert(S.content_items)
    .values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "TSI has served carriers since 1970. We recover 31% of placements in year one.", origin: "responsive_export", content_hash: "r", owner_id: owner.person_id })
    .returning()
    .get();
  const other = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "History", content_text_or_reference: "TSI was founded in 1970.", origin: "responsive_export", content_hash: "h" }).returning().get();
  const base = `We recover 31% of placements in year one. [${entry.content_item_id}; ${other.content_item_id}]`;
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: base }).run();
  const batch = propose(db, {
    rfp_id: rfp.rfp_id,
    source: "word",
    actor_id: NEIL,
    proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: base, current_version: 1, proposed_text: base.replace("31%", "34%"), reason: "Updated figure", authors: [NEIL] }],
  });
  const change = db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, batch)).get()!;
  expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: NEIL, rfp_id: rfp.rfp_id })).toMatchObject({ ok: true });
  return { db, rfp, owner, entry, other, change_id: change.proposed_change_id };
}

describe("where an answer's change lives", () => {
  it("touches only the entries that read the changed words", () => {
    const rows = changedEntries("We recover 31% of placements.", "We recover 34% of placements.", [
      { content_item_id: "a", title: "A", body: "Year one: we recover 31% of placements.", owner_id: null, version: 1 },
      { content_item_id: "b", title: "B", body: "Founded in 1970.", owner_id: null, version: 1 },
    ]);
    expect(rows.map((r) => [r.content_item_id, r.next])).toEqual([["a", "Year one: we recover 34% of placements."]]);
  });

  it("names the touched entry and whether the person may update it", () => {
    const { db, owner, entry, change_id } = setup();
    expect(touchedEntries(db, change_id, { ids: [NEIL], role: "writer" })).toEqual([{ content_item_id: entry.content_item_id, title: "Recovery rates", owner_name: "Joel Petersen", can_update: false }]);
    expect(touchedEntries(db, change_id, { ids: [owner.person_id], role: "writer" })[0].can_update).toBe(true);
  });

  it("sends a non-owner's update to the owner, who alone accepts it", () => {
    const { db, owner, entry, change_id } = setup();
    const r = placeChange(db, { change_id, content_item_id: entry.content_item_id, home: "update", actor_id: NEIL, ids: [NEIL], role: "writer" });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("Sent to Joel Petersen") });
    const [sent] = waitingOnEntry(db, entry.content_item_id);
    expect(sent).toMatchObject({ source: "writer", rfp_id: null, proposed_text: "TSI has served carriers since 1970. We recover 34% of placements in year one." });
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry.content_item_id)).get()!.version).toBe(1);
    expect(mayDecide(db, sent.proposed_change_id, { ids: [NEIL], role: "writer" })).toBe(false);
    expect(mayDecide(db, sent.proposed_change_id, { ids: [owner.person_id], role: "writer" })).toBe(true);
  });

  it("writes the owner's update as the entry's next version", () => {
    const { db, owner, entry, change_id } = setup();
    expect(placeChange(db, { change_id, content_item_id: entry.content_item_id, home: "update", actor_id: owner.person_id, ids: [owner.person_id], role: "writer" })).toMatchObject({ ok: true });
    const now = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry.content_item_id)).get()!;
    expect(now).toMatchObject({ version: 2, content_text_or_reference: "TSI has served carriers since 1970. We recover 34% of placements in year one." });
  });

  it("adds a variant to the entry's family, tagged with the RFP's line of business", () => {
    const { db, entry, change_id } = setup();
    const r = placeChange(db, { change_id, content_item_id: entry.content_item_id, home: "variant", actor_id: NEIL, ids: [NEIL], role: "writer" });
    expect(r.ok).toBe(true);
    const variant = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, (r as { content_item_id: string }).content_item_id)).get()!;
    expect(variant.content_text_or_reference).toContain("34%");
    expect(variant.line_of_business_tags).toContain("ARM");
    expect(variant.metadata).toMatchObject({ family: { main_id: entry.content_item_id, size: 2 }, variant_of: entry.content_item_id });
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry.content_item_id)).get()!.metadata).toMatchObject({ family: { main_id: entry.content_item_id, size: 2 } });
  });

  it("refuses an entry the change never touched", () => {
    const { db, other, change_id } = setup();
    expect(placeChange(db, { change_id, content_item_id: other.content_item_id, home: "variant", actor_id: NEIL, ids: [NEIL], role: "writer" }).ok).toBe(false);
  });
});

// WO-ask step 2: the card for placing an answer's change in the library.
describe("a card for an answer's change in the library", () => {
  it("says what each home does for this person, and labels an unreviewed import's title as a document's words", () => {
    const { db, rfp, owner, entry, change_id } = setup();
    const on = { rfp_id: rfp.rfp_id, change_id, content_item_id: entry.content_item_id };
    const neil = { ids: [NEIL], role: "writer" as const };
    db.update(S.content_items).set({ trust_status: "approved_trusted" }).where(eq(S.content_items.content_item_id, entry.content_item_id)).run();
    expect(placeChangePreview(db, { ...on, home: "variant" }, neil)).toMatchObject({ says: 'Add a variant of "Recovery rates" with the answer\'s words, starting unreviewed', versions: { [`content_items:${entry.content_item_id}`]: 1 } });
    expect(placeChangePreview(db, { ...on, home: "update" }, neil)).toMatchObject({ says: 'Send Joel Petersen the answer\'s words for "Recovery rates", to accept' });
    expect(placeChangePreview(db, { ...on, home: "update" }, { ids: [owner.person_id], role: "writer" })).toMatchObject({ says: 'Save "Recovery rates" as version 2, with the answer\'s words' });
    expect(placeChangePreview(db, { ...on, home: "update" }, neil)).not.toHaveProperty("from");

    db.update(S.content_items).set({ trust_status: "imported_unreviewed" }).where(eq(S.content_items.content_item_id, entry.content_item_id)).run();
    expect(placeChangePreview(db, { ...on, home: "variant" }, neil)).toMatchObject({ from: "library_import" });
  });

  it("refuses a change on another RFP, and an entry the change doesn't reach", () => {
    const { db, rfp, other, change_id, entry } = setup();
    const neil = { ids: [NEIL], role: "writer" as const };
    expect(placeChangePreview(db, { rfp_id: "another-rfp", change_id, content_item_id: entry.content_item_id, home: "variant" }, neil)).toMatchObject({ code: "invalid_input", message: "That change isn't accepted on an answer on this RFP, so it has no entry to place." });
    expect(placeChangePreview(db, { rfp_id: rfp.rfp_id, change_id, content_item_id: other.content_item_id, home: "variant" }, neil)).toMatchObject({ code: "invalid_input", message: "The entry doesn't read the words this change replaced." });
  });
});
