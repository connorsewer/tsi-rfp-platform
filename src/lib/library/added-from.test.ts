import { describe, expect, it, vi } from "vitest";
import { policy } from "@/config/policy";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { addedFromOf } from "./added-from";
import { bulkTrustDecision } from "./bulk";
import { bidNames, bidValue } from "./bid-facet";
import { createContentItem, editContentItem } from "./edit";
import { facetCounts, filterRows, parseLibraryParams } from "./facets";
import { loadLibraryRows } from "./load";

/** D-643: Added from bid is the bid whose From RFPs card made the entry, never a bid that only quoted it (D-616 Bid). */

const NOW = new Date("2026-12-18T12:00:00Z");
const WRITER = "writer.one";

function rfp(db: Db, name: string) {
  return db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: `${name} buyer`, lifecycle_state: "submitted", submission_deadline: "2026-12-01T16:00:00.000Z" }).returning().get().rfp_id;
}

function answer(db: Db, rfp_id: string, cites: string[] = []) {
  const requirement_id = db.insert(S.requirements).values({ rfp_id, requirement_text: "Licenses?", normalized_requirement: "licenses", category: "compliance" }).returning().get().requirement_id;
  return db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: "TSI holds every license.", status: "approved", source_content_item_ids: cites }).returning().get().response_item_id;
}

let n = 0;
function piece(db: Db, bid_key: string, rfp_id: string | null) {
  n++;
  return db
    .insert(S.shipped_answers)
    .values({ bid_key, buyer: "Lakeside County", shipped_on: "2026-12-01", kind: "question", question: `Q${n}`, answer_text: "A", piece_hash: `p${n}`, source_file: "TSI Response.docx", ordinal: n, content_item_id: null, match: "new", rfp_id })
    .returning()
    .get().shipped_answer_id;
}

function add(db: Db, title: string, candidate?: string) {
  const r = createContentItem(db, { title, body: `${title} words.`, actor_id: WRITER, ...(candidate ? { candidate } : {}) });
  if (!r.ok) throw new Error(r.message);
  return r.item.content_item_id;
}

function seed() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: WRITER, name: "Writer One" }).run();
  const bid = rfp(db, "Lakeside Collections");
  const old = add(db, "Office address");
  answer(db, bid, [old]);
  const fromAnswer = add(db, "Skip tracing", `response_item:${answer(db, bid)}`);
  const fromFinal = add(db, "Call recording", `shipped_answer:${piece(db, "Added in Signet/Lakeside County 2026-12-01", bid)}`);
  const proposal = "Added in Signet/Harbor County, Courts 2026-11-04";
  const fromProposal = add(db, "First letter", `shipped_answer:${piece(db, proposal, null)}`);
  const byHand = add(db, "Hold times");
  return { db, bid, old, fromAnswer, fromFinal, proposal, fromProposal, byHand };
}

describe("Added from bid (D-643)", () => {
  it("lists only the entries added from the bid's cards, never an older entry the bid quoted", () => {
    const s = seed();
    const rows = loadLibraryRows(s.db);
    const shown = filterRows(rows, parseLibraryParams({ added: s.bid }).filters, NOW).map((r) => r.id);
    expect(shown.sort()).toEqual([s.fromAnswer, s.fromFinal].sort());
    const quoted = filterRows(rows, parseLibraryParams({ bid: s.bid }).filters, NOW).map((r) => r.id);
    expect(quoted).toContain(s.old);
  });

  it("gives one value to a bid reached both ways, an app answer and its added final", () => {
    const s = seed();
    const added = addedFromOf(s.db);
    expect(added.get(s.fromAnswer)).toBe(s.bid);
    expect(added.get(s.fromFinal)).toBe(s.bid);
    const counts = facetCounts(loadLibraryRows(s.db), {}, NOW).added;
    expect(counts.find((o) => o.value === s.bid)?.count).toBe(2);
  });

  it("names a proposal added without a Signet bid, comma and all", () => {
    const s = seed();
    const value = bidValue(`download:${s.proposal}`);
    expect(loadLibraryRows(s.db).find((r) => r.id === s.fromProposal)?.addedFrom).toBe(value);
    expect(bidNames(s.db)[value]).toMatch(/^Lakeside County, /);
  });

  it("gives no value to an entry written by hand, or to one whose new version came from a card", () => {
    const s = seed();
    expect(addedFromOf(s.db).has(s.byHand)).toBe(false);
    const edited = editContentItem(s.db, { content_item_id: s.byHand, body: "Hold times are short.", actor_id: WRITER, candidate: `response_item:${answer(s.db, s.bid)}` });
    expect(edited.ok).toBe(true);
    expect(addedFromOf(s.db).has(s.byHand)).toBe(false);
  });

  it("takes the newest add when an entry was added more than once", () => {
    const s = seed();
    const other = rfp(s.db, "Northfield Billing");
    s.db.transaction((tx) =>
      recordEvent(tx, {
        correlation_id: "again",
        event_type: "content.created",
        actor_type: "user",
        actor_id: WRITER,
        related_object_type: "content_item",
        related_object_id: s.fromAnswer,
        metadata: { version: 1, candidate: `response_item:${answer(s.db, other)}` },
      }),
    );
    expect(addedFromOf(s.db, [s.fromAnswer]).get(s.fromAnswer)).toBe(other);
  });

  it("approves the first ones past the cap and says how many are not approved yet, never refusing", () => {
    const s = seed();
    const ids = [s.fromAnswer, s.fromFinal, s.fromProposal];
    const spy = vi.spyOn(policy.library.bulk_approve_max, "value", "get").mockReturnValue(2);
    try {
      const first = bulkTrustDecision(s.db, { ids, choice: "approve_conditions", conditions: "Approved as sent.", actor_id: WRITER, hold: false });
      expect(first).toMatchObject({ ok: true, changed: 2, left: 1 });
      expect(first.message).toMatch(/1 more is not approved yet\. Select them and press again\.$/);
      // The same selection again: the two done already count as done, so the last one is approved.
      expect(bulkTrustDecision(s.db, { ids, choice: "approve_conditions", conditions: "Approved as sent.", actor_id: WRITER, hold: false })).toMatchObject({ ok: true, changed: 1, left: 0 });
    } finally {
      spy.mockRestore();
    }
  });
});
