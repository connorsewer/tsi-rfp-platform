import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { outcome_records, people, rfp_opportunities } from "@/lib/domain/schema";
import { dataToFix } from "./data-fix";
import { EXPORT_VIEWS, everyRfpSheet, insightsWorkbook, readLine, viewSheets } from "./export";
import { leadershipInsights } from "./leadership";

const NOW = new Date("2026-10-28T18:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

async function read(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb;
}

function seeded() {
  const db = openDb(":memory:");
  const barb = db.insert(people).values({ name: "Barb Lucas" }).returning().get();
  db.insert(rfp_opportunities).values({ rfp_name: "Live bid", issuer_name: "County", lifecycle_state: "drafting", submission_deadline: inDays(10), estimated_total_value_usd: 500_000, opportunity_owner_id: barb.person_id }).run();
  const won = db.insert(rfp_opportunities).values({ rfp_name: "Won bid", issuer_name: "City", lifecycle_state: "won_closed", submission_deadline: inDays(-60) }).returning().get();
  db.insert(outcome_records).values({ rfp_id: won.rfp_id, final_outcome: "won", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-5) }).run();
  return db;
}

describe("Insights export", () => {
  it("gives every view sheets with distinct keys, a line on how each was counted, and rows as wide as the columns", () => {
    const db = seeded();
    for (const view of EXPORT_VIEWS) {
      const sheets = viewSheets(db, view, NOW);
      expect(sheets.length).toBeGreaterThan(0);
      expect(new Set(sheets.map((s) => s.key)).size).toBe(sheets.length);
      for (const s of sheets) {
        expect(s.how.length).toBeGreaterThan(10);
        for (const r of s.rows) expect(r).toHaveLength(s.columns.length);
      }
    }
  });

  it("takes its numbers from the views' own figures, not counts of its own", () => {
    const db = seeded();
    const d = leadershipInsights(db, NOW);
    const sheets = viewSheets(db, "leadership", NOW);
    const head = sheets.find((s) => s.key === "headline")!;
    expect(head.rows.find((r) => r[0] === "Live RFPs")).toEqual(["Live RFPs", d.live.count, d.live.value_usd, d.live.valued]);
    expect(sheets.find((s) => s.key === "stages")!.rows.map((r) => r[1])).toEqual(d.stages.map((s) => s.count));
    const fix = viewSheets(db, "fix", NOW);
    expect(fix.map((s) => s.rows.length)).toEqual(dataToFix(db, NOW).groups.map((g) => g.rows.length));
  });

  it("lists every RFP once, with its result and whether the win rate counts it", () => {
    const sheet = everyRfpSheet(seeded());
    expect(sheet.rows).toHaveLength(2);
    const won = sheet.rows.find((r) => r[0] === "Won bid")!;
    expect(won.slice(-2)).toEqual(["Won", "Yes"]);
    expect(sheet.rows.find((r) => r[0] === "Live bid")![4]).toBe("Barb Lucas");
  });

  it("writes a summary with one sheet per card and a how-counted sheet, each opening with when it was read", async () => {
    const db = seeded();
    const file = (await insightsWorkbook(db, { view: "team", part: "summary", crmAt: "2026-10-28T17:55:00Z" }, NOW))!;
    expect(file.name).toBe("Signet Insights - Team - 2026-10-28.xlsx");
    const wb = await read(file.buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual([...viewSheets(db, "team", NOW).map((s) => s.title), "How each number is counted"]);
    const first = wb.worksheets[0];
    expect(first.getCell("A1").value).toBe("Signet Insights · Team · Read Oct 28, 2026, 1:00 PM Central time · CRM synced Oct 28, 2026, 12:55 PM Central time");
    expect(first.getRow(2).getCell(1).value).toBe("Number");
  });

  it("downloads one card on its own, and refuses a card the view does not have", async () => {
    const db = seeded();
    const one = (await insightsWorkbook(db, { view: "leadership", part: "stages", crmAt: null }, NOW))!;
    const wb = await read(one.buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Where the open RFPs are", "How each number is counted"]);
    expect(await insightsWorkbook(db, { view: "leadership", part: "bids", crmAt: null }, NOW)).toBeNull();
  });

  it("shows a deadline on the RFP's own clock, and the Library tiles as the page reads them", () => {
    const db = seeded();
    // 9 PM Central on 1 Nov is 02:00Z on 2 Nov: the sheet says 1 Nov, as the screen does.
    db.insert(rfp_opportunities).values({ rfp_name: "Evening deadline", issuer_name: "Town", lifecycle_state: "drafting", submission_deadline: "2026-11-02T02:00:00Z", submission_timezone: "America/Chicago" }).run();
    expect(everyRfpSheet(db).rows.find((r) => r[0] === "Evening deadline")![3]).toBe("2026-11-01");
    const lib = viewSheets(db, "library", NOW).find((s) => s.key === "headline")!;
    expect(lib.rows.map((r) => r[0])).toEqual(["Library entries", "Of the top 0 entries, reviewed", "To review", "Approved (%)", "Can be used without changes", "Review overdue", "No owner"]);
  });

  it("leaves the CRM out of the first row before the CRM has synced", () => {
    expect(readLine("Leadership", NOW, null)).toBe("Signet Insights · Leadership · Read Oct 28, 2026, 1:00 PM Central time");
  });
});
