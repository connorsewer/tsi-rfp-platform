import { clearFixturePeople, seedAccounts } from "@/test/people";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { monthDay } from "@/lib/format/date";
import { setQuestionDue } from "@/lib/review/sme";
import { isOverdue, smeView } from "@/lib/review/sme-view";
import { doneToday } from "@/lib/today/acts";
import { daysLeft, startOfDayIn } from "./zone";
import { recordEvents } from "@/lib/domain/events";

/**
 * N4. Every day the app reasons about is the team's (Central by default, D-164), so the answers can't
 * move with the server's zone. Each check runs with the process in UTC, Tokyo and Eastern and must
 * print the same thing. 11:30 PM Central on Sep 24 is already Sep 25 in UTC and Eastern.
 */
const LATE = new Date("2026-09-25T04:30:00.000Z"); // 11:30 PM CDT, Thu Sep 24
const AFTER_MIDNIGHT = new Date("2026-09-25T05:30:00.000Z"); // 12:30 AM CDT, Fri Sep 25
const SERVER_ZONES = ["UTC", "Asia/Tokyo", "America/New_York"];

const saved = process.env.TZ;
afterEach(() => {
  process.env.TZ = saved;
  vi.useRealTimers();
});

/** Run `read` once per server zone and return what each run saw. */
function inEveryZone<T>(read: () => T): T[] {
  return SERVER_ZONES.map((tz) => {
    process.env.TZ = tz;
    return read();
  });
}

describe("TSI's day, whatever the server's zone", () => {
  it("really changes the server's zone between runs", () => {
    const offsets = inEveryZone(() => new Date(LATE).getTimezoneOffset());
    expect(offsets).toEqual([0, -540, 240]);
  });

  it("starts the day and names it on TSI's clock", () => {
    for (const r of inEveryZone(() => ({ start: startOfDayIn(LATE).toISOString(), next: startOfDayIn(LATE, undefined, 1).toISOString(), day: monthDay(LATE.toISOString()) }))) {
      expect(r).toEqual({ start: "2026-09-24T05:00:00.000Z", next: "2026-09-25T05:00:00.000Z", day: "Sep 24" });
    }
  });

  it("counts days left in whole TSI days: today 0, tomorrow 1, yesterday -1", () => {
    const endOf = (day: string) => new Date(`${day}T04:59:00.000Z`); // 11:59 PM CDT the day before
    for (const r of inEveryZone(() => ({
      today: daysLeft(endOf("2026-09-25"), LATE),
      tomorrow: daysLeft(endOf("2026-09-26"), LATE),
      yesterday: daysLeft(endOf("2026-09-24"), LATE),
      // A deadline read as a string, as the RFP header, Today and the portfolio read one. A deadline
      // naming no zone counts on TSI's Eastern clock (D-053), where it is already Sep 25.
      label: deadlineState("2026-09-25T13:00:00.000Z", null, LATE)?.words,
    }))) {
      expect(r).toEqual({ today: 0, tomorrow: 1, yesterday: -1, label: "Due today" });
    }
  });

  it("keeps Today's done list to TSI's day", () => {
    const db = openDb(":memory:");
    const event = (event_at: string, id: string) => ({ correlation_id: id, event_type: "sme_question.answered" as const, actor_type: "user" as const, actor_id: "nikki.parker", event_at, related_object_type: "sme_question", related_object_id: id });
    recordEvents(db, [event("2026-09-24T14:00:00.000Z", "morning"), event("2026-09-24T03:00:00.000Z", "night-before")]);
    for (const r of inEveryZone(() => doneToday(db, "nikki.parker", LATE).length)) expect(r).toBe(1);
  });

  it("agrees on overdue between the due-date check and the expert-question list", () => {
    for (const r of inEveryZone(() => {
      const db = openDb(":memory:");
      // Nikki signs in, as live; the other fixture people are left out (D-447).
      clearFixturePeople(db);
      seedAccounts(db, { person_id: "p-nikki", actor_id: "nikki.parker" });
      const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
      const q = db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, domain: "security", subject: "MFA", body: "Is MFA enforced?", status: "awaiting_response", due_at: "2026-09-20T16:00:00.000Z" }).returning().get();
      db.insert(people).values({ name: "Away Through Thursday", away_until: "2026-09-24" }).run();
      // At 10:30 PM Central, Thursday is still today: it may be picked, and it isn't overdue yet. A
      // picked day still ends at 11:59 PM Eastern (D-164), so it reads as the same day on every US clock.
      const EVENING = new Date("2026-09-25T03:30:00.000Z");
      const moved = setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-24", actor_id: "nikki.parker", now: EVENING });
      vi.useFakeTimers({ now: EVENING, toFake: ["Date"] });
      const [late] = smeView(db, rfp.rfp_id);
      vi.setSystemTime(AFTER_MIDNIGHT);
      const [next] = smeView(db, rfp.rfp_id);
      vi.useRealTimers();
      return {
        moved: moved.ok,
        overdueLate: isOverdue(late, EVENING),
        overdueAfterMidnight: isOverdue(next, AFTER_MIDNIGHT),
        // Away through Thursday means not offered until Friday on the team's clock.
        offeredLate: late.candidates?.length ?? 0,
        offeredAfterMidnight: next.candidates?.length ?? 0,
      };
    })) {
      // Nikki is offered both times; the person away through Thursday only after midnight.
      expect(r).toEqual({ moved: true, overdueLate: false, overdueAfterMidnight: true, offeredLate: 1, offeredAfterMidnight: 2 });
    }
  });
});
