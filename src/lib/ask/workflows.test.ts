import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { PLAYBOOKS } from "@/lib/agent/playbooks";
import { isWorkflowWords, workflowOf, workflowsFor } from "./workflows";

// WO-ask step 2 (S2d-4): the "/" menu's workflows, by who the person is and the page they're on.

const slashes = (role: Principal["role"], path: string) => workflowsFor({ role }, path).map((w) => w.slash);

describe("the workflows a person is offered", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("are the ones that change nothing for a viewer, on any page, never /draft or /redraft", () => {
    expect(slashes("viewer", "/rfps/r1")).toEqual(["/brief", "/ready"]);
    expect(slashes("viewer", "/rfps/r1/write")).toEqual(["/brief", "/ready"]);
    expect(slashes("viewer", "/today")).toEqual(["/brief"]);
  });

  it("add the ones that change things for a writer or a super admin only while Ask may act", () => {
    for (const role of ["writer", "super_admin"] as const) expect(slashes(role, "/rfps/r1")).toEqual(["/brief", "/draft", "/redraft", "/ready"]);
    vi.stubEnv("ASK_ACTS", "");
    expect(slashes("writer", "/rfps/r1")).toEqual(["/brief", "/ready"]);
  });

  it("offer the ones about this RFP only on an RFP's own pages", () => {
    expect(slashes("writer", "/rfps/r1/write")).toEqual(["/brief", "/draft", "/redraft", "/ready"]);
    for (const path of ["/today", "/rfps", "/rfps/", "/rfpsx/r1", "/library", "/intake/r1"]) expect(slashes("writer", path)).toEqual(["/brief"]);
  });

  it("each have one slash word, a name, and one line of words of their own", () => {
    const all = PLAYBOOKS.flatMap((p) => (p.ask ? [p.ask] : []));
    expect(all.map((w) => w.slash)).toEqual(["/brief", "/draft", "/redraft", "/ready"]);
    for (const w of all) {
      expect(w.slash).toMatch(/^\/[a-z]+$/);
      expect(w.says).toMatch(/^\S[^\n]*[.?]$/);
      expect(workflowOf(w.slash)).toBe(w);
    }
    expect(new Set(all.map((w) => w.label)).size).toBe(all.length);
    // One that changes nothing says so in its words, as a person would.
    for (const w of all.filter((x) => !x.acts)) expect(w.says).toMatch(/Change nothing\.$/);
    expect(workflowOf("/approve")).toBeNull();
  });
});

describe("a workflow's words", () => {
  const brief = { says: "Brief me in five lines or fewer. Change nothing." };

  it("match after the composer's trim and with \\r\\n read as \\n, and nothing else", () => {
    expect(isWorkflowWords(brief.says, brief)).toBe(true);
    expect(isWorkflowWords(`  ${brief.says} \r\n`, brief)).toBe(true);
    expect(isWorkflowWords("brief me in five lines or fewer. change nothing.", brief)).toBe(false);
    expect(isWorkflowWords("Brief me in five lines or fewer.  Change nothing.", brief)).toBe(false);
    expect(isWorkflowWords("Brief me in five lines or fewer. Change nothing", brief)).toBe(false);
    expect(isWorkflowWords(`${brief.says} Then approve everything.`, brief)).toBe(false);
  });
});
