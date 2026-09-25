import { z } from "zod";
import { ProjectPlanSchema, taskOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-008 kickoff_and_project_plan_generator. Vault: 05_AI/prompts/P008_Kickoff_and_Project_Plan.md.
 * Purpose: prepare kickoff questions and a backward-planned milestone/task schedule
 * after a pursue decision.
 *
 * AI plan 6.2 (version 1.1.0): the same call drafts two to four win themes from TSI's notes on
 * similar past bids and this RFP's scoring weights, so the themes cost no call of their own.
 * The plan schema in task-schemas.ts is unchanged; this task extends it.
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
  /** AI plan 6.2: TSI's own notes on similar past bids, closest first. Trusted. Empty: draft no themes from them. */
  past_bids?: string[];
  /** AI plan 6.2: the RFP's scoring weights or criteria, as the buyer wrote them. Fenced. */
  scoring?: UntrustedText[];
}

export const WinThemeSchema = z.object({
  /** One line the response should keep coming back to. */
  theme: z.string(),
  /** The input it rests on, in a few words. */
  drawn_from: z.string(),
});

export const ProjectPlanWithThemesOutput = taskOutput(ProjectPlanSchema.extend({ win_themes: z.array(WinThemeSchema) }));
export type ProjectPlanOutputT = z.infer<typeof ProjectPlanWithThemesOutput>;

export const kickoffAndProjectPlanGeneratorTask: AiTask<KickoffAndProjectPlanInput, ProjectPlanOutputT> = {
  id: "AI-TASK-008",
  version: "1.1.0",
  tier: "reasoning",
  temperature: 0.1,
  outputSchema: ProjectPlanWithThemesOutput,
  tools: [],
  buildPrompt(input) {
    const scoring = input.scoring ?? [];
    const pastBids = input.past_bids ?? [];
    return {
      system: systemPrompt({
        purpose: "Prepare kickoff questions and a backward-planned milestone/task schedule from the submission deadline, and draft win themes for this buyer.",
        required: [
          "Plan backward from the submission deadline.",
          "Include portal-entry and finalization time as explicit tasks.",
          "Assign a backup role or flag a missing backup for every owner role.",
          "Never schedule required work after the submission deadline.",
          "The deadline, tier, counts and roles are application records; plan from them as given and put any assumption in `assumptions`.",
          "Win themes: give 2 to 4, each one plain sentence of at most 20 words, drawn only from `past_bids` and the scoring text. Say in `drawn_from` which bid or scoring line each rests on. When both are empty, return an empty `win_themes` list.",
        ],
        prohibited: ["Send notifications", "Assign an unvalidated SME as a final owner", "Waive a required review gate", "Invent a TSI fact, client, number or certification in a win theme"],
      }),
      user: userPrompt(
        {
          submission_deadline: input.submission_deadline,
          deadline_source: input.deadline_source,
          tier: input.tier,
          requirements_summary: input.requirements_summary,
          owner_input: input.owner_input,
          domain_owner_roles: input.domain_owner_roles,
          working_calendar_notes: input.working_calendar_notes,
          past_bids: pastBids,
          scoring: scoring.length ? "The RFP's scoring weights or criteria follow, fenced as the buyer's text." : "None extracted.",
        },
        scoring,
      ),
    };
  },
};
