import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { openActs } from "./acts";
import { teamViewer } from "./viewer";

/**
 * A question for the buyer that was never sent stays on Today after the questions deadline, but the passed
 * deadline is no date to rank by: it would put the line first as late, ahead of work with real dates.
 */

const NOW = new Date("2031-03-10T12:00:00Z");
const HOUR = 3_600_000;

/** Each generated case opens its own database; it is closed when the case ends. */
const open: Db[] = [];
const fresh = () => {
  const db = openDb(":memory:");
  open.push(db);
  return db;
};
const closeAll = () => {
  for (const db of open.splice(0)) db.$client.close();
};

describe("Today, buyer questions, for any questions deadline", () => {
  it("never ranks a buyer question by a questions deadline that has passed", () => {
    fc.assert(
      fc.property(fc.integer({ min: -24 * 30, max: 24 * 30 }), fc.integer({ min: 1, max: 3 }), (hours, n) => {
        const db = fresh();
        const deadline = new Date(NOW.getTime() + hours * HOUR).toISOString();
        const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Invented County 31-7", issuer_name: "Invented County", questions_deadline: deadline }).returning().get();
        for (let i = 0; i < n; i++) db.insert(S.buyer_questions).values({ rfp_id: rfp.rfp_id, question_text: `Is form ${i} required?`, asked_by: "writer.one" }).run();
        const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "send_buyer_questions");
        // The written question stays on Today either way.
        expect(act).toBeDefined();
        if (hours < 0) expect(act!.dueAt).toBeNull();
        else expect(Date.parse(act!.dueAt!)).toBe(Date.parse(deadline));
      }).afterEach(closeAll),
      { numRuns: 100 },
    );
  }, 60_000);
});
