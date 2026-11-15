import { describe, expect, it } from "vitest";
import type { Act } from "@/lib/today/acts";
import { rfpLanding } from "./landing";
import type { StageFacts } from "./stages";

const F: StageFacts = { state: "drafting", triageWaits: false, extracted: true, hasDecision: true, hasTier: true, questions: 10, drafted: 2, done: 0, approved: 0, toApprove: 2, submitted: false, hasOutcome: false, hasOwner: true };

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

describe("rfpLanding's last clause (D-193)", () => {
  it("lands on the Overview when no act waits in the stage the RFP is in and no lens decides", async () => {
    expect(await rfpLanding("r-1", F, "super_admin", () => [])).toBe("/rfps/r-1/overview");
    expect(await rfpLanding("r-1", F, "viewer", () => [], "?ask=c-1")).toBe("/rfps/r-1/overview?ask=c-1");
    // An act left over from an earlier stage never takes the landing.
    expect(await rfpLanding("r-1", F, "super_admin", () => [act("/rfps/r-1/extraction")])).toBe("/rfps/r-1/overview");
  });

  it("keeps the writer's lens and an act in the stage first", async () => {
    expect(await rfpLanding("r-1", F, "writer", () => [])).toBe("/rfps/r-1/drafting/document#start");
    expect(await rfpLanding("r-1", F, "super_admin", () => [act("/rfps/r-1/drafting")])).toBe("/rfps/r-1/drafting");
  });

  it("lands everyone on the Overview once the RFP is closed", async () => {
    const closed = { ...F, state: "won_closed", hasOutcome: true, submitted: true };
    for (const role of ["super_admin", "writer", "viewer"]) expect(await rfpLanding("r-1", closed, role, () => [])).toBe("/rfps/r-1/overview");
  });

  it("lands Lite on Start, whatever the stage and the acts (D-516)", async () => {
    expect(await rfpLanding("r-1", F, "writer", () => [act("/rfps/r-1/drafting")], "?ask=c-1", "lite")).toBe("/rfps/r-1/overview?ask=c-1");
    expect(await rfpLanding("r-1", F, "writer", () => [], "", "full")).toBe("/rfps/r-1/drafting/document#start");
  });
});
