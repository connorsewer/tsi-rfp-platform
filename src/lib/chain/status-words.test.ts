import { describe, expect, it } from "vitest";
import type { ChainJob, ChainProgress } from "./status";
import { chainPageKey } from "./status-words";

const job = (status: ChainJob["status"], message = "Reading page 3 of 40"): ChainJob => ({ job_id: "j1", kind: "extraction", name: "Extraction", status, message, href: "/rfps/r/requirements", finishedAt: status === "running" ? null : "2026-11-19T07:00:00.000Z" });
const progress = (over: Partial<ChainProgress> = {}): ChainProgress => ({ running: job("running"), drafting: null, checking: 0, runs: [], failed: null, jobs: [job("running")], ...over });

describe("chainPageKey (D-557)", () => {
  it("stays put while only a step's progress words move, so the page is not read again", () => {
    expect(chainPageKey(progress({ jobs: [job("running", "Reading page 9 of 40")] }))).toBe(chainPageKey(progress()));
  });

  it("moves when a step lands or stops, so the page is read again", () => {
    expect(chainPageKey(progress({ running: null, jobs: [job("succeeded")] }))).not.toBe(chainPageKey(progress()));
    const stopped = job("failed");
    expect(chainPageKey(progress({ running: null, failed: stopped, jobs: [stopped] }))).not.toBe(chainPageKey(progress()));
  });

  it("moves when an answer is drafted or checked", () => {
    expect(chainPageKey(progress({ drafting: "Drafting 12 answers, 4 done" }))).not.toBe(chainPageKey(progress({ drafting: "Drafting 12 answers, 3 done" })));
    expect(chainPageKey(progress({ checking: 1, runs: ["a"] }))).not.toBe(chainPageKey(progress({ checking: 2, runs: ["a", "b"] })));
  });

  it("moves when one answer's checks land as another's start", () => {
    expect(chainPageKey(progress({ checking: 1, runs: ["a"] }))).not.toBe(chainPageKey(progress({ checking: 1, runs: ["b"] })));
  });
});
