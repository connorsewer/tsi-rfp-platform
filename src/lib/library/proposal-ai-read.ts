import { existsSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { defineJobKind, type JobContext } from "@/lib/chain/queue";
import { chargeOfPayload } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs } from "@/lib/domain/schema";
import { readProposalWithAi, type AiReadContext } from "@/lib/ingest/proposal-reader/read";
import { proposalFormatOf } from "@/lib/retrieve/import/proposal-formats";
import { applyReadAgain } from "./proposal-read-again";
import { addedBefore, addedFile, importRead, PROPOSAL_AI_READ, proposalFacts, rulesRead, withoutPricing, type ProposalRead, type ReaderNote } from "./proposal-upload";

/**
 * D-552. The background read of a PDF or Excel proposal TSI sent, by the AI reader. On a workbook,
 * the sheets the rules reader can read (a header row with a question and an answer column) stay with
 * it, and the AI reads the rest. Any failure of the AI read falls back to the rules reader, so a
 * proposal is always added (D-545). The steps after the read are the upload's own (`importRead`).
 * A run cut short by a restart runs again with the rules reader only: the model is never paid twice.
 */

export interface ProposalAiReadPayload {
  file_name: string;
  /** The kept file, relative to the app's folder. */
  file_path: string;
  checksum: string;
  buyer: string;
  sent_on: string;
  /** Zoom-out step 5: the RFP the final was added from. */
  rfp_id?: string;
  actor_id: string;
  approved_before_sent?: true;
  proposal_via?: "ask";
  /** Set when the run starts again after a restart: no model call. */
  rules_only?: true;
  /** D-626: a file added before, read again; its batch is the one the press named. */
  read_again?: { batch_id: string };
}

export async function runProposalAiRead(db: Db, payload: ProposalAiReadPayload, ai: Pick<AiReadContext, "gateway" | "correlation_id">): Promise<string> {
  const format = proposalFormatOf(payload.file_name);
  const file = path.resolve(process.cwd(), payload.file_path);
  if (!format || format.kind === "word" || !existsSync(file)) throw new Error("The kept file is missing, so the proposal could not be read. Add it again.");
  const rules = await rulesRead(file, format);
  let reader: ReaderNote;
  let read: ProposalRead;
  const ruled = (fallback?: string): ProposalRead | string => {
    reader = { reader: "rules", ...(fallback ? { fallback } : {}) };
    if ("error" in rules) return rules.error;
    return rules.pieces.length ? rules : format.none;
  };
  if (payload.rules_only) {
    const r = ruled("the site restarted while the AI read it");
    if (typeof r === "string") return r;
    read = r;
  } else {
    const spend_owner = chargeOfPayload(payload as unknown as Record<string, unknown>).owner;
    const skip_sheets = "error" in rules ? undefined : new Set(rules.sheets_read);
    const got = await readProposalWithAi(file, { name: payload.file_name, type: format.kind }, { ...ai, spend_owner, skip_sheets });
    if ("fallback" in got) {
      const r = ruled(got.fallback);
      if (typeof r === "string") return `The AI read did not finish (${got.fallback}), and the rules reader found nothing: ${r}`;
      read = r;
    } else {
      // A workbook's sheets the rules reader read keep its pieces; the AI's pieces follow. A PDF is the AI's alone.
      const kept = format.kind === "workbook" && !("error" in rules) ? rules.pieces : [];
      const fromAi = withoutPricing(got.pieces);
      const pieces = [...kept, ...fromAi].map((p, i) => ({ ...p, ordinal: i + 1 }));
      if (!pieces.length) {
        // The AI found nothing: what the rules reader found is still added (D-545).
        const r = ruled("the AI found no answers");
        if (typeof r === "string") return "No answers were found in that file. Nothing was added.";
        read = r;
      } else {
        reader = { reader: "ai", ai_run_ids: got.ai_run_ids };
        const workbook = format.kind === "workbook" && !("error" in rules);
        read = {
          format: format.kind,
          pieces,
          // The AI read the sheets the rules reader could not; only what Excel hides stays left out.
          left_out: [workbook ? rules.left_out.filter((l) => /hidden/.test(l)) : [], got.left_out].flat(),
          pricing: (workbook ? rules.pricing : 0) + (got.pieces.length - fromAi.length),
          saved_on: null,
          sheets_read: [],
        };
      }
    }
  }
  if (payload.read_again) {
    const added = addedFile(db, payload.checksum);
    if (!added) return "The proposal this file was added as is no longer recorded. Add it again.";
    return (await applyReadAgain(db, { added, read, checksum: payload.checksum, actor_id: payload.actor_id, via: payload.proposal_via ?? null, reader: reader!, batch_id: payload.read_again.batch_id })).message;
  }
  // Added meanwhile by another path (the same bytes, read by the rules reader): nothing is added twice.
  const before = addedBefore(db, payload.checksum, { imports_only: true });
  if (before) return `This file was already added as the proposal to ${before.buyer}, sent ${before.sent_on}. Nothing was added again.`;
  const facts = proposalFacts(db, { buyer: payload.buyer, sent_on: payload.sent_on, rfp_id: payload.rfp_id ?? null }, read);
  if ("error" in facts) return facts.error;
  const r = importRead(db, {
    read,
    facts,
    kept: file,
    checksum: payload.checksum,
    file_name: payload.file_name,
    actor_id: payload.actor_id,
    via: payload.proposal_via ?? null,
    approved_before_sent: !!payload.approved_before_sent,
    reader: reader!,
  });
  return [r.message, ...(r.lines ?? []).map((l) => `${l}.`)].join(" ");
}

defineJobKind(PROPOSAL_AI_READ, {
  run: async ({ db, gateway, job }: JobContext) => {
    const message = await runProposalAiRead(db, job.payload as unknown as ProposalAiReadPayload, { gateway, correlation_id: job.correlation_id });
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
  // A restart mid-read: the rules reader finishes it, so the file is added and the model is not paid twice.
  again: (_db, job) => ({ ...(job.payload as Record<string, unknown>), rules_only: true }),
  limit: 2,
});
