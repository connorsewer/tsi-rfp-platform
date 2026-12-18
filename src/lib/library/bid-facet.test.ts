import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { filterRows, facetCounts, parseLibraryParams } from "./facets";
import { loadLibraryRows } from "./load";
import { bidNames, bidValue } from "./bid-facet";
import { bidsByEntry } from "./shipped";

const NOW = new Date("2026-12-04T12:00:00Z");

function entry(db: Db, title: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: `${title} body`, content_hash: `h-${title}`, origin: "responsive_export", ...extra })
    .returning()
    .get().content_item_id;
}

function rfp(db: Db, name: string, state: "submitted" | "drafting", due: string) {
  return db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: `${name} buyer`, lifecycle_state: state, submission_deadline: `${due}T16:00:00.000Z` }).returning().get().rfp_id;
}

function answer(db: Db, rfp_id: string, cites: string[] = []) {
  const requirement_id = db.insert(S.requirements).values({ rfp_id, requirement_text: "Licenses?", normalized_requirement: "licenses", category: "compliance" }).returning().get().requirement_id;
  return db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: "TSI holds every license.", status: "approved", source_content_item_ids: cites }).returning().get().response_item_id;
}

let n = 0;
function piece(db: Db, bid_key: string, buyer: string, on: string, item: string | null, match: "same" | "new" = "same") {
  n++;
  db.insert(S.shipped_answers)
    .values({ bid_key, buyer, shipped_on: on, kind: "question", question: `Q${n}`, answer_text: "A", piece_hash: `p${n}`, source_file: "TSI Response.docx", ordinal: n, content_item_id: item, match: item ? match : "new" })
    .run();
}

/** A proposal whose buyer has a comma, and a Signet bid with one entry it cites and one its approved answer became. */
function seed() {
  const db = openDb(":memory:");
  const proposal = "Added in Signet/Lakeside County, Office of Revenue 2026-11-04";
  const fromProposal = [entry(db, "Skip tracing"), entry(db, "First letter")];
  for (const id of fromProposal) piece(db, proposal, "Lakeside County, Office of Revenue", "2026-11-04", id);
  piece(db, proposal, "Lakeside County, Office of Revenue", "2026-11-04", null);

  const sent = rfp(db, "Northfield Collections", "submitted", "2026-10-20");
  const cited = entry(db, "Data security");
  answer(db, sent, [cited]);
  const carried = entry(db, "Call recording", { origin: "rfp_answer", origin_ref: answer(db, sent) });

  const working = rfp(db, "Riverton Billing", "drafting", "2026-12-20");
  const notYet = entry(db, "Hold times", { origin: "rfp_answer", origin_ref: answer(db, working) });
  const other = entry(db, "Office address");
  return { db, proposal, fromProposal, sent, cited, carried, notYet, other };
}

describe("the Library's Bid filter (D-616)", () => {
  it("lists each sent bid's entries, a Signet bid's carried answer included, and survives a comma in the buyer's name", () => {
    const s = seed();
    const rows = loadLibraryRows(s.db);
    const value = bidValue(`download:${s.proposal}`);
    expect(value).not.toContain(",");

    // The value goes through the URL as the page and Download read it.
    const { filters } = parseLibraryParams(new URLSearchParams({ bid: [value, s.sent].join(",") }));
    expect(filters.bid).toEqual([value, s.sent]);

    const titles = (bid: string) => filterRows(rows, { bid: [bid] }, NOW).map((r) => r.title).sort();
    expect(titles(value)).toEqual(["First letter", "Skip tracing"]);
    expect(titles(s.sent)).toEqual(["Call recording", "Data security"]);

    const counts = facetCounts(rows, {}, NOW).bid;
    expect(counts).toEqual(expect.arrayContaining([{ value, count: 2 }, { value: s.sent, count: 2 }]));
    // A bid still being worked is not a bid that went out.
    expect(counts).toHaveLength(2);
    expect(rows.find((r) => r.id === s.notYet)?.bids).toBeUndefined();
  });

  it("counts the bid an approved answer became toward that entry's use, once the bid went out", () => {
    const s = seed();
    const bids = bidsByEntry(s.db);
    expect([...(bids.get(s.carried)?.keys() ?? [])]).toEqual([s.sent]);
    expect(bids.has(s.notYet)).toBe(false);
  });

  it("names a proposal by its buyer and day, and a Signet bid by its name and due day", () => {
    const s = seed();
    const names = bidNames(s.db);
    expect(names[bidValue(`download:${s.proposal}`)]).toBe("Lakeside County, Office of Revenue, Nov 4, 2026");
    expect(names[s.sent]).toBe("Northfield Collections, Oct 20, 2026");
  });

  it("tells apart two bids to one buyer on one day", () => {
    const s = seed();
    const one = entry(s.db, "Dispute handling");
    piece(s.db, "Government/Harbor Port 1", "Harbor Port", "2026-09-30", one);
    piece(s.db, "Government/Harbor Port 2", "Harbor Port", "2026-09-30", one);
    expect(Object.values(bidNames(s.db)).filter((n) => n.startsWith("Harbor Port")).sort()).toEqual(["Harbor Port, Sep 30, 2026", "Harbor Port, Sep 30, 2026 (2)"]);
  });
});
