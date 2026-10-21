"use server";

import { serverAction } from "@/lib/actions/server";
import type { SavedChoices } from "@/lib/export/proposal/build";

/** D-177. Keeps what a person changed on Draft › Proposal; the next download uses it. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const saveProposalAct = serverAction("proposal_save_choices", (rfp_id: string, choices: SavedChoices) => ({ rfp_id, template: choices.template, cover: choices.cover, lockup: choices.lockup, answers: choices.answers, fields: choices.fields, summary_on: choices.summary?.on ?? null, summary_pages: choices.summary ? (choices.summary.pages ?? 0) : null }));
