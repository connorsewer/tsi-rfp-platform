import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Principal } from "@/lib/actions/principal";
import type { OpKind } from "@/lib/agent/ops";
import { localAgent, runOp } from "@/lib/agent/registry";
import { changeRequirementKinds, editRequirement, joinRows, removeRequirement } from "./edit";
import { unjoinRows } from "./requirement-undo";
import { editShape, handWork } from "./hand-work";

/** D-392: where people's hand work on Requirements went, from the record only. */
function setup() {
  const db = openDb(":memory:");
  for (const [name, actor_id, role] of [
    ["Connor Laughlin", "connor", "super_admin"],
    ["Nikki Parker", "nikki.parker", "writer"],
  ] as const) {
    const p = db.insert(S.people).values({ name }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id, role }).run();
  }
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "State of Minnesota", issuer_name: "Minnesota", lifecycle_state: "drafting" }).returning().get();
  const file = db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", original_filename: "RFP.pdf", captured_by: "t", storage_reference: "x" }).returning().get();
  let n = 0;
  const row = (text: string, kind: string, extra: Partial<typeof S.requirements.$inferInsert> = {}) => {
    const passage_id = `p-${n}`;
    db.insert(S.document_passages).values({ passage_id, package_item_id: file.package_item_id, rfp_id: rfp.rfp_id, ordinal: n, shape: "paragraph", text, label: null, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.length }).run();
    return db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", mandatory_level: "informational", passage_ids: [passage_id], ...extra })
      .returning()
      .get();
  };
  const read = db
    .insert(S.requirement_reads)
    .values({ rfp_id: rfp.rfp_id, package_item_id: file.package_item_id, correlation_id: "read-1", passage_count: 12, accounted: 12, disagreements: 3, complete: true })
    .returning()
    .get();
  db.insert(S.requirement_confirmations).values({ rfp_id: rfp.rfp_id, package_item_id: file.package_item_id, requirement_read_id: read.requirement_read_id, confirmed_by: "nikki.parker", rows: 6, questions: 1 }).run();
  return { db, rfp_id: rfp.rfp_id, file, row };
}

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };

describe("handWork (D-392)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("splits people's changes by what they changed, one at a time or in a batch, and leaves undone ones out", () => {
    const { db, rfp_id, row } = setup();
    const a = row("State of Minnesota", "question", { second_read_kind: "boilerplate" });
    const b = row("Direct Care & Treatment", "question");
    const c = row("Background", "instruction");
    const d = row("Supplier shall maintain", "instruction");
    const e = row("insurance of $5,000,000.", "instruction");
    const f = row("Describe your approach.", "question");
    const g = row("Describe your staffing.", "question", { second_read_kind: "instruction" });

    // One at a time: a kind the two reads disagreed on, settled by a person.
    expect(editRequirement(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "nikki.parker", text: a.requirement_text, kind: "boilerplate", mandatory_level: "informational" }).ok).toBe(true);
    // One press, two rows.
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [b.requirement_id, c.requirement_id], kind: "boilerplate", actor_id: "nikki.parker" }).ok).toBe(true);
    // The reads disagreed and the person kept the kind it had: settled, nothing changed.
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [g.requirement_id], kind: "question", actor_id: "nikki.parker" }).ok).toBe(true);
    // Words.
    expect(editRequirement(db, { rfp_id, requirement_id: f.requirement_id, actor_id: "nikki.parker", text: "Describe your approach to coding.", kind: "question", mandatory_level: "informational" }).ok).toBe(true);
    // A join, then its undo: neither counts.
    const j = joinRows(db, { rfp_id, requirement_ids: [d.requirement_id, e.requirement_id], actor_id: "nikki.parker" });
    expect(j.ok).toBe(true);
    expect(unjoinRows(db, nikki, { rfp_id, batch: j.batch! }).ok).toBe(true);
    // A join that stays.
    expect(joinRows(db, { rfp_id, requirement_ids: [d.requirement_id, e.requirement_id], actor_id: "nikki.parker" }).ok).toBe(true);
    // A removal by hand.
    expect(removeRequirement(db, { rfp_id, requirement_id: c.requirement_id, actor_id: "nikki.parker" }).ok).toBe(true);

    const w = handWork(db, { days: 30 });
    expect(w.totals).toMatchObject({
      edits: { kind: 3, words: 1, join: 1, reads_settled_unchanged: 1 },
      kind_changes: { "question → boilerplate": 2, "instruction → boilerplate": 1 },
      settled_disagreements: 2,
      removed: { boilerplate: 1 },
      removed_by_join: 1,
    });
    // The bulk Mark as (2 rows) and the join (edit + removal under one press) came in batches.
    expect(w.totals.in_batches).toBe(4);
    expect(w.totals.one_at_a_time).toBe(4);
    expect(w.totals.changes).toBe(8);
    expect(w.totals.fields.kind).toBe(3);
    expect(Object.keys(w.totals.kind_changes)).not.toContain("question level");

    const r = w.rfps[0];
    expect(r).toMatchObject({ name: "State of Minnesota", stage: "drafting", rows_changed: 6 });
    expect(r.rows).toEqual({ boilerplate: 2, question: 2, instruction: 1 });
    expect(r.files[0]).toMatchObject({ name: "RFP.pdf", passages: 12, disagreements: 3, read_complete: true, rows: { boilerplate: 2, question: 2, instruction: 1 }, confirmed: { by: "nikki.parker", current: true } });
  });

  it("leaves practice RFPs out", () => {
    const { db, rfp_id, row } = setup();
    const a = row("Background", "question");
    db.insert(S.practice_rfps).values({ rfp_id, actor_id: "nikki.parker" }).run();
    removeRequirement(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "nikki.parker" });
    expect(handWork(db, { days: 30 })).toMatchObject({ totals: { changes: 0 }, rfps: [] });
  });

  it("names an edit by what it changed", () => {
    expect(editShape({ joined: ["x"] })).toBe("join");
    expect(editShape({ split_into: "x", changed: ["requirement_text"] })).toBe("split");
    expect(editShape({ changed: ["second_read_kind"] })).toBe("reads_settled_unchanged");
    expect(editShape({ changed: ["mandatory_level"] })).toBe("level");
    expect(editShape({ changed: ["source_label"] })).toBe("number");
    expect(editShape({ changed: ["requirement_text", "kind"] })).toBe("kind");
  });
});

describe("requirements_hand_work (D-392)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const gateway = {} as AiGateway;
  const agentFor = (on_behalf_of: string) => ({ ...localAgent({ write: false, env: {} }), on_behalf_of, lanes: new Set<OpKind>(["read"]) });

  it("gives a super admin's key the counts with names fenced and no person named, and refuses anyone else", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const { db, rfp_id, row } = setup();
    const a = row("The secret clause text", "question");
    removeRequirement(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "nikki.parker" });
    const r = (await runOp({ db, gateway, agent: agentFor("connor") }, "requirements_hand_work", { days: 30 })) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a JSON result read field by field
    expect(r.totals.removed).toEqual({ question: 1 });
    expect(r.rfps[0].name).toMatchObject({ untrusted: true, text: "State of Minnesota" });
    expect(r.rfps[0].files[0].confirmed).toEqual({ at: expect.any(String), current: true });
    expect(JSON.stringify(r)).not.toContain("secret clause");
    expect(JSON.stringify(r)).not.toContain("nikki");
    expect(await runOp({ db, gateway, agent: agentFor("nikki.parker") }, "requirements_hand_work", {})).toMatchObject({ error: expect.stringContaining("super admin") });
  });
});
