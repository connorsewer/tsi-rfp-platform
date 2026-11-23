import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sameBidScore } from "@/lib/crm/match";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { proposalDate } from "@/lib/export/proposal/build";
import { bidLoad } from "@/lib/insights/team";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { pastDeadline } from "@/lib/rfp/past-deadline";
import { railRfps } from "@/lib/shell/rail-rfps";
import { daysLeft, isStoredInstant, readInstant, storedInstant } from "./zone";
import { DUE_COLUMNS } from "./zoneless-count";
import { recheckDueIso } from "@/lib/library/recheck-day";
import { personId, actorId } from "@/lib/people/ids";

/**
 * Primitive obsession PR 3: one stored due time, one moment, on every page. A bare-day deadline ("2026-11-17", an older row or
 * a hand edit) reads as noon on the RFP's own clock (D-164) in the header; every other reader must say the same, whatever zone
 * the server runs in. And no new due time can be stored without its zone.
 */
const SERVER_ZONES = ["UTC", "Asia/Tokyo", "America/New_York"];
const saved = process.env.TZ;
afterEach(() => {
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;
});
function inEveryZone<T>(read: () => T): T[] {
  const offsets = new Set<number>();
  const out = SERVER_ZONES.map((tz) => {
    process.env.TZ = tz;
    offsets.add(new Date("2026-11-16T12:00:00Z").getTimezoneOffset());
    return read();
  });
  expect(offsets.size).toBe(SERVER_ZONES.length);
  return out;
}

const ZONE = "America/Los_Angeles";
const BARE = "2026-11-17"; // noon Pacific: 2026-11-17T20:00:00.000Z
const ELEVEN_AM = "2026-11-17T19:00:00.000Z"; // 11 AM Pacific the same day, an hour sooner
// Mon Nov 16, 9:30 PM Pacific: already Nov 17 in UTC, so `new Date(BARE)` (midnight UTC) has gone by, and noon Pacific has not.
const NOW = new Date("2026-11-17T05:30:00.000Z");
const LEAD = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-nikki", name: "Nikki Parker" }).run();
  const rfp = (rfp_name: string, deadline: string) => {
    const id = db
      .insert(S.rfp_opportunities)
      .values({ rfp_name, issuer_name: "Issuer", line_of_business: "HCRCM", lifecycle_state: "drafting", submission_timezone: ZONE, rfp_lead_id: LEAD })
      .returning()
      .get().rfp_id;
    // The app refuses a due time with no zone now, so an older row is planted the way it once got in.
    db.$client.prepare("UPDATE rfp_opportunities SET submission_deadline = ? WHERE rfp_id = ?").run(deadline, id);
    return id;
  };
  const bare = rfp("Bare day", BARE);
  rfp("Eleven", ELEVEN_AM);
  return { db, bare };
}

describe("a bare-day deadline reads one moment on every reader", () => {
  it("is noon on the RFP's clock: not past, due today, sorted after 11 AM, and due soon", () => {
    for (const r of inEveryZone(() => {
      const { db, bare } = seed();
      const row = db.select().from(S.rfp_opportunities).all().find((x) => x.rfp_id === bare)!;
      return {
        moment: readInstant(BARE, ZONE)?.toISOString(),
        header: deadlineState(BARE, ZONE, NOW)?.words,
        days: daysLeft(BARE, NOW, ZONE),
        past: pastDeadline(row, NOW),
        rail: railRfps(db, { ids: [personId("p-nikki"), actorId(LEAD)], keeper: false }, [], NOW).map((x) => x.name),
        dueSoon: bidLoad(db, NOW).find((b) => b.name === "Nikki Parker")?.due_soon,
        letter: proposalDate(BARE, ZONE),
      };
    }))
      expect(r).toEqual({
        moment: "2026-11-17T20:00:00.000Z",
        header: "Due in 1 day",
        days: 1,
        past: false,
        rail: ["Eleven", "Bare day"],
        dueSoon: 2,
        letter: "November 17, 2026",
      });
  });

  it("matches a CRM record by the same moment", () => {
    const side = (submission_deadline: string) => ({ rfp_name: "Billing services", issuer_name: "County of Example", submission_deadline, submission_timezone: ZONE });
    for (const r of inEveryZone(() => sameBidScore(side(BARE), side("2026-11-17T20:00:00.000Z")))) expect(r).toBeGreaterThan(0);
  });
});

describe("only an instant with its zone is stored", () => {
  it("knows an instant from a day, a clock time with no zone and an impossible date", () => {
    expect(isStoredInstant("2026-11-17T20:00:00.000Z")).toBe(true);
    expect(isStoredInstant("2026-11-17T12:00:00-08:00")).toBe(true);
    expect(isStoredInstant("2026-11-17")).toBe(false);
    expect(isStoredInstant("2026-11-17T14:00")).toBe(false);
    expect(isStoredInstant("2026-02-30T12:00:00Z")).toBe(false);
    expect(storedInstant(BARE, ZONE)).toBe("2026-11-17T20:00:00.000Z");
    expect(storedInstant("2026-11-17T14:00", ZONE)).toBe("2026-11-17T22:00:00.000Z");
    // A day that does not exist is not stored as some other day.
    expect(storedInstant("2026-02-30", ZONE)).toBeNull();
    expect(storedInstant("2025-13-01")).toBeNull();
    expect(recheckDueIso("2025-02-30")).toBeNull();
    expect(recheckDueIso("2025-13-01")).toBeNull();
    expect(recheckDueIso("2027-01-31")).toBe("2027-01-31T12:00:00.000Z");
  });

  it("refuses a day or a clock time with no zone in every due-time column, on insert and on update", () => {
    const db = openDb(":memory:");
    const id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting", submission_deadline: ELEVEN_AM }).returning().get().rfp_id;
    expect(() => db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting", submission_deadline: BARE }).run()).toThrow(/stored as an instant/);
    for (const column of ["submission_deadline", "questions_deadline", "next_action_due_at"] as const) {
      for (const bad of [BARE, "2026-11-17T14:00"]) {
        expect(() => db.update(S.rfp_opportunities).set({ [column]: bad }).run(), `${column} ${bad}`).toThrow(/stored as an instant/);
      }
    }
    // Null clears a due time; it is not refused.
    db.update(S.rfp_opportunities).set({ questions_deadline: null }).run();
    expect(db.select().from(S.rfp_opportunities).all().find((r) => r.rfp_id === id)?.submission_deadline).toBe(ELEVEN_AM);
  });

  it("guards each of the counted columns", () => {
    const db = openDb(":memory:");
    const tables = S as unknown as Record<string, Parameters<typeof db.update>[0]>;
    for (const { table, column } of DUE_COLUMNS) {
      expect(() => db.update(tables[table]).set({ [column]: BARE }).run(), `${table}.${column}`).toThrow(/stored as an instant/);
    }
  });
});

describe("no page reads a stored due time on its own", () => {
  const FIELD = /(new Date|Date\.parse)\(.*[.( ](submission_deadline|questions_deadline|next_action_due_at|decision_due_at|planned_at|start_at|due_at|next_review_due_at|dueAt)!?\)/;
  const ALLOWED = new Set(["src/lib/time/zone.ts", "src/lib/time/zoneless-count.ts"]);
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }
  it("reads them only through readInstant (or instantMs, daysLeft, isPast)", () => {
    const found = files("src")
      .filter((path) => !ALLOWED.has(path))
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .map((line, i) => (FIELD.test(line) ? `${path}:${i + 1}` : null))
          .filter((x): x is string => !!x),
      );
    expect(found).toEqual([]);
  });
});
