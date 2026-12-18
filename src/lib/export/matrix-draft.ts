import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { defineJobKind, enqueue, RESTARTED } from "@/lib/chain/queue";
import type { ChargeFields } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs } from "@/lib/domain/schema";
import { draftingRefusal, draftResponse } from "@/lib/draft/draft";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { buyerMatrix } from "./matrix";

/**
 * D-298. Draft notes for N rows: one background run, charged to the person who pressed it, that drafts
 * notes from the library for each printing instruction nothing answers yet (no link, no notes). Each
 * lands as a drafted version a person reads, edits and approves on the matrix. It prints as it stands (D-565).
 */

export const NOTES_KIND = "matrix_notes";

/** The rows the run drafts: printing instructions with no link and no notes of any version. */
export function notesToDraft(db: Db, rfp_id: string): string[] {
  return buyerMatrix(db, rfp_id)
    .rows.filter((r) => r.print && r.kind === "instruction" && !r.links.length && !r.note)
    .map((r) => r.id);
}

export function latestNotesJob(db: Db, rfp_id: string) {
  return withExpiry(
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, NOTES_KIND)))
      .orderBy(desc(jobs.created_at))
      .get(),
  );
}

/** Why the run can't start, in the page's words, or null. */
export function notesDraftRefusal(db: Db, rfp_id: string): string | null {
  const held = draftingRefusal(db, rfp_id);
  if (held) return held;
  if (isJobLive(latestNotesJob(db, rfp_id))) return "Notes are already being drafted. Their progress is on the matrix.";
  if (!notesToDraft(db, rfp_id).length) return "Every included row is linked to an answer or has notes.";
  return null;
}

export function startNotesDraft(db: Db, gateway: AiGateway, rfp_id: string, charge: ChargeFields): { ok: boolean; message: string; job_id?: string } {
  const held = notesDraftRefusal(db, rfp_id);
  if (held) return { ok: false, message: held };
  const ids = notesToDraft(db, rfp_id);
  const job = enqueue(db, { kind: NOTES_KIND, rfp_id, correlation_id: `matrix-notes-${rfp_id}-${Date.now()}`, progress_message: `${count(ids.length, "row")} to draft`, payload: { only: ids, ...charge } }, { gateway });
  return { ok: true, message: `Drafting notes for ${count(ids.length, "row")} in the background. Each waits for a person to approve it.`, job_id: job.job_id };
}

defineJobKind(NOTES_KIND, {
  run: async ({ db, gateway, job }) => {
    if (!job.rfp_id) throw new Error("No RFP.");
    const close = (status: "failed" | "cancelled", message: string) =>
      db.update(jobs).set({ status, progress_message: message, error: status === "failed" ? message : null, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
    // A run made before this process started was waiting when the site restarted, and the page has
    // shown it as stopped since: it never starts on its own, unseen and paid for (see the end of this definition).
    if (job.attempts <= 1 && Date.parse(job.created_at) < Date.now() - process.uptime() * 1000) return void close("failed", `${RESTARTED} Run it again.`);
    // A run a newer press replaced drafts nothing: the newer run covers every row still without notes, and both would pay for them.
    const newer = db
      .select({ id: jobs.job_id })
      .from(jobs)
      .where(and(eq(jobs.rfp_id, job.rfp_id), eq(jobs.kind, NOTES_KIND), gt(jobs.created_at, job.created_at), inArray(jobs.status, ["queued", "running", "succeeded"])))
      .get();
    if (newer) return void close("cancelled", "A newer run took its place.");
    const planned = Array.isArray((job.payload as { only?: unknown }).only) ? ((job.payload as { only: string[] }).only) : [];
    // Rows that gained a link or notes since the press are left alone.
    const still = new Set(notesToDraft(db, job.rfp_id));
    const ids = planned.filter((id) => still.has(id));
    let drafted = 0;
    for (const [i, requirement_id] of ids.entries()) {
      if (db.select({ status: jobs.status }).from(jobs).where(eq(jobs.job_id, job.job_id)).get()?.status === "cancelled") return;
      const r = await draftResponse(db, gateway, { rfp_id: job.rfp_id, requirement_id, correlation_id: job.correlation_id, note: true });
      if (r.status === "ok") drafted++;
      db.update(jobs)
        .set({ progress: (i + 1) / ids.length, progress_message: `${drafted} of ${ids.length} drafted`, heartbeat_at: new Date().toISOString() })
        .where(eq(jobs.job_id, job.job_id))
        .run();
    }
    const left = ids.length - drafted;
    db.update(jobs)
      .set({
        status: "succeeded",
        progress: 1,
        progress_message: `${count(drafted, "row")} drafted${left ? `; ${left} had nothing in the library to draft from` : ""}`,
        finished_at: new Date().toISOString(),
      })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // Paid work a person started: never repeated after an interruption.
});
