import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideGate } from "@/lib/extract/gates";
import { approveResponse, editResponse, restoreVersion } from "@/lib/review/states";
import { setTeamZone } from "@/lib/time/zone";
import { openWork } from "./open-work";

/**
 * D-655: open work is kept until the RFP's record changes. It must read the same as one worked out afresh
 * after every act, every write with no event, and each midnight it depends on.
 */

const OWNER = "deal.owner";
const NOW = new Date("2026-11-20T15:00:10.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  db.insert(S.people).values({ person_id: OWNER, name: "Deal Owner" }).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Held", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: OWNER, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get();
  const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: OWNER, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get();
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
const lines = (db: Db, rfp_id: string, at: Date) => openWork(db, rfp_id, at).items.map((i) => `${i.check}:${JSON.stringify(i, shown)}`).sort();
const kinds = (db: Db, rfp_id: string, at = NOW) => lines(db, rfp_id, at);
/** Read from a copy of the database, where nothing is kept yet. */
const fresh = (db: Db, rfp_id: string, at = NOW) => lines(openDb(":memory:", db.$client.serialize()), rfp_id, at);

afterEach(() => setTeamZone(null));

describe("openWork, kept until the record changes", () => {
  it("is the same as a fresh read after each act", () => {
    const { db, rfp_id, item, gate } = seed();
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    const before = kinds(db, rfp_id);

    // Approve.
    const approved = approveResponse(db, { response_item_id: item.response_item_id, actor_id: OWNER });
    expect(approved.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(before);

    // Edit an answer.
    const approvedWork = kinds(db, rfp_id);
    const edited = editResponse(db, { response_item_id: item.response_item_id, response_text: "TSI serves [ClientName] well.", actor_id: OWNER, actor_type: "user" });
    expect(edited.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(approvedWork);

    // Undo of the edit: the earlier words come back as the next version.
    const restored = restoreVersion(db, { response_item_id: item.response_item_id, actor_id: OWNER });
    expect(restored.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));

    // Decide a gate.
    const withGate = kinds(db, rfp_id);
    const decided = decideGate(db, { gate_id: gate.gate_id, final_disposition: "pass", decided_by: OWNER });
    expect(decided.ok).toBe(true);
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(withGate);
  });

  it("an act on one RFP leaves another RFP's kept open work as it was", () => {
    const { db, rfp_id, other, item } = seed();
    const kept = openWork(db, other, NOW);
    openWork(db, rfp_id, NOW);
    approveResponse(db, { response_item_id: item.response_item_id, actor_id: OWNER });
    expect(openWork(db, other, NOW)).toBe(kept);
  });

  it("a write that leaves no event shows on the next read", () => {
    const { db, rfp_id, gate } = seed();
    const before = kinds(db, rfp_id);
    db.update(S.requirement_gates).set({ final_disposition: "pass", decided_by: OWNER, decided_at: NOW.toISOString() }).where(eq(S.requirement_gates.gate_id, gate.gate_id)).run();
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(before);
  });

  it("is not worked out again when only the minute turns", () => {
    const { db, rfp_id } = seed();
    const kept = openWork(db, rfp_id, NOW);
    expect(openWork(db, rfp_id, new Date(NOW.getTime() + 60 * 60_000))).toBe(kept);
  });

  it("a row added with no event (a job's) shows on the next read", () => {
    const { db, rfp_id } = seed();
    const before = kinds(db, rfp_id);
    const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.03", normalized_requirement: "1.03", category: "general", source_label: "1.03", ordinal: 3, mandatory_level: "requested" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: "Job words.", status: "needs_domain_review" }).run();
    expect(kinds(db, rfp_id)).toEqual(fresh(db, rfp_id));
    expect(kinds(db, rfp_id)).not.toEqual(before);
  });

  it("a gate goes back to its expert at the team's midnight, the day after they are away", () => {
    const { db, rfp_id } = seed();
    const [expert, backup] = ["Expert One", "Backup Two"].map((name) => db.insert(S.people).values({ name, email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get().person_id);
    db.update(S.people).set({ away_until: "2026-11-20" }).where(eq(S.people.person_id, expert)).run();
    for (const [person_id, role_type] of [[expert, "primary"], [backup, "backup"]] as const) db.insert(S.domain_owners).values({ person_id, role_type, domain: "information_security", effective_from: "2026-01-01" }).run();
    db.update(S.requirements).set({ category: "information_security" }).where(eq(S.requirements.rfp_id, rfp_id)).run();
    setTeamZone("America/Los_Angeles");
    const waits = (at: string) => [...openWork(db, rfp_id, new Date(at)).facts.gates.byExpert.keys()];
    // Both are Nov 21 for TSI's Eastern day; only the team's day turns between them.
    expect(waits("2026-11-21T07:30:00.000Z")).toEqual([backup]);
    expect(waits("2026-11-21T08:30:00.000Z")).toEqual([expert]);
  });

  it("another connection to the same file sees a write at once, and shares what is kept", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-work-"));
    const { db: memory, rfp_id, item } = seed();
    fs.writeFileSync(path.join(dir, "db.sqlite"), memory.$client.serialize());
    const [page, route] = [openDb(path.join(dir, "db.sqlite")), openDb(path.join(dir, "db.sqlite"))];
    const kept = openWork(page, rfp_id, NOW);
    expect(openWork(route, rfp_id, NOW)).toBe(kept);
    approveResponse(route, { response_item_id: item.response_item_id, actor_id: OWNER });
    page.$client.prepare("VACUUM INTO ?").run(path.join(dir, "copy.sqlite"));
    const copy = openDb(path.join(dir, "copy.sqlite"));
    expect(kinds(page, rfp_id)).toEqual(kinds(copy, rfp_id));
    copy.$client.close();
    expect(openWork(page, rfp_id, NOW)).not.toBe(kept);
    page.$client.close();
    route.$client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
