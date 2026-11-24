import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { countZonelessDues, dueShape } from "./zoneless-count";

const saved = process.env.TZ;
afterEach(() => {
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;
});

describe("dueShape", () => {
  it("tells an instant from a clock time with no zone, a bare day and text", () => {
    expect(dueShape("2026-11-17T22:00:00.000Z")).toBe("instant");
    expect(dueShape("2026-11-17T14:00:00-08:00")).toBe("instant");
    expect(dueShape("2026-11-17T14:00")).toBe("wall_clock");
    expect(dueShape("2026-11-17")).toBe("bare_day");
    expect(dueShape("Nov 17")).toBe("unreadable");
  });
});

describe("countZonelessDues", () => {
  it("counts every shape and says where a zone-less deadline reads now and after, on a read-only handle", () => {
    process.env.TZ = "UTC";
    const file = `${process.env.TMPDIR ?? "/tmp"}/zoneless-${process.pid}-${Date.now()}.sqlite`;
    const db = openDb(file);
    // The app now refuses a due time with no zone (schema.ts `dueTime`), so an older row is planted the way it once got in: raw SQL.
    const add = (submission_deadline: string, submission_timezone: string | null) => {
      const id = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "OTHER", lifecycle_state: "drafting", submission_timezone }).returning().get().rfp_id;
      db.$client.prepare("UPDATE rfp_opportunities SET submission_deadline = ? WHERE rfp_id = ?").run(submission_deadline, id);
      return id;
    };
    add("2026-11-17T22:00:00.000Z", "America/Los_Angeles");
    const wall = add("2026-11-17T14:00", "America/Los_Angeles");
    const day = add("2026-11-17", null);
    const ro = new Database(file, { readonly: true, fileMustExist: true });
    const deadline = countZonelessDues(ro).find((c) => c.table === "rfp_opportunities" && c.column === "submission_deadline")!;
    ro.close();
    expect(deadline.counts).toEqual({ instant: 1, wall_clock: 1, bare_day: 1, unreadable: 0 });
    const byId = new Map(deadline.moved.map((m) => [m.id, m]));
    // 2 PM read on the server's UTC clock today; 2 PM Pacific after: 8 hours later.
    expect(byId.get(wall)).toMatchObject({ now: "2026-11-17T14:00:00.000Z", browser: "2026-11-17T19:00:00.000Z", after: "2026-11-17T22:00:00.000Z", hours: 8 });
    // Midnight UTC today; noon on TSI's Eastern clock after (D-164).
    expect(byId.get(day)).toMatchObject({ now: "2026-11-17T00:00:00.000Z", browser: "2026-11-17T00:00:00.000Z", after: "2026-11-17T17:00:00.000Z", hours: 17 });
  });
});
