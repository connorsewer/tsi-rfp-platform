import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { DESTINATION_REVERSERS, destinations, leavesWord, PLACE_SET_ACTOR, placeFirm, setDestination, toConfirm } from "./destinations";

/** Item 4 S2: Signet sets a firm place by itself, so export follows it and nobody is asked to confirm it. */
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
  // Section 1: every question has an answer cell, so the heading is firm. Section 2: mixed, with one Form answer type only.
  const h1 = row("heading");
  const a = row("question", { answer_slot: { sheet: "Q", cell: "C4" } });
  const b = row("question", { answer_slot: { sheet: "Q", cell: "C5" } });
  const h2 = row("heading");
  const c = row("question");
  const form = row("question", { response_type: "form" });
  const portal = row("question", { response_type: "portal_text" });
  const said = row("question", { place_read: { value: "portal", quote: "Answer in the portal." } as never });
  const clash = row("question", { answer_slot: { sheet: "Q", cell: "C9" }, place_read: { value: "portal", quote: "Answer in the portal." } as never });
  return { db, rfp_id, h1, a, b, h2, c, form, portal, said, clash };
}

describe("placeFirm (item 4 S2)", () => {
  it("sets firm places as Signet, leaves guesses to confirm, and export follows what it set", () => {
    const s = setup();
    const before = destinations(s.db, s.rfp_id);
    expect(toConfirm(before)).toBe(8);
    expect(placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ placed: 3 });
    const all = destinations(s.db, s.rfp_id);
    // The heading is stored once and its questions take it from there.
    expect(all.get(s.h1)).toMatchObject({ value: "spreadsheet", from: "own", by: "Signet" });
    expect(all.get(s.a)).toMatchObject({ value: "spreadsheet", from: "section", by: "Signet" });
    expect(all.get(s.portal)).toMatchObject({ value: "portal", from: "own", by: "Signet" });
    expect(all.get(s.said)).toMatchObject({ value: "portal", from: "own", by: "Signet" });
    // A Form answer type alone, a mixed heading, and the RFP's words against an answer cell wait for a person.
    expect(all.get(s.form)?.from).toBe("suggested");
    expect(all.get(s.h2)?.from).toBe("suggested");
    expect(all.get(s.clash)?.from).toBe("suggested");
    expect(toConfirm(all)).toBe(3);
    expect(leavesWord(all.get(s.a))).toBe(true);
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "read-1")).all();
    expect(e.map((x) => [x.event_type, x.actor_type, x.actor_id])).toEqual(Array(3).fill(["requirement.destination_set", "system", PLACE_SET_ACTOR]));
  });

  it("is taken back by Undo, and a later run leaves the row to people", () => {
    const s = setup();
    placeFirm(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.related_object_id, s.portal)).get()!;
    expect(DESTINATION_REVERSERS["requirement.destination_set"](s.db, e, { principal: NEIL, undoes_turn: "read-1" })).toEqual({ ok: true });
    expect(destinations(s.db, s.rfp_id).get(s.portal)?.from).toBe("suggested");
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
