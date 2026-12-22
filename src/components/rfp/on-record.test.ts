import { describe, expect, it } from "vitest";
import type { RfpFrame } from "@/lib/rfp/frame";
import { onRecord } from "./on-record";

const frame = (owner: string | null) =>
  ({ rfp: { submission_deadline: null, submission_timezone: null, opportunity_owner_id: owner }, decision: null, roster: [{ person_id: "p1", name: "Pat Lee" }], deadlineSource: null, deadlineConfirmed: true }) as unknown as RfpFrame;

describe("onRecord", () => {
  it("D-650: with the team features off, no row says a deal owner or decision is missing", () => {
    expect(onRecord(frame(null), null, true).map((r) => r.key)).toEqual(["due", "owner", "decision"]);
    expect(onRecord(frame(null), null, false).map((r) => r.key)).toEqual(["due"]);
    expect(onRecord(frame("p1"), null, false).map((r) => [r.key, r.value])).toEqual([["due", "No deadline yet"], ["owner", "Pat Lee"]]);
  });
});
