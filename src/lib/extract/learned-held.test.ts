import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { practice_rfps, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { changeRequirementKinds } from "./edit";
import { markGate } from "./gate-mark";
import { lessonsFor, lessonsHeld } from "./learned";
import { unmarkKinds } from "./requirement-undo";

/**
 * The Requirements list's held lessons (lessonsHeld): the same as lessonsFor after each call people make on
 * another RFP, and the same object while nothing on another RFP changed.
 */

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T15:00:10.000Z");
const VISIT = "Bidders must attend the site visit at the main campus on the stated date.";
const COVER = "The proponent must carry $5M in general liability cover for the term.";

const rfp = (db: Db, name: string) => db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer" }).returning().get().rfp_id;
const row = (db: Db, rfp_id: string, text: string, ordinal = 0) =>
  db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "insurance", mandatory_level: "mandatory", kind: "question" }).returning().get().requirement_id;
const shown = (_: string, v: unknown) => (v instanceof Map ? [...v.entries()] : v);
const same = (db: Db, rfp_id: string, at = NOW) => expect(JSON.stringify(lessonsHeld(db, rfp_id, at), shown)).toEqual(JSON.stringify(lessonsFor(db, rfp_id), shown));

describe("lessonsHeld", () => {
  it("is lessonsFor after each call on another RFP, Undo included", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU");
    const next = rfp(db, "Next");
    const a = row(db, fau, VISIT);
    const b = row(db, fau, COVER, 1);
    same(db, next);
    const changed = changeRequirementKinds(db, { rfp_id: fau, requirement_ids: [a], kind: "instruction", actor_id: NIKKI });
    same(db, next);
    expect(lessonsHeld(db, next, NOW).kinds.size).toBe(1);
    expect(changed.ok).toBe(true);
    const principal: Principal = { person_id: NIKKI, actor_id: NIKKI, role: "writer", via: "button", correlation_id: "press" };
    expect(unmarkKinds(db, principal, { rfp_id: fau, batch: changed.batch! }).ok).toBe(true);
    same(db, next);
    expect(lessonsHeld(db, next, NOW).kinds.size).toBe(0);
    same(db, next);
    markGate(db, { rfp_id: fau, requirement_id: b, actor_id: NIKKI });
    same(db, next);
    expect(lessonsHeld(db, next, NOW).gates.size).toBe(1);
  });

  it("keeps the same lessons while only this RFP changes, and reads again when the practice RFPs change", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU");
    const next = rfp(db, "Next");
    changeRequirementKinds(db, { rfp_id: fau, requirement_ids: [row(db, fau, VISIT)], kind: "instruction", actor_id: NIKKI });
    const kept = lessonsHeld(db, next, NOW);
    changeRequirementKinds(db, { rfp_id: next, requirement_ids: [row(db, next, COVER)], kind: "instruction", actor_id: NIKKI });
    expect(lessonsHeld(db, next, NOW)).toBe(kept);
    db.insert(practice_rfps).values({ rfp_id: fau, actor_id: NIKKI }).run();
    same(db, next);
    expect(lessonsHeld(db, next, NOW).kinds.size).toBe(0);
  });

  it("shows a change that leaves no event once five minutes have passed since the lessons were read", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU");
    const next = rfp(db, "Next");
    changeRequirementKinds(db, { rfp_id: fau, requirement_ids: [row(db, fau, VISIT)], kind: "instruction", actor_id: NIKKI });
    const kept = lessonsHeld(db, next, NOW);
    db.update(rfp_opportunities).set({ rfp_name: "FAU renamed" }).run();
    expect(lessonsHeld(db, next, NOW)).toBe(kept);
    expect(lessonsHeld(db, next, new Date(NOW.getTime() + 60_000))).toBe(kept);
    expect(lessonsHeld(db, next, new Date(NOW.getTime() + 5 * 60_000 - 1))).toBe(kept);
    same(db, next, new Date(NOW.getTime() + 5 * 60_000));
  });

  it("reads again when the clock goes back", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU");
    const next = rfp(db, "Next");
    changeRequirementKinds(db, { rfp_id: fau, requirement_ids: [row(db, fau, VISIT)], kind: "instruction", actor_id: NIKKI });
    const kept = lessonsHeld(db, next, NOW);
    expect(lessonsHeld(db, next, new Date(NOW.getTime() - 1))).not.toBe(kept);
  });
});
