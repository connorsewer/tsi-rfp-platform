import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { outcome_records, people, rfp_opportunities } from "@/lib/domain/schema";
import { insightsWorkbook } from "./export";
import { filterNotes, filterWords, NO_FILTER, parseFilter, periodRange, previousRange, quarterTip, scopeOf } from "./filter";
import { leadershipInsights } from "./leadership";
import { teamInsights } from "./team";

const NOW = new Date("2026-10-28T18:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function seeded() {
  const db = openDb(":memory:");
  const neil = db.insert(people).values({ name: "Neil Reforsado" }).returning().get();
  const jo = db.insert(people).values({ name: "Joanna Cruz" }).returning().get();
  const rfp = (name: string, entity: "UAS" | "TSI" | null, writer: string | null, state: "drafting" | "won_closed" | "lost_closed" = "drafting", due = 10) =>
    db
      .insert(rfp_opportunities)
      .values({ rfp_name: name, issuer_name: "County", lifecycle_state: state, entity, submission_deadline: inDays(due), proposal_writer_ids: writer ? [writer] : [] })
      .returning()
      .get();
  rfp("UAS live", "UAS", neil.person_id);
  rfp("TSI live", "TSI", jo.person_id);
  rfp("No company live", null, null);
  const won = rfp("UAS won this month", "UAS", neil.person_id, "won_closed", -40);
  const lost = rfp("TSI lost last year", "TSI", jo.person_id, "lost_closed", -500);
  db.insert(outcome_records).values({ rfp_id: won.rfp_id, final_outcome: "won", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-5) }).run();
  db.insert(outcome_records).values({ rfp_id: lost.rfp_id, final_outcome: "lost", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-400) }).run();
  return { db, neil, jo };
}

describe("Insights filter row (D-327)", () => {
  it("reads the URL, and anything it does not know reads as no filter", () => {
    expect(parseFilter(new URLSearchParams("period=12m&company=UAS"), "leadership")).toEqual({ period: "12m", company: "UAS", writer: null });
    expect(parseFilter(new URLSearchParams("period=week&company=ACME"), "leadership")).toEqual(NO_FILTER);
    // Writer is Team's alone; Library and Data to fix take no filter.
    expect(parseFilter(new URLSearchParams("writer=p1"), "leadership").writer).toBeNull();
    expect(parseFilter(new URLSearchParams("writer=p1"), "team").writer).toBe("p1");
    expect(parseFilter({ period: "quarter", company: "none" }, "library")).toEqual(NO_FILTER);
    expect(parseFilter({ company: "none" }, "team").company).toBe("none");
  });

  it("spans a period and the one before it", () => {
    expect(periodRange("all", NOW)).toBeNull();
    // The team's clock (D-164): midnight Oct 1 in Chicago is 05:00Z.
    expect(new Date(periodRange("quarter", NOW)!.start).toISOString()).toBe("2026-10-01T05:00:00.000Z");
    expect(new Date(previousRange("quarter", NOW)!.start).toISOString()).toBe("2026-07-01T05:00:00.000Z");
    expect(previousRange("12m", NOW)!.end).toBe(periodRange("12m", NOW)!.start);
    expect(quarterTip(NOW)).toBe("This quarter is October to December 2026, counted to today.");
  });

  it("narrows live work by company and says how many RFPs have none", () => {
    const { db } = seeded();
    expect(leadershipInsights(db, NOW).live.count).toBe(3);
    const uas = leadershipInsights(db, NOW, { period: "all", company: "UAS", writer: null });
    expect(uas.live.count).toBe(1);
    expect(uas.no_company).toBe(1);
    expect(uas.none_match).toBe(false);
    expect(leadershipInsights(db, NOW, { period: "all", company: "none", writer: null }).live.count).toBe(1);
    expect(scopeOf(db, { period: "all", company: "VETVANTAGE", writer: null }).ids?.size).toBe(0);
    expect(leadershipInsights(db, NOW, { period: "all", company: "VETVANTAGE", writer: null }).none_match).toBe(true);
  });

  it("counts results by the date confirmed, with the period before for the comparison, and leaves live work alone", () => {
    const { db } = seeded();
    const all = leadershipInsights(db, NOW);
    expect([all.win.won, all.win.lost, all.before]).toEqual([1, 1, null]);
    const year = leadershipInsights(db, NOW, { period: "12m", company: null, writer: null });
    expect([year.win.won, year.win.lost, year.win.rate]).toEqual([1, 0, 1]);
    expect([year.before!.win.won, year.before!.win.lost]).toEqual([0, 1]);
    expect(year.live.count).toBe(all.live.count);
    // The quarter before has no result: the comparison has no rate, which the tile says as "none yet".
    expect(leadershipInsights(db, NOW, { period: "quarter", company: null, writer: null }).before!.win.rate).toBeNull();
  });

  it("shows one writer's line on Team, and the RFPs with no writer", () => {
    const { db, neil } = seeded();
    const t = teamInsights(db, NOW, { period: "all", company: null, writer: neil.person_id });
    expect(t.bids.map((b) => b.name)).toEqual(["Neil Reforsado"]);
    expect(t.no_writer).toBe(1);
    expect(filterNotes({ period: "12m", company: "UAS", writer: neil.person_id }, { no_company: 1, no_writer: 2, unlinked: 3 })).toEqual([
      "Period changes only how bids turned out. Open work is always shown as of today.",
      "1 RFP with no company is left out.",
      "2 RFPs with no writer are left out.",
      "3 items not tied to an RFP are left out.",
    ]);
    expect(filterWords(db, { period: "12m", company: "UAS", writer: neil.person_id })).toBe("Last 12 months · UAS · Neil Reforsado");
    expect(filterWords(db, NO_FILTER)).toBe("All time · all companies");
  });

  it("names the filter in the file's name and first row, and lists only the RFPs it keeps", async () => {
    const { db } = seeded();
    const file = (await insightsWorkbook(db, { view: "leadership", part: "rows", crmAt: null, filter: { period: "12m", company: "UAS", writer: null } }, NOW))!;
    expect(file.name).toBe("Signet Insights - Every RFP - UAS 12 months - 2026-10-28.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    expect(String(ws.getCell("A1").value)).toMatch(/^Signet Insights · Every RFP · Last 12 months · UAS · Read /);
    expect(ws.rowCount - 2).toBe(2);
    // A view with no filter row ignores one in the URL.
    const lib = (await insightsWorkbook(db, { view: "library", part: "summary", crmAt: null, filter: { period: "12m", company: "UAS", writer: null } }, NOW))!;
    expect(lib.name).toBe("Signet Insights - Library - 2026-10-28.xlsx");
  });
});
