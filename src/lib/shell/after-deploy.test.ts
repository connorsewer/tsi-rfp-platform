import { describe, expect, it } from "vitest";
import { isTheMerge, judge, report, withoutKey, writeRefusal, type SiteHealth } from "./after-deploy";

// D-428: what the check after each deploy decides.

const read = (name: string) => ({ name, annotations: { readOnlyHint: true } });
const healthy = (over: Partial<SiteHealth> = {}): SiteHealth => ({
  commit: "1c87c75",
  build: "b-1",
  started_at: "2026-11-07T20:02:00Z",
  key_lanes: ["read"],
  health: { disk: { used_pct: 41 }, background: { stalled: [] }, missing_programs: [] },
  errors: { total: 0, failing: 0, scopes: [], last: [] },
  ...over,
});

describe("the check after each deploy (D-428)", () => {
  it("runs only with a key that can only read", () => {
    expect(writeRefusal([read("list_rfps"), read("site_health")], ["read"])).toBeNull();
    expect(writeRefusal([read("list_rfps")], ["read"])).toMatch(/not served site_health/);
    expect(writeRefusal([read("site_health"), { name: "draft_all", annotations: { readOnlyHint: false } }], null)).toMatch(/can change things \(draft_all\)/);
    expect(writeRefusal([read("site_health"), { name: "edit_answer" }], null)).toMatch(/can change things/);
    expect(writeRefusal([read("site_health")], ["read", "work"])).toMatch(/lanes read, work/);
  });

  it("knows the copy we merged by its commit or its build", () => {
    expect(isTheMerge(healthy(), { commit: "1c87c75b0000" })).toBe(true);
    expect(isTheMerge(healthy(), { commit: "62ccdad7" })).toBe(false);
    expect(isTheMerge(healthy({ commit: null }), { build: "b-1" })).toBe(true);
    // A commit shorter than 7 characters never matches.
    expect(isTheMerge(healthy(), { commit: "1" })).toBe(false);
    expect(isTheMerge(healthy(), { commit: "1c87c7" })).toBe(false);
  });

  it("passes a quiet copy, in the weekly walk's words", () => {
    const v = judge(healthy(), healthy(), 200);
    expect(v).toEqual({ passed: true, failed: [], seen: [] });
    expect(report(healthy(), 30, v).split("\n")[0]).toBe("Commit 1c87c75 started 14:02 Central. Watched 30 minutes. No errors. Passed.");
  });

  it("names the time in the team's zone from the server, and Central when the server says none", () => {
    const v = judge(healthy(), healthy(), 200);
    expect(report(healthy({ team_zone: "America/New_York" }), 30, v)).toMatch(/^Commit 1c87c75 started 15:02 Eastern\./);
    expect(report(healthy({ team_zone: "Not/AZone" }), 30, v)).toMatch(/^Commit 1c87c75 started 14:02 Central\./);
  });

  it("fails on Signet's own errors and only shows the ones that start outside it", () => {
    const errors = {
      total: 3,
      failing: 2,
      scopes: [
        { scope: "queue", n: 2, fails: true },
        { scope: "crm", n: 1, fails: false },
      ],
      last: [{ scope: "queue", ref: "err_ab12cd34", fails: true }],
    };
    const v = judge(healthy(), healthy({ errors }), 200);
    expect(v.passed).toBe(false);
    expect(v.failed).toEqual(["The server logged 2 errors of its own (queue: 2), refs err_ab12cd34."]);
    expect(v.seen).toEqual(["Seen, not failing: 1 error from the CRM."]);
    expect(report(healthy({ errors }), 30, v)).toMatch(/^Commit 1c87c75 started 14:02 Central\. Watched 30 minutes\. Failed\.\n/);

    const outsideOnly = { ...errors, failing: 0, scopes: [errors.scopes[1]], last: [] };
    const quiet = judge(healthy(), healthy({ errors: outsideOnly }), 200);
    expect(quiet.passed).toBe(true);
    expect(report(healthy({ errors: outsideOnly }), 30, quiet).split("\n")[0]).toMatch(/No errors of its own\. Passed\.$/);
  });

  it("fails on a restart, a missing program, a full volume, stopped work or a sign-in page that does not answer", () => {
    const v = judge(
      healthy(),
      healthy({ started_at: "2026-11-07T20:20:00Z", health: { disk: { used_pct: 93 }, background: { stalled: [{ label: "Nightly backup" }] }, missing_programs: ["soffice"] } }),
      502,
    );
    expect(v.failed).toEqual([
      "The server restarted while it was watched.",
      "The server cannot run soffice.",
      "The volume is 93% full.",
      "Background work stopped: Nightly backup.",
      "The sign-in page answered 502.",
    ]);
  });

  it("never prints the key", () => {
    expect(withoutKey("refused rfx_Abcdefgh12345678 for x", "rfx_Abcdefgh12345678")).toBe("refused [key] for x");
    expect(withoutKey("another rfx_Zyxwvuts98765432", undefined)).toBe("another [key]");
  });
});
