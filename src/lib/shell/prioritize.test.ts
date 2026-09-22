import { describe, expect, it } from "vitest";
import { prioritize, type Prioritizable } from "./prioritize";

const row = (id: string, submission_deadline: string | null, blocker: string | null, lifecycle_state: string) =>
  ({ id, submission_deadline, blocker, lifecycle_state }) as Prioritizable & { id: string };

describe("prioritize", () => {
  it("puts the nearest deadline first and nulls last", () => {
    const rows = [
      row("no-deadline", null, null, "drafting"),
      row("late", "2026-12-01T17:00:00Z", null, "drafting"),
      row("soon", "2026-09-23T17:00:00Z", null, "drafting"),
      row("mid", "2026-10-15T17:00:00Z", null, "drafting"),
      row("no-deadline-blocked", null, "Waiting on portal access", "drafting"),
    ];
    expect(prioritize(rows).map((r) => r.id)).toEqual(["soon", "mid", "late", "no-deadline-blocked", "no-deadline"]);
  });

  it("breaks a deadline tie on a blocker, then on lifecycle order", () => {
    const d = "2026-09-25T17:00:00Z";
    const rows = [
      row("clear-late-state", d, null, "submission_ready"),
      row("clear-early-state", d, null, "package_acquisition"),
      row("blocked", d, "No Q&A response", "submission_ready"),
    ];
    expect(prioritize(rows).map((r) => r.id)).toEqual(["blocked", "clear-early-state", "clear-late-state"]);
  });

  it("does not mutate its input", () => {
    const rows = [row("b", "2026-11-01", null, "drafting"), row("a", "2026-10-01", null, "drafting")];
    prioritize(rows);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});
