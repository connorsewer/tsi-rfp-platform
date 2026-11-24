import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { requirementsView } from "./requirements-view";
import { byExpert, NO_OWNER, PLAN_VIEWS, planCounts, planPreset, planViewOf, rowMatches, unsure } from "./row-filter";

/**
 * D-523 day-one test: the Plan page's views (Unsure, By document, By expert, No writer) each show exactly the rows the
 * matching filter combination shows, and each count equals the rows shown. One table, one read: the views are presets.
 */
function sgi() {
  const db = openDb(":memory:");
  const fx = seedUiFixture(db);
  const qs = db.select().from(S.requirements).where(and(eq(S.requirements.rfp_id, fx.sgi_rfp_id), eq(S.requirements.kind, "question"))).all();
  // A reading doubt on one row, and a writer on another, so no view is empty.
  db.update(S.requirements).set({ second_read_kind: "instruction" }).where(eq(S.requirements.requirement_id, qs[0].requirement_id)).run();
  db.update(S.requirements).set({ proposed_domain_owner_id: "p-neil" }).where(eq(S.requirements.requirement_id, qs[1].requirement_id)).run();
  return { db, rfp_id: fx.sgi_rfp_id, qs };
}

describe("the Plan page's views", () => {
  it("each shows exactly the rows its filters show, and its count is the rows shown", () => {
    const { db, rfp_id, qs } = sgi();
    const rows = requirementsView(db, rfp_id).rows;
    const counts = planCounts(rows);
    const by = {
      document: rows,
      unsure: rows.filter((r) => !!r.reads_differ || !!r.scan?.open),
      expert: rows,
      no_writer: rows.filter((r) => r.kind === "question" && !r.owner),
    };
    for (const v of PLAN_VIEWS) {
      const shown = rows.filter((r) => rowMatches(r, planPreset(v).facets));
      expect(shown.map((r) => r.id), v).toEqual(by[v].map((r) => r.id));
      expect(counts[v], v).toBe(shown.length);
      // The filters a view sets read back as that view, so its chip lights.
      expect(planViewOf(planPreset(v).facets, planPreset(v).group)).toBe(v);
    }
    expect(counts.unsure).toBeGreaterThan(0);
    expect(counts.no_writer).toBe(qs.length - 1);
    // The same filters set by hand are the same view; one more filter is no view at all.
    expect(planViewOf({ kind: "question", owner: NO_OWNER }, null)).toBe("no_writer");
    expect(planViewOf({ kind: "question", owner: NO_OWNER, q: "security" }, null)).toBeNull();
  });

  it("By expert holds every row once, in list order inside each group, with the rows nobody chose for last", () => {
    const { db, rfp_id } = sgi();
    const rows = requirementsView(db, rfp_id).rows;
    // One choice by a person, so both kinds of group show.
    const groups = byExpert(rows, (r) => (r.expert?.kind === "none" ? "No expert" : r.expert && "name" in r.expert ? r.expert.name : ""));
    expect(groups.flatMap((g) => g.rows).length).toBe(rows.length);
    for (const g of groups) expect(g.rows.map((r) => rows.indexOf(r))).toEqual([...g.rows.map((r) => rows.indexOf(r))].sort((a, b) => a - b));
    // A person's choice comes before Signet's suggestions, and those before the rows with neither.
    const rank = (k: string) => (k === "" ? 3 : k === "suggested" ? 2 : k.startsWith("suggested:") ? 1 : 0);
    const ranks = groups.map((g) => rank(g.key));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("calls a row Unsure only for a reading doubt", () => {
    expect(unsure({ reads_differ: "instruction", scan: null })).toBe(true);
    expect(unsure({ reads_differ: null, scan: { source: "picture", confidence: 0.6, doubtful: [], open: true } })).toBe(true);
    expect(unsure({ reads_differ: null, scan: { source: "picture", confidence: 0.6, doubtful: [], open: false } })).toBe(false);
  });
});

/**
 * D-578 day-one test (Nikki, UT El Paso): marking a gate and sending it are separate. A gate marked and not yet sent is
 * "Not sent" and the Gate filter's "Not sent yet" lists exactly those; once an expert is asked it leaves the list, and a
 * decided gate never shows as not sent.
 */
describe("Not sent yet", () => {
  it("lists the open gates nobody has asked about, and only those", async () => {
    const { notSent } = await import("./row-filter");
    const { db, rfp_id } = sgi();
    const rows = requirementsView(db, rfp_id).rows;
    const gates = rows.filter((r) => r.gate && r.gate.disposition !== "not_a_gate");
    expect(gates.length).toBeGreaterThan(1);
    const shown = rows.filter((r) => rowMatches(r, { gate: "not_sent" }));
    expect(shown.map((r) => r.id)).toEqual(rows.filter((r) => notSent(r.gate)).map((r) => r.id));
    for (const r of shown) expect([r.gate!.disposition, r.gate!.decided_by, r.gate!.experts.length]).toEqual(["unresolved", null, 0]);
  });

  it("an asked gate and a decided gate are not 'not sent'; a withdrawn ask (not listed) is", async () => {
    const { notSent } = await import("./row-filter");
    const open = { disposition: "unresolved", decided_by: null, experts: [] };
    expect(notSent(open)).toBe(true);
    expect(notSent({ ...open, experts: [{ person_id: "p", name: "Dani", status: "out", due_at: null, answered_at: null, answer: null, verdict: null, via: "row" }] })).toBe(false);
    expect(notSent({ ...open, disposition: "pass", decided_by: "Danielle" })).toBe(false);
    expect(notSent({ ...open, disposition: "not_a_gate", decided_by: "Nikki" })).toBe(false);
    expect(notSent(null)).toBe(false);
  });
});
