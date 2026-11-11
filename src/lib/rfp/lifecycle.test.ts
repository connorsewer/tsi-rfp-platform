import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { AWAITING_STATES, BEFORE_DECISION, CLOSED_STATES, DONE_STATES, isClosed, isDone, isLive, span, WENT_OUT_STATES, wentOut } from "./lifecycle";

const SRC = join(__dirname, "../..");
/** The rule's home and the enum itself. */
const ALLOWED = new Set(["lib/rfp/lifecycle.ts", "lib/domain/enums.ts"]);
const STATE = new Set<string>(RFP_LIFECYCLE_STATE);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("lifecycle states", () => {
  it("groups every state once", () => {
    expect([...DONE_STATES].sort()).toEqual([...AWAITING_STATES, ...CLOSED_STATES].sort());
    expect([...WENT_OUT_STATES].every((s) => DONE_STATES.has(s))).toBe(true);
    expect(isLive("drafting")).toBe(true);
    expect(isDone("awaiting_outcome") && isDone("lost_closed")).toBe(true);
  });

  it("counts a bid live until it is sent or closed", () => {
    const notLive = RFP_LIFECYCLE_STATE.filter((s) => !isLive(s));
    expect(notLive).toEqual(["no_pursue_closed", "submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"]);
    // Library gaps skip only a bid that closed without going out, a narrower set than not live.
    expect(RFP_LIFECYCLE_STATE.filter((s) => isClosed(s) && !wentOut(s))).toEqual(["no_pursue_closed", "cancelled_closed", "withdrawn_closed"]);
  });

  // A second copy is how a finished RFP lingered on Today and in the rail (D-087): they drift. D-482: so does a
  // list of the working states. Leadership's stages and the stage bar disagreed about two of them.
  it("is spelled out nowhere else: import it from lib/rfp/lifecycle", () => {
    const copies: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path).replaceAll("\\", "/");
      if (ALLOWED.has(rel)) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          // A list of two or more states is a copy of a group or of a part of the work: use the
          // groups above or `span`. One state beside a span ("no_pursue_closed") is not a list.
          for (const list of line.replace(/\bspan\([^)]*\)/g, "span()").matchAll(/\[([^[\]]*)\]/g)) {
            const named = [...list[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).filter((s) => STATE.has(s));
            if (named.length >= 2) copies.push(`${rel}:${i + 1}`);
          }
        });
    }
    expect(copies).toEqual([]);
  });
});

describe("span (D-482)", () => {
  it("runs in the order an RFP moves through, with closed states outside it", () => {
    expect(span("drafting", "submission_ready")).toEqual(["drafting", "owner_review", "domain_review", "final_qa", "submission_ready"]);
    expect(span("work_started_decision_pending", "pursue_approved")).toEqual(["work_started_decision_pending", "pursue_approved"]);
    expect(span("final_qa", "final_qa")).toEqual(["final_qa"]);
    expect(span("package_acquisition", "awaiting_outcome").some((s) => CLOSED_STATES.has(s))).toBe(false);
  });

  it("refuses a span that runs backwards or through a closed state", () => {
    expect(() => span("submission_ready", "drafting")).toThrow();
    expect(() => span("no_pursue_closed", "pursue_approved")).toThrow();
  });

  // Each rule that used to list its states, as it listed them on main 5c8e8437: the spans read the same.
  it("keeps every rule it replaced as it was", () => {
    const rules: Array<[readonly string[], string[]]> = [
      [span("package_ready", "analysis_in_progress"), ["package_ready", "analysis_in_progress"]],
      [span("owner_review", "submission_ready"), ["owner_review", "domain_review", "final_qa", "submission_ready"]],
      [span("planning", "awaiting_outcome"), ["planning", "drafting", "owner_review", "domain_review", "final_qa", "submission_ready", "submitted", "awaiting_outcome"]],
      [span("planning", "submission_ready"), ["planning", "drafting", "owner_review", "domain_review", "final_qa", "submission_ready"]],
      [span("pursue_approved", "drafting"), ["pursue_approved", "tier_assigned", "kickoff_pending", "planning", "drafting"]],
      [span("kickoff_pending", "drafting"), ["kickoff_pending", "planning", "drafting"]],
      [span("pursue_approved", "tier_assigned"), ["pursue_approved", "tier_assigned"]],
      [[...span("pursue_approved", "tier_assigned"), ...span("planning", "submission_ready")], ["pursue_approved", "tier_assigned", "planning", "drafting", "owner_review", "domain_review", "final_qa", "submission_ready"]],
      [span("decision_pending", "work_started_decision_pending"), ["decision_pending", "work_started_decision_pending"]],
      [BEFORE_DECISION, ["package_acquisition", "package_ready", "analysis_in_progress", "decision_package_ready", "decision_pending", "work_started_decision_pending"]],
      [[...span("pursue_approved", "kickoff_pending"), "no_pursue_closed"], ["pursue_approved", "tier_assigned", "kickoff_pending", "no_pursue_closed"]],
      [span("analysis_in_progress", "work_started_decision_pending"), ["analysis_in_progress", "decision_package_ready", "decision_pending", "work_started_decision_pending"]],
      [span("analysis_in_progress", "decision_pending"), ["analysis_in_progress", "decision_package_ready", "decision_pending"]],
      [span("decision_package_ready", "work_started_decision_pending"), ["decision_package_ready", "decision_pending", "work_started_decision_pending"]],
      [span("drafting", "submission_ready"), ["drafting", "owner_review", "domain_review", "final_qa", "submission_ready"]],
      [span("drafting", "domain_review"), ["drafting", "owner_review", "domain_review"]],
      [[...span("final_qa", "awaiting_outcome"), ...[...CLOSED_STATES].filter((s) => s !== "no_pursue_closed")], ["final_qa", "submission_ready", "submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"]],
      [span("final_qa", "awaiting_outcome"), ["final_qa", "submission_ready", "submitted", "awaiting_outcome"]],
      [span("drafting", "final_qa"), ["drafting", "owner_review", "domain_review", "final_qa"]],
    ];
    for (const [now, was] of rules) expect(now).toEqual(was);
  });
});
