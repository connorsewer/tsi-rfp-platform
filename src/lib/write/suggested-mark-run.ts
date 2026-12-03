import { and, desc, eq } from "drizzle-orm";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargedToStarter, chargeFields, chargeOfPayload, type ChargeFields } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { draftingRefusal } from "@/lib/draft/draft";
import { estimatedTaskCostUsd } from "@/lib/draft/batch";
import { rowsToSuggest, suggestMarks } from "./suggested-mark";

/**
 * D-593 PR C. "Suggest marks": one background run reads every row that wants a suggested mark (mark cells, no person's mark,
 * no suggestion for its words), one fast call each. Started when Draft all ends (charged to who started Draft all), or by a
 * person's press on Draft or Export (charged to them). Never on the draft path itself, so a draft's speed and replays stay.
 */
export const SUGGEST_MARKS_KIND = "sheet_mark_suggest";

const latestJob = (db: Db, rfp_id: string) => withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, SUGGEST_MARKS_KIND))).orderBy(desc(jobs.created_at)).get());

/** About what one row's suggestion costs: its observed average, or the price of a short read. Said beside every press that starts one. */
export function suggestCostUsd(db: Db, rfp_id?: string): Promise<number | null> {
  return estimatedTaskCostUsd(db, "AI-TASK-055", { input: 1_200, output: 150 }, rfp_id);
}

/** Whether a run is waiting or running for this RFP. */
export function suggestingMarks(db: Db, rfp_id: string): boolean {
  return isJobLive(latestJob(db, rfp_id));
}

function start(db: Db, gateway: AiGateway, rfp_id: string, charge: ChargeFields): { ok: boolean; message: string } {
  if (suggestingMarks(db, rfp_id)) return { ok: false, message: "Signet is already suggesting marks." };
  const refusal = draftingRefusal(db, rfp_id);
  if (refusal) return { ok: false, message: refusal };
  const n = rowsToSuggest(db, rfp_id).length;
  if (!n) return { ok: false, message: "Every row with mark cells is marked or has a suggestion." };
  enqueue(db, { kind: SUGGEST_MARKS_KIND, rfp_id, correlation_id: `sheet-mark-suggest-${rfp_id}-${Date.now()}`, progress_message: `Suggesting marks for ${count(n, "row")}`, payload: { ...charge } }, { gateway });
  return { ok: true, message: `Suggesting marks for ${count(n, "row")}. Each one shows under its mark when it is ready.` };
}

/** A person's press: "Suggest marks for N rows". */
export function startMarkSuggestions(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string }): { ok: boolean; message: string } {
  return start(db, gateway, input.rfp_id, chargedToStarter(input.actor_id));
}

/** The end of a Draft all run: one start, charged as the drafting run was. Quiet when nothing wants a suggestion. */
export function marksAfterDrafting(db: Db, gateway: AiGateway, input: { rfp_id: string; payload: Record<string, unknown> | null }): void {
  start(db, gateway, input.rfp_id, chargeFields(chargeOfPayload(input.payload)));
}

defineJobKind(SUGGEST_MARKS_KIND, {
  run: async ({ db, gateway, job }) => {
    if (!job.rfp_id) throw new Error("No RFP.");
    const r = await suggestMarks(db, gateway, { rfp_id: job.rfp_id, correlation_id: job.correlation_id });
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: `${count(r.suggested, "mark")} suggested`, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // Reads only rows that still want one, so a restart never asks twice for the same words.
  again: (_db, job) => job.payload,
});
