import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideGate } from "@/lib/extract/gates";
import { approveResponse, editResponse, restoreVersion } from "@/lib/review/states";
import { openWork, openWorkHeld } from "./open-work";

/**
 * The side menu's held open work (openWorkHeld): each act a person takes on an RFP shows on the menu's next
 * read, not a minute later, and a write that leaves no event shows when the minute turns.
 */

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T15:00:10.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Held", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get();
  const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get();
  const question = (rfp_id: string, label: string) =>
    db.insert(S.requirements).values({ rfp_id, requirement_text: `Question ${label}`, normalized_requirement: label, category: "general", source_label: label, ordinal: 1, mandatory_level: "requested" }).returning().get();
  const req = question(rfp.rfp_id, "1.01");
  const item = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "Draft words.", status: "needs_domain_review" }).returning().get();
  const g = question(rfp.rfp_id, "1.02");
  const gate = db.insert(S.requirement_gates).values({ requirement_id: g.requirement_id, rfp_id: rfp.rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "held", confidence: 0.9 }).returning().get();
  question(other.rfp_id, "9.01");
  return { db, rfp_id: rfp.rfp_id, other: other.rfp_id, item, gate };
}

/** People maps written out, so counts by person are compared too. */
const shown = (_: string, v: unknown) => (v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v] : v);
const kinds = (db: Db, rfp_id: string, at = NOW) => openWorkHeld(db, rfp_id, at).items.map((i) => `${i.check}:${JSON.stringify(i, shown)}`).sort();
const fresh = (db: Db, rfp_id: string, at = NOW) => openWork(db, rfp_id, at).items.map((i) => `${i.check}:${JSON.stringify(i, shown)}`).sort();

describe("openWorkHeld: the side menu's open work", () => {
  it("is the same as openWork after each act, within the same minute", () => {
    const { db, rfp_id, item, gate } = seed();
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    const before = kinds(db, rfp_id);

    // Approve.
    const approved = approveResponse(db, { response_item_id: item.response_item_id, actor_id: NIKKI });
    expect(approved.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(before);

    // Edit an answer.
    const approvedWork = kinds(db, rfp_id);
    const edited = editResponse(db, { response_item_id: item.response_item_id, response_text: "TSI serves [ClientName] well.", actor_id: NIKKI, actor_type: "user" });
    expect(edited.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(approvedWork);

    // Undo of the edit: the earlier words come back as the next version.
    const restored = restoreVersion(db, { response_item_id: item.response_item_id, actor_id: NIKKI });
    expect(restored.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));

    // Decide a gate.
    const withGate = kinds(db, rfp_id);
    const decided = decideGate(db, { gate_id: gate.gate_id, final_disposition: "pass", decided_by: NIKKI });
    expect(decided.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(withGate);
  });

  it("an act on one RFP leaves another RFP's held open work as it was", () => {
    const { db, rfp_id, other, item } = seed();
    const kept = openWorkHeld(db, other, NOW);
    openWorkHeld(db, rfp_id, NOW);
    approveResponse(db, { response_item_id: item.response_item_id, actor_id: NIKKI });
    expect(openWorkHeld(db, other, NOW)).toBe(kept);
  });

  it("a write that leaves no event shows when the minute turns", () => {
    const { db, rfp_id, gate } = seed();
    const before = kinds(db, rfp_id);
    db.update(S.requirement_gates).set({ final_disposition: "pass", decided_by: NIKKI, decided_at: NOW.toISOString() }).where(eq(S.requirement_gates.gate_id, gate.gate_id)).run();
    expect(kinds(db, rfp_id)).toEqual(before);
    const next = new Date(NOW.getTime() + 60_000);
    expect(kinds(db, rfp_id, next)).toEqual(fresh(db, rfp_id, next));
    expect(kinds(db, rfp_id, next)).not.toEqual(before);
  });

  it("a row added with no event (a job's) shows on the next read", () => {
    const { db, rfp_id } = seed();
    const before = kinds(db, rfp_id);
    const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.03", normalized_requirement: "1.03", category: "general", source_label: "1.03", ordinal: 3, mandatory_level: "requested" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: "Job words.", status: "needs_domain_review" }).run();
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(before);
  });
});
