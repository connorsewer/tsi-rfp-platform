import { describe, expect, it } from "vitest";
import { didNotRun, flowsOf, walkReport } from "./report";

// D-428: the weekly walk's report.

const spec = (title: string, statuses: string[], sees = `${title} is broken on the page.`) => ({
  title,
  tests: [{ projectName: "walk", annotations: [{ type: "sees", description: sees }], results: statuses.map((status) => ({ status, attachments: status === "failed" ? [{ name: "screenshot", path: `/shots/${title}.png` }] : [] })) }],
});
const at = new Date("2026-11-09T12:00:00Z");

describe("weekly walk report (D-428)", () => {
  it("is sent when every flow passes", () => {
    const flows = flowsOf({ suites: [{ specs: [spec("Intake", ["passed"]), spec("Export", ["passed"])] }] });
    expect(walkReport(flows, { at, bugList: "L", notWalked: [] })).toBe("Weekly walk, Monday, Nov 9: 2 of 2 flows passed.");
  });

  it("counts a flow that failed once as passed, says so in line 1, and fails only a flow that failed twice", () => {
    const flows = flowsOf({ suites: [{ suites: [{ specs: [spec("Intake", ["failed", "passed"]), spec("Export", ["failed", "failed"], "Excel with 4,100 rows does not download from Export.")] }] }] });
    expect(flows.map((f) => f.status)).toEqual(["Look at this", "Failed"]);
    expect(walkReport(flows, { at, bugList: "L", notWalked: ["Draft all"] }).split("\n")).toEqual([
      "Weekly walk, Monday, Nov 9: 1 of 2 flows passed, 1 of them on a second try.",
      "Failed: Excel with 4,100 rows does not download from Export. Flow: Export. Screenshot: /shots/Export.png",
      "Look at this: Intake failed once, then passed on a second try. Run it again to see if it repeats.",
      "Not walked, because they use AI and the walk spends nothing: Draft all. Ask has its own replays on every PR.",
    ]);
  });

  it("stops at 10 failure lines and points to the bug list", () => {
    const flows = flowsOf({ suites: [{ specs: Array.from({ length: 13 }, (_, i) => spec(`Flow ${i}`, ["failed", "failed"])) }] });
    const lines = walkReport(flows, { at, bugList: "https://example.test/bugs", notWalked: [] }).split("\n");
    expect(lines).toHaveLength(12);
    expect(lines[11]).toBe("And 3 more. The bug list: https://example.test/bugs");
  });

  it("leaves out the sign-in step and says when the walk could not run", () => {
    expect(flowsOf({ suites: [{ specs: [{ title: "sign in", tests: [{ projectName: "sign-in", results: [{ status: "passed" }] }] }] }] })).toEqual([]);
    expect(didNotRun("main did not build")).toBe("The walk did not run: main did not build.");
  });
});
