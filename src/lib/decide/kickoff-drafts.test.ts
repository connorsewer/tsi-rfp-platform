import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { extracted_fields, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { kickoffAndProjectPlanGeneratorTask } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import { kickoffPrefill } from "./kickoff";
import { buyerContext, keepKickoffDrafts, latestKickoffDrafts } from "./kickoff-drafts";
import { generatePlan } from "./plan";
import { createDecideStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Transit 2026", issuer_name: "City of Springfield", lifecycle_state: "tier_assigned", support_tier: "standard", submission_deadline: "2026-11-20T17:00:00.000Z" })
    .returning()
    .get();
  const field = (field_name: string, extracted_value: string, status: "found" | "missing" = "found") =>
    db.insert(extracted_fields).values({ rfp_id: rfp.rfp_id, field_name, extracted_value, normalized_value: extracted_value, confidence: 0.9, status }).run();
  return { db, rfp_id: rfp.rfp_id, field };
}

const BACKGROUND = "Riders wait over 20 minutes at peak and the current after-hours line is not staffed.";

describe("kick-off answers from the RFP (D-117)", () => {
  it("fences what the buyer wrote for the plan call, and nothing when extraction found none of it", () => {
    const { db, rfp_id, field } = setup();
    expect(buyerContext(db, rfp_id)).toEqual([]);
    field("background", BACKGROUND);
    field("objectives", "missing one", "missing");
    field("service_volumes", "120,000 calls a year");
    const context = buyerContext(db, rfp_id);
    expect(context.map((c) => c.source_object_id)).toEqual(["background", "service_volumes"]);
    const prompt = kickoffAndProjectPlanGeneratorTask.buildPrompt({ submission_deadline: "x", deadline_source: null, tier: "standard", requirements_summary: "", owner_input: null, domain_owner_roles: [], working_calendar_notes: null, buyer_context: context });
    expect(prompt.user).toContain("120,000 calls a year");
    expect(prompt.user.split("Task input (JSON):")[1].split("\n\n")[0]).not.toContain("Riders wait");
  });

  it("keeps only the phrases the buyer actually wrote, and nothing without the buyer's text", () => {
    const context = [{ source_object_type: "extracted_field", source_object_id: "background", text: `Why they're buying: ${BACKGROUND}` }];
    const kept = keepKickoffDrafts({ problem: "Long peak waits.", pain_points: "- No after-hours staff", solution: "", verbiage: ["after-hours line", "“at peak”", "world-class service", "after-hours line"] }, context)!;
    expect(kept.verbiage).toEqual(["after-hours line", "at peak"]);
    expect(kept.problem).toBe("Long peak waits.");
    expect(keepKickoffDrafts({ problem: "Made up", pain_points: "", solution: "", verbiage: [] }, [])).toBeNull();
    expect(keepKickoffDrafts({ problem: "", pain_points: "", solution: "", verbiage: ["invented"] }, context)).toBeNull();
  });

  it("the plan drafts them, and the kick-off form offers them with the RFP's current provider and criteria", async () => {
    const { db, rfp_id, field } = setup();
    field("background", BACKGROUND);
    field("incumbent", "Acme Contact Centres");
    field("evaluation_criteria", "Technical 60%, price 40%.");
    field("service_volumes", "120,000 calls a year");
    db.insert(extracted_fields).values({ rfp_id, field_name: "service_scope", extracted_value: "x", normalized_value: '["contact centre"]', confidence: 0.9, status: "found" }).run();
    db.insert(requirements).values({ rfp_id, requirement_text: "Describe your approach.", normalized_requirement: "x", category: "general" }).run();

    const plan = await generatePlan(db, createDecideStubGateway(), rfp_id, "c1");
    expect(plan.status).toBe("ok");
    const drafts = latestKickoffDrafts(db, rfp_id)!;
    // The stub quotes the buyer's first words and one phrase it made up; only the real one is kept.
    expect(drafts.verbiage).toEqual(["Riders wait over 20"]);

    const byId = (s: ReturnType<typeof kickoffPrefill>) => new Map(["services", "incumbent", "problem", "solution", "pain_points", "competitors", "positioning", "verbiage", "themes", "evaluation"].map((id, i) => [id, s[i]]));
    const s = byId(kickoffPrefill(db, rfp_id));
    expect(s.get("services")!.text).toBe("Contact centre. Volumes: 120,000 calls a year.");
    expect(s.get("incumbent")).toEqual({ text: "New business. The RFP names Acme Contact Centres as the current provider.", from: "From the RFP" });
    expect(s.get("competitors")!.text).toBe("Acme Contact Centres, the current provider.");
    expect(s.get("problem")!.from).toBe("Drafted with the plan from the RFP");
    expect(s.get("verbiage")!.text).toBe("- “Riders wait over 20”");
    expect(s.get("evaluation")).toEqual({ text: "Yes. Technical 60%, price 40%.", from: "From the RFP" });
    expect(s.get("positioning")).toBeNull();
  });
});
