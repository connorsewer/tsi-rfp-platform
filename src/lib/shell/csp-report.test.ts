import { describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { cspPolicy } from "./csp";
import { CSP_WINDOW_MS, cspReportCounts, parseCspReports, recordCspReports } from "./csp-report";

describe("CSP reports (G-32a)", () => {
  it("names the report route in the policy", () => {
    expect(cspPolicy("n", false)).toContain("report-uri /api/csp-report");
  });

  it("keeps the rule, the kind of thing blocked and a token-free path, never the sample or full URLs", () => {
    const old = JSON.stringify({
      "csp-report": {
        "document-uri": "https://site.example/r/secret-token-123/file/abc?x=1",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://cdn.evil.example/path/x.js?id=42",
        "script-sample": "alert(document.cookie)",
        disposition: "report",
      },
    });
    expect(parseCspReports(old)).toEqual([{ directive: "script-src-elem", blocked: "https://cdn.evil.example", page: "/r/…/file/abc", disposition: "report" }]);
    const api = JSON.stringify([
      { type: "csp-violation", body: { documentURL: "https://site.example/welcome/inv-1", effectiveDirective: "style-src-attr", blockedURL: "inline", disposition: "enforce", sample: "color:red" } },
      { type: "deprecation", body: {} },
      { type: "csp-violation", body: { documentURL: "https://site.example/today", effectiveDirective: "made-up-rule", blockedURL: "data:text/html,<b>x</b>" } },
    ]);
    expect(parseCspReports(api)).toEqual([
      { directive: "style-src-attr", blocked: "inline", page: "/welcome/…", disposition: "enforce" },
      { directive: "other", blocked: "data", page: "/today", disposition: "report" },
    ]);
    expect(JSON.stringify(parseCspReports(old) + JSON.stringify(parseCspReports(api)))).not.toMatch(/secret|cookie|color|id=42|inv-1/);
  });

  it("ignores what isn't a report", () => {
    expect(parseCspReports("not json")).toEqual([]);
    expect(parseCspReports("{}")).toEqual([]);
    expect(parseCspReports("[1, null]")).toEqual([]);
    expect(parseCspReports(JSON.stringify(Array.from({ length: 50 }, () => ({ type: "csp-violation", body: {} }))))).toHaveLength(20);
  });

  it("counts per rule for a week, then starts again", () => {
    const db = openDb(":memory:");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const v = (directive: string) => ({ directive, blocked: "inline", page: "/today", disposition: "report" as const });
    recordCspReports(db, [v("script-src-elem"), v("script-src-elem"), v("style-src-attr")], 1_000);
    expect(cspReportCounts(db, 2_000)).toEqual([
      { directive: "script-src-elem", count: 2, since: 1_000 },
      { directive: "style-src-attr", count: 1, since: 1_000 },
    ]);
    expect(warn).toHaveBeenCalledWith("csp report: script-src-elem blocked inline on /today");
    expect(cspReportCounts(db, 1_000 + CSP_WINDOW_MS)).toEqual([]);
    recordCspReports(db, [v("script-src-elem")], 1_000 + CSP_WINDOW_MS);
    expect(cspReportCounts(db, 2_000 + CSP_WINDOW_MS)).toEqual([{ directive: "script-src-elem", count: 1, since: 1_000 + CSP_WINDOW_MS }]);
    warn.mockRestore();
  });
});
