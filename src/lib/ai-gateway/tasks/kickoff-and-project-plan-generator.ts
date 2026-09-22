import type { z } from "zod";
import { ProjectPlanOutput } from "../task-schemas";
import type { AiTask } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-008 kickoff_and_project_plan_generator. Vault: 05_AI/prompts/P008_Kickoff_and_Project_Plan.md.
 * Purpose: prepare kickoff questions and a backward-planned milestone/task schedule
 * after a pursue decision.
 */
export interface KickoffAndProjectPlanInput {
  submission_deadline: string;
  /** Where the deadline came from (extracted field's citations, or a person's confirmation). */
  deadline_source: string | null;
  tier: string;
  requirements_summary: string;
  owner_input: string | null;
  domain_owner_roles: string[];
  working_calendar_notes: string | null;
}

export type ProjectPlanOutputT = z.infer<typeof ProjectPlanOutput>;

export const kickoffAndProjectPlanGeneratorTask: AiTask<KickoffAndProjectPlanInput, ProjectPlanOutputT> = {
  id: "AI-TASK-008",
  version: "1.0.0",
  tier: "reasoning",
  temperature: 0.1,
  outputSchema: ProjectPlanOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Prepare kickoff questions and a backward-planned milestone/task schedule from the submission deadline.",
        required: [
          "Plan backward from the submission deadline.",
          "Include portal-entry and finalization time as explicit tasks.",
          "Assign a backup role or flag a missing backup for every owner role.",
          "Never schedule required work after the submission deadline.",
          "The deadline, tier, counts and roles are application records; plan from them as given and put any assumption in `assumptions`.",
        ],
        prohibited: ["Send notifications", "Assign an unvalidated SME as a final owner", "Waive a required review gate"],
      }),
      user: userPrompt({
        submission_deadline: input.submission_deadline,
        deadline_source: input.deadline_source,
        tier: input.tier,
        requirements_summary: input.requirements_summary,
        owner_input: input.owner_input,
        domain_owner_roles: input.domain_owner_roles,
        working_calendar_notes: input.working_calendar_notes,
      }),
    };
  },
};
