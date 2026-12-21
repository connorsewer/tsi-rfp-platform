import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { ai_runs, people, rfp_opportunities, triage_decision_packages, zoho_rfp_records } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { portfolioRows } from "./portfolio";
import { rfpOpenWork } from "./open-work-lines";
import { inView, lifecycleFacts, matchesFilter, portfolioCsv } from "./portfolio-views";
import { viewerOf } from "@/lib/today/viewer";

const NOW = new Date("2026-09-23T12:00:00Z");

function seed() {
  const db = openDb(":memory:");
  const nikki = db.insert(people).values({ name: "Nikki Parker" }).returning().get();
  const soon = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Due soon", issuer_name: "City of Regina", submission_deadline: "2026-09-24T12:00:00.000Z", opportunity_owner_id: nikki.person_id })
    .returning()
    .get();
  const sgi = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Collections, \"Services\"", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", support_tier: "white_glove", lifecycle_state: "drafting", submission_deadline: "2026-10-22T20:00:00.000Z" })
    .returning()
    .get();
  db.insert(ai_runs)
    .values([0.5, 0.21].map((cost_usd) => ({ rfp_id: sgi.rfp_id, correlation_id: "c", task_id: "t", task_version: "1", kind: "generate" as const, provider: "openai" as const, model_id: "m", prompt_hash: "h", schema_version: "1", cost_usd, status: "ok" as const })))
    .run();
  return { db, soon, sgi };
}

describe("RFPs portfolio", () => {
  it("orders by priority and carries names, spend and the handoff card", () => {
    const { db, soon, sgi } = seed();
    const rows = portfolioRows(db, NOW);
    expect(rows.map((r) => r.rfp_id)).toEqual([soon.rfp_id, sgi.rfp_id]);
    expect(rows[0]).toMatchObject({ priority: 1, owner_name: "Nikki Parker", lead_name: null, spend_usd: 0 });
    expect(rows[1]).toMatchObject({ short_name: "SGI RFP 26-26", schedule: "green" });
    expect(rows[1].spend_usd).toBeCloseTo(0.71);
    expect(rows[1].handoff.who).toMatch(/owner/i);
  });

  it("marks an RFP the viewer's own by the header's rule (D-355), and nobody's with no viewer", () => {
    const { db, soon, sgi } = seed();
    const owner = soon.opportunity_owner_id!;
    const rows = portfolioRows(db, NOW, [], [owner]);
    expect(rows.find((r) => r.rfp_id === soon.rfp_id)?.mine).toBe(true);
    expect(rows.find((r) => r.rfp_id === sgi.rfp_id)?.mine).toBe(false);
    expect(portfolioRows(db, NOW).every((r) => !r.mine)).toBe(true);
  });

  it("before drafting, reads the next action from the RFP's top open act on Today, linked to where it's done", () => {
    const { db, soon } = seed();
    db.update(rfp_opportunities).set({ next_action: "Read the package" }).run();
    const acts = openActs(db, viewerOf({ actor_id: "nobody" }), NOW);
    const rows = portfolioRows(db, NOW, acts);
    const top = acts.find((a) => a.rfpId === soon.rfp_id)!;
    expect(top).toBeDefined();
    expect(rows.find((r) => r.rfp_id === soon.rfp_id)).toMatchObject({ next_action: top.title, next_action_href: top.href, open_count: null });
    // Without Today's acts nothing shows: a stage's stored line is never the next step (D-481 step 5).
    expect(portfolioRows(db, NOW).find((r) => r.rfp_id === soon.rfp_id)).toMatchObject({ next_action: null, next_action_due_at: null, next_action_href: null });
  });

  it("from drafting, reads the next step and the count from open work, as the RFP's chip and Overview do (D-481 step 3)", () => {
    const { db, sgi } = seed();
    db.update(rfp_opportunities).set({ next_action: "Draft the responses" }).run();
    const { lines, next } = rfpOpenWork(db, sgi.rfp_id, { now: NOW });
    const row = portfolioRows(db, NOW, openActs(db, viewerOf({ actor_id: "nobody" }), NOW)).find((r) => r.rfp_id === sgi.rfp_id)!;
    expect(next).not.toBeNull();
    // The stored note and Today's acts give way: the list says what the RFP's own pages say.
    expect(row).toMatchObject({ next_action: next!.words, next_action_href: next!.place!.href, next_action_due_at: null, open_count: lines.length });
  });

  it("says Watch for an overdue next step, and nothing with no deadline and nothing late", () => {
    const { db } = seed();
    const late = db
      .insert(rfp_opportunities)
      .values({ rfp_name: "Decision overdue", issuer_name: "Denver Health", lifecycle_state: "decision_pending", next_action: "Record the pursue decision", next_action_due_at: "2026-09-05T16:00:00.000Z" })
      .returning()
      .get();
    // D-481 step 5: the late decision comes from Today's act, which carries the package's decision due date.
    db.insert(triage_decision_packages)
      .values({ rfp_id: late.rfp_id, package_completeness_summary: "s", executive_summary: "s", gate_summary: {}, attractiveness_summary: {}, delivery_feasibility_summary: {}, risk_summary: {}, recommended_decision: "pursue", recommended_support_tier: "standard", recommendation_confidence: 0.7, decision_due_at: "2026-09-05T21:00:00.000Z" })
      .run();
    const quiet = db.insert(rfp_opportunities).values({ rfp_name: "No files yet", issuer_name: "Unity Health", lifecycle_state: "package_acquisition" }).returning().get();
    expect(portfolioRows(db, NOW).find((r) => r.rfp_id === late.rfp_id)?.schedule).toBeNull();
    const rows = portfolioRows(db, NOW, openActs(db, viewerOf({ actor_id: "nobody" }), NOW));
    expect(rows.find((r) => r.rfp_id === late.rfp_id)?.schedule).toBe("amber");
    const none = rows.find((r) => r.rfp_id === quiet.rfp_id)!;
    expect(none.schedule).toBeNull();
    // The CSV leaves the cell empty rather than writing "On track".
    const csv = portfolioCsv([none]).split("\r\n");
    const at = csv[0].split(",").indexOf("Schedule");
    expect(csv[1].split(",")[at]).toBe("");
  });

  it("gives the CRM line no due date, so an old stored one never reads as Watch", () => {
    const { db } = seed();
    const crm = db
      .insert(rfp_opportunities)
      .values({ rfp_name: "From the CRM", issuer_name: "Regina Health", lifecycle_state: "package_acquisition", submission_deadline: "2026-11-30T20:00:00.000Z", next_action_due_at: "2026-09-01T16:00:00.000Z" })
      .returning()
      .get();
    db.insert(zoho_rfp_records).values({ zoho_record_id: "z-1", rfp_id: crm.rfp_id }).run();
    const row = portfolioRows(db, NOW).find((r) => r.rfp_id === crm.rfp_id)!;
    expect(row).toMatchObject({ next_action: "Tracked in the CRM", next_action_due_at: null, schedule: "green" });
  });

  it("filters the six views and the text filter", () => {
    const { db } = seed();
    const rows = portfolioRows(db, NOW);
    expect(rows.filter((r) => inView(r, "due72", NOW)).map((r) => r.rfp_name)).toEqual(["Due soon"]);
    // D-332: a deadline that has gone by is late, never "Due in 3 days" (X-16).
    const later = new Date("2026-09-24T13:00:00Z");
    expect(portfolioRows(db, later).filter((r) => inView(r, "due72", later))).toEqual([]);
    expect(rows.filter((r) => inView(r, "white-glove", NOW))).toHaveLength(1);
    expect(rows.filter((r) => inView(r, "awaiting-sme", NOW))).toHaveLength(0);
    expect(rows.filter((r) => matchesFilter(r, "26-26")).map((r) => r.short_name)).toEqual(["SGI RFP 26-26"]);
    expect(rows.filter((r) => matchesFilter(r, "regina due"))).toHaveLength(1);
  });

  it("says the lifecycle mix and writes a CSV a spreadsheet can't execute", () => {
    const { db } = seed();
    const rows = portfolioRows(db, NOW);
    expect(lifecycleFacts(rows, true)).toBe("2 RFPs · 1 in Triage · 1 in Draft");
    const csv = portfolioCsv([{ ...rows[1], next_action: "=HYPERLINK(1)" }]).split("\r\n");
    expect(csv[0].startsWith("Priority,Name,Issuer")).toBe(true);
    expect(csv[1]).toContain('"Collections, ""Services"""');
    expect(csv[1]).toContain("'=HYPERLINK(1)");
    expect(csv[1].endsWith(",0.71")).toBe(true);
  });
});
