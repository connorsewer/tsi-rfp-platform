import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { recordEvent } from "@/lib/export/paths";
import { changeRequirementKinds } from "./edit";
import { REQUIREMENT_REVERSERS } from "./requirement-undo";
import { settleSplitsWithPlace } from "./place-settle";
import { unsureOf } from "./read-scope";

/** R2a: a split row with a cell to answer in is a question (writers kept 33 of 33 on live). */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "A utility", lifecycle_state: "drafting" }).returning().get().rfp_id;
  let ordinal = 0;
  const row = (text: string, slot: boolean) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", mandatory_level: "mandatory", second_read_kind: "instruction", answer_slot: slot ? { sheet: "Questions", cell: `C${ordinal + 1}` } : null })
      .returning()
      .get().requirement_id;
  return { db, rfp_id, inCell: row("Describe your skip tracing approach.", true), inPdf: row("Proposals must be sealed.", false), edited: row("Provide three references.", true) };
}

const rowOf = (db: ReturnType<typeof openDb>, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;

describe("settleSplitsWithPlace (R2a)", () => {
  it("settles a split row with a cell to answer in as a question, as Signet, and leaves a row without one unsure", () => {
    const s = setup();
    expect(settleSplitsWithPlace(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ settled: 2 });
    expect(rowOf(s.db, s.inCell)).toMatchObject({ kind: "question", second_read_kind: null });
    expect(rowOf(s.db, s.inPdf).second_read_kind).toBe("instruction");
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "read-1")).all();
    expect(e.map((x) => [x.event_type, x.actor_type, x.actor_id])).toEqual([
      ["requirement.edited", "system", "extract.placeSettle"],
      ["requirement.edited", "system", "extract.placeSettle"],
    ]);
    expect(unsureOf({ to_confirm: 1, text_open: 0 })).toBe(1);
  });

  it("leaves a row a person already worked on", () => {
    const s = setup();
    changeRequirementKinds(s.db, { rfp_id: s.rfp_id, requirement_ids: [s.edited], kind: "instruction", actor_id: "joana" });
    s.db.update(requirements).set({ kind: "question", second_read_kind: "instruction" }).where(eq(requirements.requirement_id, s.edited)).run();
    expect(settleSplitsWithPlace(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ settled: 1 });
    expect(rowOf(s.db, s.edited).second_read_kind).toBe("instruction");
  });

  it("is taken back by Undo: the row is unsure again, and a later read leaves it to people", () => {
    const s = setup();
    settleSplitsWithPlace(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.related_object_id, s.inCell)).get()!;
    const joana: Principal = { person_id: "p-joana", actor_id: "joana.c", role: "writer", via: "button", correlation_id: "c-undo" };
    expect(REQUIREMENT_REVERSERS["requirement.edited"]!(s.db, e as never, { principal: joana, undoes_turn: "read-1" })).toEqual({ ok: true });
    expect(rowOf(s.db, s.inCell)).toMatchObject({ kind: "question", second_read_kind: "instruction" });
    expect(settleSplitsWithPlace(s.db, { rfp_id: s.rfp_id, correlation_id: "read-2" }).settled).toBe(0);
    expect(rowOf(s.db, s.inCell).second_read_kind).toBe("instruction");
  });

  it("settles a row whose only event is Signet's own (Read again's words changed)", () => {
    const s = setup();
    recordEvent(s.db, { rfp_id: s.rfp_id, event_type: "requirement.edited", actor_type: "system", actor_id: "extract.reread", correlation_id: "read-0", related_object_type: "requirement", related_object_id: s.inCell, metadata: { changed: ["text"] } });
    expect(settleSplitsWithPlace(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ settled: 2 });
    expect(rowOf(s.db, s.inCell).second_read_kind).toBeNull();
  });
});
