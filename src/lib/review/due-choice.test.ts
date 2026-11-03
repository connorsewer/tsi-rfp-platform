import { execSync } from "node:child_process";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { dayAfter, dueAtFor, dueRefusal, dueWords, usualDueAt, weekendNote, workdayAfter, workdays } from "./due-choice";

// D-359: a moment shows its year only when it is not this year, so these words are read on a fixed clock.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

// Mon Oct 26 2026, 9:10 AM Central.
const now = new Date("2026-10-26T14:10:00Z");

describe("D-300 due choice", () => {
  it("counts calendar days from today on the team's clock", () => {
    expect(dayAfter(1, now, "America/Chicago")).toBe("2026-10-27");
    expect(dayAfter(3, now, "America/Chicago")).toBe("2026-10-29");
    // Late evening Central is already tomorrow in UTC; the day still turns over in Central.
    expect(dayAfter(1, new Date("2026-10-27T03:30:00Z"), "America/Chicago")).toBe("2026-10-27");
  });

  it("ends the day on TSI's clock, the same as a moved due date", () => {
    expect(dueAtFor("2026-10-27")).toBe("2026-10-28T03:59:00.000Z");
    expect(usualDueAt(3, now)).toBe(dueAtFor(workdayAfter(3, now)));
  });

  it("says the moment once, with its zone", () => {
    expect(dueWords(dueAtFor("2026-10-27"))).toBe("the end of Tue, Oct 27, Eastern time");
    // A due with a time of its own, set before D-300.
    expect(dueWords("2026-10-27T18:10:00Z", "America/Chicago")).toBe("Tue, Oct 27, 1:10 PM Central time");
  });

  it("refuses a day before today or not a day", () => {
    expect(dueRefusal("2026-10-25", now)).toBe("Pick today or a later day.");
    expect(dueRefusal("2026-10-26", now)).toBeNull();
    expect(dueRefusal("soon", now)).toBe("Choose a due date.");
    expect(dueRefusal("2026-02-31", now)).toBe("Choose a due date.");
    // 11:30 PM Central is already past the end of that day on TSI's clock.
    expect(dueRefusal("2026-10-26", new Date("2026-10-27T04:30:00Z"))).toBe("Pick today or a later day.");
    expect(dueRefusal("2026-10-27", new Date("2026-10-27T04:30:00Z"))).toBeNull();
  });
});

describe("D-343 working days", () => {
  const at = (iso: string) => new Date(iso);
  it("counts Monday to Friday only", () => {
    // Wed Oct 28 (Lisa's Oregon items): 3 working days is Mon Nov 2, not Sat Oct 31.
    const wed = at("2026-10-28T15:00:00Z");
    expect([1, 2, 3].map((d) => workdayAfter(d, wed, "America/Chicago"))).toEqual(["2026-10-29", "2026-10-30", "2026-11-02"]);
    // Friday, Saturday and Sunday sends all land on Mon, Tue, Wed.
    for (const day of ["2026-10-30", "2026-10-31", "2026-11-01"]) {
      expect([1, 2, 3].map((d) => workdayAfter(d, at(`${day}T15:00:00Z`), "America/Chicago"))).toEqual(["2026-11-02", "2026-11-03", "2026-11-04"]);
    }
    // A policy of 5 from a Monday is the next Monday.
    expect(workdayAfter(5, now, "America/Chicago")).toBe("2026-11-02");
    // Late Friday evening Central is Saturday in UTC; the day still turns over in Central.
    expect(workdayAfter(1, at("2026-10-31T03:30:00Z"), "America/Chicago")).toBe("2026-11-02");
  });

  it("names the count and a picked weekend day", () => {
    expect(workdays(1)).toBe("1 working day");
    expect(workdays(3)).toBe("3 working days");
    expect(weekendNote("2026-10-31")).toBe("This is a Saturday. Monday is the next working day.");
    expect(weekendNote("2026-11-01")).toBe("This is a Sunday. Monday is the next working day.");
    expect(weekendNote("2026-11-02")).toBeNull();
    expect(weekendNote("")).toBeNull();
  });

  it("every send counts its usual day with the one function", () => {
    // The dialogs (ExpertDue), the server's sends and Ask's cards all reach workdayAfter; nothing counts calendar days.
    const callers = execSync("grep -rlnE '(^|[^a-zA-Z])dayAfter\\(' src --include=*.ts --include=*.tsx || true", { encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !/\.test\.tsx?$/.test(f) && !f.endsWith("due-choice.ts"));
    expect(callers).toEqual([]);
    const usual = execSync("grep -rln 'usualDueAt\\|useUsualDueDay\\|workdayAfter' src --include=*.ts --include=*.tsx", { encoding: "utf8" });
    for (const f of ["src/components/write/expert-due.tsx", "src/lib/review/sme.ts", "src/lib/review/packets.ts", "src/lib/review/due-choice.ts"]) expect(usual).toContain(f);
  });
});
