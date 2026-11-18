import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { summaryWords } from "@/lib/go-no-go/words";
import { packageFor } from "@/lib/portals/package";
import type { PortalMatch, PortalNotice } from "@/lib/portals/types";
import type { FitHistory } from "@/lib/radar/fit";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { daysLeft, TSI_ZONE } from "@/lib/time/zone";
import { decisionInputs, packageCompletenessSummary } from "./context";
import { slaConsequence } from "./decision-view";
import { goNoGoSummary } from "./go-no-go";

/**
 * One deadline, one count (D-053, D-288): "days left" is calendar days on the deadline's own clock, and the day itself
 * is "Due today" until the moment passes, then late. The header, the go/no-go page, the decision line, the AI's inputs
 * and a portal notice all say the same, whatever zone the server runs in.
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
  // The switch took effect: each run was in a different zone.
  expect(offsets.size).toBe(SERVER_ZONES.length);
  return out;
}

const ZONE = "America/Los_Angeles";
// Tue Nov 17 2026, 2:00 PM Pacific (UTC-8).
const DEADLINE = "2026-11-17T22:00:00.000Z";
const MON_8AM = new Date("2026-11-16T16:00:00.000Z"); // 30 hours ahead: one calendar day, ceil gives 2
const MON_1130PM = new Date("2026-11-17T07:30:00.000Z");
const TUE_8AM = new Date("2026-11-17T16:00:00.000Z"); // the day itself, before the moment
const TUE_3PM = new Date("2026-11-17T23:00:00.000Z"); // the day itself, after the moment

function seed(deadline = DEADLINE, timezone: string | null = ZONE) {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Days left RFP", issuer_name: "Issuer", line_of_business: "HCRCM", lifecycle_state: "decision_pending", submission_deadline: deadline, submission_timezone: timezone })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id };
}

const name = (id: string) => id;
/** What every reader says of the one deadline at `now`. */
function readers(now: Date) {
  const { db, rfp_id } = seed();
  const s = goNoGoSummary(db, rfp_id, now);
  const inputs = decisionInputs(db, rfp_id, now);
  return {
    header: daysLeft(DEADLINE, now, ZONE),
    chip: deadlineState(DEADLINE, ZONE, now)?.words,
    goNoGo: s.effort.days_left,
    goNoGoNote: summaryWords(s, { at: now.toISOString(), by: "nikki.parker" }, name, "America/Chicago").glance.find((g) => g.label === "Responses due")?.note,
    ai: inputs.days_remaining,
    aiWords: /Days remaining: -?\d+ calendar days \(([^)]*)\)\./.exec(packageCompletenessSummary(inputs))?.[1],
  };
}

describe("one deadline, one count", () => {
  it("a day and a quarter ahead is one day on every reader", () => {
    for (const r of inEveryZone(() => readers(MON_8AM))) {
      expect(r).toMatchObject({ header: 1, chip: "Due in 1 day", goNoGo: 1, goNoGoNote: "Due in 1 day", ai: 1, aiWords: "Due in 1 day" });
    }
  });

  it("late the evening before is still one day", () => {
    for (const r of inEveryZone(() => readers(MON_1130PM))) expect(r).toMatchObject({ header: 1, goNoGo: 1, goNoGoNote: "Due in 1 day", ai: 1, aiWords: "Due in 1 day" });
  });

  it("the day itself is due today before the moment, and late after it", () => {
    for (const r of inEveryZone(() => [readers(TUE_8AM), readers(TUE_3PM)])) {
      expect(r[0]).toMatchObject({ header: 0, chip: "Due today", goNoGo: 0, goNoGoNote: "Due today", ai: 0, aiWords: "Due today" });
      expect(r[1]).toMatchObject({ header: 0, chip: "Late today", goNoGo: 0, goNoGoNote: "Late today", ai: 0, aiWords: "Late today" });
    }
  });
});

describe("an RFP that names no zone", () => {
  // 12:30 AM Eastern Nov 20 is still Nov 19 in Central: the deadline is read on TSI's clock (D-164), never the viewer's.
  const deadline = "2026-11-20T05:30:00.000Z";
  const now = new Date("2026-11-19T15:00:00.000Z");
  it("gives the header's count on the go/no-go note, whoever reads it", () => {
    for (const r of inEveryZone(() => {
      const { db, rfp_id } = seed(deadline, null);
      const s = goNoGoSummary(db, rfp_id, now);
      return { header: daysLeft(deadline, now, null), goNoGo: s.effort.days_left, note: summaryWords(s, { at: now.toISOString(), by: "x" }, name, "America/Chicago").glance.find((g) => g.label === "Responses due")?.note };
    }))
      expect(r).toEqual({ header: 1, goNoGo: 1, note: "Due in 1 day" });
  });
});

describe("a go/no-go version made before the count changed", () => {
  it("keeps the number it froze", () => {
    const { db, rfp_id } = seed();
    const s = goNoGoSummary(db, rfp_id, MON_8AM);
    const { timezone: _drop, ...old } = s.effort;
    const note = summaryWords({ ...s, effort: { ...old, days_left: 2 } }, { at: MON_8AM.toISOString(), by: "x" }, name, ZONE).glance.find((g) => g.label === "Responses due")?.note;
    expect(note).toBe("Due in 2 days");
  });
});

describe("the decision line", () => {
  const due = "2026-11-17T22:00:00.000Z"; // decision due Tue 2 PM Pacific; deadline a week later
  const deadline = "2026-11-24T22:00:00.000Z";
  const line = (now: Date) => slaConsequence({ due, deadline, decidedAt: null, now, fmt: () => "Nov 17", zone: ZONE });
  it("is not yet due before the moment on the day itself", () => {
    expect(line(TUE_8AM)).toBe("Deciding on Nov 17 leaves the plan 7 of its 7 days.");
  });
  it("was due once the moment has passed", () => {
    expect(line(TUE_3PM)).toBe("The decision was due Nov 17. Each day it waits comes off the plan's 7 days.");
  });
  it("counts the plan on the deadline's calendar", () => {
    expect(line(MON_8AM)).toBe("Deciding on Nov 17 leaves the plan 7 of its 8 days.");
  });
});

describe("a portal notice", () => {
  const match = { search: "Billing", line_of_business: "HCRCM", matched: ["billing"] } as unknown as PortalMatch;
  const history: FitHistory = { bids: [], questionnaires: [] };
  const watchFor = (due: string, now: Date) => packageFor({ source: "sam", notice_id: "n", country: "US", buyer: "Buyer", due, documents: [] } as unknown as PortalNotice, match, history, now).watch[0];
  // TSI's clock: Tue Nov 17, 2:00 PM Eastern.
  const at = "2026-11-17T19:00:00.000Z";
  it("says today, tomorrow and in N days on TSI's clock", () => {
    expect(watchFor(at, new Date("2026-11-17T14:00:00.000Z"))).toMatch(/, today\.$/);
    expect(watchFor(at, new Date("2026-11-16T14:00:00.000Z"))).toMatch(/, tomorrow\.$/);
    expect(watchFor(at, new Date("2026-11-07T14:00:00.000Z"))).toMatch(/, in 10 days\.$/);
    expect(watchFor(at, new Date("2026-11-06T14:00:00.000Z")) ?? "").not.toMatch(/Responses/);
  });
  it("reads a bare day or a floating midnight as the end of that day", () => {
    const noon = new Date("2026-11-17T17:00:00.000Z");
    expect(watchFor("2026-11-17", noon)).toMatch(/, today\.$/);
    expect(watchFor("2026-11-17T00:00:00", noon)).toMatch(/, today\.$/);
    expect(watchFor("2026-11-17", new Date("2026-11-18T05:30:00.000Z"))).toMatch(/^Responses were due /);
  });
  it("says a notice past its due moment was due, never a negative count", () => {
    expect(watchFor(at, new Date("2026-11-17T20:00:00.000Z"))).toMatch(/^Responses were due /);
    expect(watchFor(at, new Date("2026-11-19T14:00:00.000Z"))).toMatch(/^Responses were due /);
  });
  it("reads on TSI's clock", () => expect(TSI_ZONE).toBe("America/New_York"));
});

describe("no reader divides a deadline by a day", () => {
  const FILES = ["src/lib/go-no-go/words.ts", "src/lib/decide/go-no-go.ts", "src/lib/decide/context.ts", "src/lib/decide/decision-view.ts", "src/lib/decide/plan.ts", "src/lib/decide/tier.ts", "src/lib/decide/package.ts", "src/lib/portals/package.ts"];
  const COUNT = /Math\.(?:ceil|floor|round)\([^;]*\/\s*(?:DAY|DAY_MS|86_400_000|86400000|864e5)\b/;
  it("counts days only through daysLeft", () => {
    const found = FILES.flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line, i) => (COUNT.test(line) && !(path.endsWith("decision-view.ts") && /const late = /.test(line)) ? `${path}:${i + 1}` : null))
        .filter((x): x is string => !!x),
    );
    expect(found).toEqual([]);
  });
});
