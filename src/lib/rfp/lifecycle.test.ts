import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { AWAITING_STATES, CLOSED_STATES, DONE_STATES, isClosed, isDone, isLive, WENT_OUT_STATES, wentOut } from "./lifecycle";

const SRC = join(__dirname, "../..");
/** The rule's home and the enum itself. */
// D-437: the list of moves names the stages each move lands in, which is not a copy of a group.
const ALLOWED = new Set(["lib/rfp/lifecycle.ts", "lib/domain/enums.ts", "lib/rfp/moves.ts"]);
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

  // A second copy is how a finished RFP lingered on Today and in the rail (D-087): they drift.
  it("is spelled out nowhere else: import it from lib/rfp/lifecycle", () => {
    const copies: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path).replaceAll("\\", "/");
      if (ALLOWED.has(rel)) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          // A list of two or more states, all sent or closed, is a copy of a group. A list that
          // runs through open states too ("final QA onward") is an order, and stays where it is.
          if (!line.includes("[")) return;
          const named = [...line.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).filter((s) => STATE.has(s));
          if (named.length >= 2 && named.every((s) => DONE_STATES.has(s))) copies.push(`${rel}:${i + 1}`);
        });
    }
    expect(copies).toEqual([]);
  });
});
