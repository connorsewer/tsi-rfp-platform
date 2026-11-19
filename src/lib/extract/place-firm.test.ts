import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { touchedRequirementIds } from "./reread";
import { DESTINATION_REVERSERS, destinations, firmSuggestion, leavesWord, PLACE_SET_ACTOR, placeFirm, setDestination, toConfirm, type SuggestionBasis } from "./destinations";

/** Item 4 S2: Signet sets a firm place by itself, on questions only, so export follows it and nobody is asked to confirm it. */
const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.walsh", role: "writer", via: "button", correlation_id: "c-1" };

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Places", issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get().rfp_id;
  let n = 0;
  const row = (kind: "question" | "heading", extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: n++, category: "operations", kind, heading_level: kind === "heading" ? 1 : null, mandatory_level: "mandatory", requirement_text: `Row ${n} words.`, normalized_requirement: `Row ${n}`, ...extra })
      .returning()
      .get().requirement_id;
  // Section 1: every question has an answer cell. Section 2: mixed, with one Form answer type only and one split row.
  const h1 = row("heading");
  const a = row("question", { answer_slot: { sheet: "Q", cell: "C4" } });
  const b = row("question", { answer_slot: { sheet: "Q", cell: "C5" } });
  const h2 = row("heading");
  const c = row("question");
  const form = row("question", { response_type: "form" });
  const portal = row("question", { response_type: "portal_text" });
  const said = row("question", { place_read: { value: "portal", quote: "Answer in the portal." } as never });
  const clash = row("question", { answer_slot: { sheet: "Q", cell: "C9" }, place_read: { value: "portal", quote: "Answer in the portal." } as never });
  const split = row("question", { answer_slot: { sheet: "Q", cell: "C10" }, second_read_kind: "instruction" });
  return { db, rfp_id, row, h1, a, b, h2, c, form, portal, said, clash, split };
}

describe("firmSuggestion (item 4 S2)", () => {
  it("is firm only for a fact about the row", () => {
    const firm: Record<SuggestionBasis, boolean> = {
      rfp_words: true,
      answer_cell: true,
      file_upload: true,
      portal_type: true,
      form_file: true,
      rfp_words_disagree: false,
      form_type: false,
      heading_all: false,
      heading_some: false,
      default: false,
    };
    for (const [basis, want] of Object.entries(firm)) expect(firmSuggestion(basis as SuggestionBasis), basis).toBe(want);
  });
});

describe("placeFirm (item 4 S2)", () => {
  it("sets firm places on questions as Signet, leaves guesses, headings and split rows, and export follows what it set", () => {
    const s = setup();
    expect(toConfirm(destinations(s.db, s.rfp_id))).toBe(7);
    expect(placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ placed: 4 });
    const all = destinations(s.db, s.rfp_id);
    expect(all.get(s.a)).toMatchObject({ value: "spreadsheet", from: "own", by: "Signet", bySignet: true });
    expect(all.get(s.portal)).toMatchObject({ value: "portal", from: "own", by: "Signet" });
    expect(all.get(s.said)).toMatchObject({ value: "portal", from: "own", by: "Signet" });
    // Never stored on a heading.
    expect(all.get(s.h1)?.from).toBe("suggested");
    // A Form answer type alone, the RFP's words against an answer cell, and a row the reads split on wait for a person.
    expect(all.get(s.form)?.from).toBe("suggested");
    expect(all.get(s.clash)?.from).toBe("suggested");
    expect(all.get(s.split)?.from).toBe("suggested");
    expect(toConfirm(all)).toBe(3);
    expect(leavesWord(all.get(s.a))).toBe(true);
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "read-1")).all();
    expect(e.map((x) => [x.event_type, x.actor_type, x.actor_id])).toEqual(Array(4).fill(["requirement.destination_set", "system", PLACE_SET_ACTOR]));
    expect(actorName(PLACE_SET_ACTOR)).toBe("Signet");
  });

  it("leaves a question added under that heading later in Word", () => {
    const s = setup();
    placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    const later = s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: 2, category: "operations", kind: "question", mandatory_level: "mandatory", requirement_text: "Added by an addendum.", normalized_requirement: "Added" }).returning().get().requirement_id;
    const d = destinations(s.db, s.rfp_id).get(later);
    expect(d).toMatchObject({ value: "word", from: "suggested" });
    expect(leavesWord(d)).toBe(false);
  });

  it("is taken back by Undo, and a later read leaves the row undone", () => {
    const s = setup();
    placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    expect(toConfirm(destinations(s.db, s.rfp_id))).toBe(3);
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.related_object_id, s.portal)).get()!;
    expect(DESTINATION_REVERSERS["requirement.destination_set"](s.db, e, { principal: NEIL, undoes_turn: "read-1" })).toEqual({ ok: true });
    expect(destinations(s.db, s.rfp_id).get(s.portal)?.from).toBe("suggested");
    expect(toConfirm(destinations(s.db, s.rfp_id))).toBe(4);
    // Read again keeps the row a person undid, so it is not read and placed again.
    expect(touchedRequirementIds(s.db, s.rfp_id).has(s.portal)).toBe(true);
    expect(placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-2" }).placed).toBe(0);
    expect(destinations(s.db, s.rfp_id).get(s.portal)?.from).toBe("suggested");
  });

  it("never moves a place a person set", () => {
    const s = setup();
    setDestination(s.db, NEIL, { rfp_id: s.rfp_id, requirement_id: s.portal, destination: "word" });
    placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    expect(destinations(s.db, s.rfp_id).get(s.portal)).toMatchObject({ value: "word", from: "own", by: "Neil Walsh" });
  });
});
