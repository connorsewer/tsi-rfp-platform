import { afterEach, describe, expect, it } from "vitest";
import { policy } from "@/config/policy";
import { openDb } from "@/lib/domain/db";
import { policy_values, workflow_events } from "@/lib/domain/schema";
import { applyPolicyValues, approvePolicy, changePolicy, editorFor, policyProblem, resetPolicy } from "./values";

const db = openDb(":memory:");
afterEach(() => {
  for (const path of ["sme.default_question_due_days", "spend.ceilings_usd", "governance.number_check_mode", "drafting.binding_accept", "export.ai_unedited_line"]) resetPolicy(db, { path, actor_id: "neil.brooks" });
});

describe("policy values (D-090)", () => {
  it("approves a value as it stands and lays it over the shared policy", () => {
    expect(policy.sme.default_question_due_days.status).toBe("pending_approval");
    expect(approvePolicy(db, { path: "sme.default_question_due_days", actor_id: "nikki.parker", note: "Agreed on the call." }).ok).toBe(true);
    expect(policy.sme.default_question_due_days).toMatchObject({ value: 3, status: "approved", approved_by: "nikki.parker", approved_note: "Agreed on the call." });
    const row = db.select().from(policy_values).get();
    expect(row?.value_json).toBeNull();
  });

  it("changes a value, approved by whoever changed it, and records both sides", () => {
    const r = changePolicy(db, { path: "sme.default_question_due_days", value: 5, actor_id: "connor.laughlin" });
    expect(r).toEqual({ ok: true, message: "Changed and approved." });
    expect(policy.sme.default_question_due_days.value).toBe(5);
    const ev = db.select().from(workflow_events).all().find((e) => e.event_type === "policy.changed");
    expect(ev).toMatchObject({ previous_state: "3", new_state: "5", related_object_id: "sme.default_question_due_days" });
  });

  it("puts the proposal back on reset, pending again", () => {
    changePolicy(db, { path: "drafting.binding_accept", value: 0.75, actor_id: "nikki.parker" });
    resetPolicy(db, { path: "drafting.binding_accept", actor_id: "nikki.parker" });
    expect(policy.drafting.binding_accept).toMatchObject({ value: 0.8, status: "pending_approval", approved_by: undefined });
  });

  it("refuses values out of range, wrong shapes and lists", () => {
    expect(policyProblem("drafting.binding_accept", 1.4)).toMatch(/between 0 and 1/);
    expect(policyProblem("sme.default_question_due_days", 2.5)).toMatch(/whole number/);
    expect(policyProblem("governance.number_check_mode", "reject")).toMatch(/changes in code/);
    expect(editorFor("governance.number_check_mode")).toBeNull();
    expect(policyProblem("spend.ceilings_usd", { openai: 10 })).toMatch(/Anthropic has to be a number/);
    expect(editorFor("governance.blocked_certification_claims")).toBeNull();
    expect(changePolicy(db, { path: "governance.blocked_certification_claims", value: [], actor_id: "x" }).ok).toBe(false);
    expect(policy.governance.blocked_certification_claims.value.length).toBe(3);
  });

  it("changes the Word export's sentence, within its length", () => {
    expect(editorFor("export.ai_unedited_line")).toEqual({ kind: "text", max: 300 });
    expect(policyProblem("export.ai_unedited_line", "  ")).toMatch(/Write the sentence/);
    expect(policyProblem("export.ai_unedited_line", "x".repeat(301))).toMatch(/300 characters/);
    expect(changePolicy(db, { path: "export.ai_unedited_line", value: "Drafted by AI; approved as written.", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(policy.export.ai_unedited_line).toMatchObject({ value: "Drafted by AI; approved as written.", status: "approved" });
    // One line of plain text: breaks and runs of spaces become one space, control characters are refused.
    expect(policyProblem("export.ai_unedited_line", "Drafted\u0007 by AI.")).toMatch(/plain text/);
    expect(changePolicy(db, { path: "export.ai_unedited_line", value: "  Drafted by AI.\r\n\n  Approved   as written. ", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(policy.export.ai_unedited_line.value).toBe("Drafted by AI. Approved as written.");
  });

  it("edits a map of numbers and survives a reopen", () => {
    const value = { openai: 25, anthropic: 100, azure: 0, google: 0 };
    changePolicy(db, { path: "spend.ceilings_usd", value, actor_id: "connor.laughlin" });
    (policy.spend.ceilings_usd as { value: unknown }).value = { openai: 10, anthropic: 100, azure: 0, google: 0 };
    applyPolicyValues(db);
    expect(policy.spend.ceilings_usd.value).toEqual(value);
  });
});
