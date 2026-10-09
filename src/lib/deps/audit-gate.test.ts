import { describe, expect, it } from "vitest";
import { auditProblems, type AuditReport } from "./audit-gate";

const report = (severity: string, url: string): AuditReport => ({
  vulnerabilities: {
    leaf: { name: "leaf", severity, via: [{ source: 1, url, title: "Bad thing", severity }] },
    parent: { name: "parent", severity, via: ["leaf"] },
  },
});
const accepted = [{ ghsa: "GHSA-aaaa-bbbb-cccc", why: "never runs", until: "2026-11-01" }];

describe("the dependency audit gate (G-06)", () => {
  it("fails on a high or critical advisory in what the app ships, once per advisory", () => {
    expect(auditProblems(report("high", "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz"), "2026-10-09", [])).toEqual(["leaf: Bad thing (high, GHSA-xxxx-yyyy-zzzz)"]);
    expect(auditProblems(report("critical", "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz"), "2026-10-09", [])).toHaveLength(1);
  });

  it("passes moderate and low advisories", () => {
    expect(auditProblems(report("moderate", "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz"), "2026-10-09", [])).toEqual([]);
  });

  it("passes an accepted advisory until its date, then fails it again", () => {
    const r = report("high", "https://github.com/advisories/GHSA-aaaa-bbbb-cccc");
    expect(auditProblems(r, "2026-11-01", accepted)).toEqual([]);
    expect(auditProblems(r, "2026-11-02", accepted)).toEqual(["leaf: Bad thing (high, GHSA-aaaa-bbbb-cccc), accepted until 2026-11-01: look again"]);
  });
});
