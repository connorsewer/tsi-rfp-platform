import { describe, expect, it } from "vitest";
import type { Act } from "@/lib/today/acts";
import { rfpLanding } from "./landing";
import type { StageFacts } from "./stages";

const F: StageFacts = { state: "drafting", attested: true, extracted: true, hasDecision: true, hasTier: true, questions: 10, drafted: 2, approved: 0, submitted: false, hasOutcome: false };

const act = (href: string): Act =>
  ({ id: "a-1", kind: "draft_answer", title: "Draft", objectLabel: "", rfpId: "r-1", rfpName: "R", dueAt: null, dueLabel: null, group: "now", evidenceSummary: "", href, formKind: "link", stage: "Draft", priority: "normal", dueText: "No deadline", dueNow: false }) as unknown as Act;

describe("rfpLanding's query", () => {
  it("keeps what the link carried beside the act's own query, the act's keys winning", async () => {
    const lands = (href: string, qs: string) => rfpLanding("r-1", F, "super_admin", () => [act(href)], qs);
    expect(await lands("/rfps/r-1/drafting?filter=mine#q-1", "?ask=c-1")).toBe("/rfps/r-1/drafting?filter=mine&ask=c-1#q-1");
    expect(await lands("/rfps/r-1/drafting?filter=mine", "?filter=all&ask=c-1")).toBe("/rfps/r-1/drafting?filter=mine&ask=c-1");
    expect(await lands("/rfps/r-1/drafting", "?ask=c-1")).toBe("/rfps/r-1/drafting?ask=c-1");
    expect(await lands("/rfps/r-1/drafting?filter=mine", "")).toBe("/rfps/r-1/drafting?filter=mine");
  });
});
