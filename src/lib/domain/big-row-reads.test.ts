import { describe, expect, it, vi } from "vitest";
import { currentJevModel } from "@/lib/ai-gateway/judge";
import { jevCallsToday } from "@/lib/ai-gateway/spend";
import { waitingConversations } from "@/lib/ask/waiting";
import { pendingFor } from "@/lib/changes/proposed";
import { rfpOverview } from "@/lib/rfp/overview";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { openDb, type Db } from "./db";
import { rfp_opportunities } from "./schema";

/** How SQLite reads `table` in each statement `run` sends that reads `column` from it. */
function plans(db: Db, table: string, column: string, run: () => unknown): string[] {
  const client = db.$client;
  const sent = vi.spyOn(client, "prepare");
  run();
  const statements = [...new Set(sent.mock.calls.map(([s]) => s))].filter((s) => /^\s*select/i.test(s) && new RegExp(`from "?${table}"?\\b`, "i").test(s) && s.includes(column));
  sent.mockRestore();
  return statements.map((s) => {
    const q = client.prepare(`EXPLAIN QUERY PLAN ${s}`);
    const steps = q.all(...Array(s.split("?").length - 1).fill("x")) as { detail: string }[];
    return steps.map((r) => r.detail).find((d) => d.includes(table)) ?? "";
  });
}

/** D-654. A row here holds a whole answer or model result, so a page that reads the table end to end holds everyone up. */
describe("tables with large rows", () => {
  const rfp = (db: Db) => db.insert(rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "A buyer" }).returning().get().rfp_id;

  it("adds up AI cost on RFPs and an RFP's Overview without opening the results", () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    for (const read of [() => portfolioRows(db), () => rfpOverview(db, id)]) {
      const found = plans(db, "ai_runs", "cost_usd", read);
      expect(found.length).toBeGreaterThan(0);
      // One step's own few runs may be opened; an RFP's whole list may not.
      for (const p of found) expect(p).toMatch(/COVERING INDEX|task_id=\?/);
    }
  });

  it("finds what waits on a person, and on an RFP, without reading every proposed change", () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    for (const read of [() => waitingConversations(db, "a"), () => pendingFor(db, id)]) {
      const found = plans(db, "proposed_changes", "decision", read);
      expect(found.length).toBeGreaterThan(0);
      for (const p of found) expect(p).toMatch(/^SEARCH/);
    }
  });

  // D-661: every Save, and every read by the judge, asks these two.
  it("finds the newest judge version and counts the day's reads without opening the results", () => {
    const db = openDb(":memory:");
    for (const [column, read] of [["model_id", () => currentJevModel(db)], ["count(*)", () => jevCallsToday(db)]] as const) {
      const found = plans(db, "ai_runs", column, read);
      expect(found.length).toBeGreaterThan(0);
      for (const p of found) expect(p).toMatch(/^SEARCH .*COVERING INDEX/);
    }
  });
});
