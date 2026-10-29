import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { outcome_records, people, rfp_opportunities, sme_questions, tasks } from "@/lib/domain/schema";
import { NO_FILTER } from "./filter";
import { leadershipInsights, STAGE_GROUPS } from "./leadership";
import { quarterKey } from "./members";
import { foldPassReasons, insightsPanel } from "./panel";
import { teamInsights } from "./team";

const NOW = new Date("2026-10-28T18:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function seeded() {
  const db = openDb(":memory:");
  const neil = db.insert(people).values({ name: "Neil Reforsado" }).returning().get();
  const ana = db.insert(people).values({ name: "Ana Diaz", department: "Legal" }).returning().get();
  const rfp = (name: string, entity: "UAS" | "TSI" | null, state: "drafting" | "planning" | "won_closed" | "lost_closed" = "drafting", due = 10) =>
    db
      .insert(rfp_opportunities)
      .values({ rfp_name: name, issuer_name: "County", lifecycle_state: state, entity, submission_deadline: inDays(due), proposal_writer_ids: [neil.person_id] })
      .returning()
      .get();
  const a = rfp("Alpha", "UAS");
  rfp("Bravo", "TSI", "planning");
  rfp("Charlie", null, "drafting", -3);
  const won = rfp("Delta", "UAS", "won_closed", -40);
  const lost = rfp("Echo", "TSI", "lost_closed", -60);
  db.insert(outcome_records).values({ rfp_id: won.rfp_id, final_outcome: "won", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-5) }).run();
  db.insert(outcome_records).values({ rfp_id: lost.rfp_id, final_outcome: "lost", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-20) }).run();
  db.insert(tasks).values({ rfp_id: a.rfp_id, task_type: "draft", title: "Draft", description: "", owner_id: neil.person_id, start_at: inDays(-4), due_at: inDays(2) }).run();
  db.insert(sme_questions).values({ rfp_id: a.rfp_id, subject: "Insurance", body: "Insurance?", domain: "legal", sme_person_id: ana.person_id, status: "awaiting_response", created_at: inDays(-2) }).run();
  db.insert(sme_questions).values({ rfp_id: a.rfp_id, subject: "Bond", body: "Bond?", domain: "legal", sme_person_id: ana.person_id, status: "answered", created_at: inDays(-9), answered_at: inDays(-6) }).run();
  return { db };
}

describe("Insights panel (D-327 part c)", () => {
  it("lists exactly what each Leadership bar counts", () => {
    const { db } = seeded();
    const d = leadershipInsights(db, NOW);
    for (const s of d.stages) expect(insightsPanel(db, NOW, "leadership", NO_FILTER, `stage:${s.key}`)?.total).toBe(s.count);
    for (const q of d.quarters) expect(insightsPanel(db, NOW, "leadership", NO_FILTER, `quarter:${quarterKey(q.label)}`)?.total).toBe(q.won + q.lost);
    for (const s of d.funnel.steps) expect(insightsPanel(db, NOW, "leadership", NO_FILTER, `funnel:${s.key}`)?.total).toBe(s.count);
    const { shown, unexplained } = foldPassReasons(d.funnel);
    for (const r of [...shown, ...unexplained]) expect(insightsPanel(db, NOW, "leadership", NO_FILTER, `pass:${r.reason}`)?.total).toBe(r.count);
    expect(STAGE_GROUPS.length).toBe(d.stages.length);
  });

  it("lists exactly what each Team bar counts, open work under its RFP", () => {
    const { db } = seeded();
    const d = teamInsights(db, NOW);
    for (const b of d.bids) expect(insightsPanel(db, NOW, "team", NO_FILTER, `bids:${b.name}`)?.total).toBe(b.live + b.submitted_12m);
    for (const w of d.work) expect(insightsPanel(db, NOW, "team", NO_FILTER, `work:${w.fn}`)?.total).toBe(w.total);
    for (const r of d.replies) expect(insightsPanel(db, NOW, "team", NO_FILTER, `reply:${r.fn}`)?.total).toBe(r.answered);
    const legal = insightsPanel(db, NOW, "team", NO_FILTER, "work:Legal")!;
    expect(legal.grouped).toBe(true);
    expect(legal.rows[0]).toMatchObject({ rfp: "Alpha", note: "Expert question · Ana Diaz · Waiting 2 days" });
  });

  it("follows the filter, names it in the count line, and drops See all while it narrows", () => {
    const { db } = seeded();
    const all = insightsPanel(db, NOW, "leadership", NO_FILTER, "stage:draft")!;
    expect(all.total).toBe(2);
    expect(all.see_all?.href).toBe("/rfps?stage=draft");
    const uas = insightsPanel(db, NOW, "leadership", { period: "all", company: "UAS", writer: null }, "stage:draft")!;
    expect(uas.total).toBe(1);
    expect(uas.count_line).toBe("1 RFP · All time · UAS");
    expect(uas.see_all).toBeNull();
    expect(uas.rows[0].note).toMatch(/^Due .* · In 10 days$/);
  });

  it("opens nothing for a key it does not know, and an empty panel for a stale one", () => {
    const { db } = seeded();
    expect(insightsPanel(db, NOW, "leadership", NO_FILTER, "work:Legal")).toBeNull();
    expect(insightsPanel(db, NOW, "leadership", NO_FILTER, "stage:nowhere")).toBeNull();
    expect(insightsPanel(db, NOW, "library", NO_FILTER, "stage:draft")).toBeNull();
    expect(insightsPanel(db, NOW, "team", NO_FILTER, "work:Nobody")).toMatchObject({ total: 0, rows: [], count_line: "" });
  });
});
