import { and, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { pendingTargets } from "@/lib/changes/proposed";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { jobs, rfp_opportunities } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { isClosed } from "@/lib/rfp/lifecycle";
import { count } from "@/lib/format/count";
import { draftResponse } from "./draft";
import { NOTE_CHARS, type RevisionNote } from "./revise";
import { SPEED_NOTE, SPEED_WORDS, speedFor, speedSetAt, type SpeedRead } from "./speed";
import type { DraftingSpeed } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { chargedToStarter } from "@/lib/domain/charge";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * D-178. Drafting notes: one place to say how every answer on an RFP should read.
 * New drafts and revisions follow them as they are written. "Apply to drafted answers" asks the
 * drafter to bring the answers already there in line, and each new version waits as a proposed
 * change a person reads, edits if they like, and accepts. Approved answers are never rewritten:
 * they are counted, and a person sends one back to have it brought in line.
 */

const NOTES_KIND = "drafting-notes";
/** The notes are direction, not an essay: twice a revision note. */
export const NOTES_CHARS = NOTE_CHARS * 2;

/** The notes' no-op, in the colon form every "nothing changed" refusal takes. */
export const NOTES_SAME = "Nothing changed: the drafting notes already read that way.";

export type NotesResult = { ok: true; message: string } | { ok: false; message: string };

export function setDraftingNotes(db: Db, input: { rfp_id: string; notes: string; actor_id: string }): NotesResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, message: "This RFP is closed." };
  const notes = input.notes.replace(/\r\n/g, "\n").trim();
  if (notes.length > NOTES_CHARS) return { ok: false, message: `Keep the notes under ${NOTES_CHARS.toLocaleString("en-US")} characters.` };
  if (notes === (rfp.drafting_notes ?? "")) return { ok: false, message: NOTES_SAME };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(rfp_opportunities).set({ drafting_notes: notes || null, updated_at: at }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
    recordEvent(tx, {
      correlation_id: `drafting-notes-${input.rfp_id}`,
      rfp_id: input.rfp_id,
      event_type: "drafting.notes_saved",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: rfp.drafting_notes ?? null,
      new_state: notes || null,
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      // So Undo this turn puts the RFP's last change back too, while nothing has changed it since (`drafting-undo.ts`).
      metadata: { updated_at: at, updated_at_before: rfp.updated_at },
    });
  });
  return { ok: true, message: notes ? "Saved. New drafts follow the notes." : "Notes cleared." };
}

export interface NotesPlan {
  notes: string;
  /** Drafted answers the notes can be applied to: not approved, no change already waiting. */
  targets: string[];
  /** Approved or final answers, left as they are. */
  approved: number;
  /** Answers with a proposed change still to decide. */
  waiting: number;
  running: boolean;
  /** D-515. The speed new drafts are written at, and where it comes from. */
  speed: SpeedRead;
  /** D-515. The speed a person set on the RFP after some of these answers were drafted, or null. */
  speedToApply: DraftingSpeed | null;
  /** D-515. The targets drafted before that speed was set: Apply brings these to it. */
  behind: string[];
}

const latestJob = (db: Db, rfp_id: string) => withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, NOTES_KIND))).orderBy(desc(jobs.created_at)).get());

export function notesPlan(db: Db, rfp_id: string): NotesPlan {
  const rfp = db.select({ notes: rfp_opportunities.drafting_notes, drafting_speed: rfp_opportunities.drafting_speed, opportunity_owner_id: rfp_opportunities.opportunity_owner_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const latest = [...latestResponses(db, rfp_id).values()].filter((r) => r.response_text.trim());
  const settled = latest.filter((r) => isApprovedStatus(r.status));
  const open = latest.filter((r) => !settled.includes(r));
  const waiting = pendingTargets(db, open.map((r) => r.requirement_id));
  const ready = open.filter((r) => !waiting.has(r.requirement_id));
  // D-515: only answers written before a person set the RFP's speed are behind it.
  const setAt = speedSetAt(db, rfp_id);
  const behind = setAt ? ready.filter((r) => r.created_at < setAt).map((r) => r.requirement_id) : [];
  const notes = rfp?.notes ?? "";
  return {
    notes,
    // With no notes, Apply is only the speed, so only the answers behind it.
    targets: notes.trim() ? ready.map((r) => r.requirement_id) : behind,
    approved: settled.length,
    waiting: waiting.size,
    running: isJobLive(latestJob(db, rfp_id)),
    speed: rfp ? speedFor(db, rfp) : { speed: "standard", from: "default", owner: null },
    speedToApply: behind.length && rfp?.drafting_speed ? rfp.drafting_speed : null,
    behind,
  };
}

/** What Apply would bring the drafted answers in line with: the notes, a speed, or both. Null: nothing. */
export function applyWords(plan: Pick<NotesPlan, "notes" | "speedToApply">): string | null {
  const parts = [plan.notes.trim() ? "the drafting notes" : null, plan.speedToApply ? `${SPEED_WORDS[plan.speedToApply]} answers` : null].filter(Boolean);
  return parts.length ? parts.join(" and ") : null;
}

export function applyDraftingNotes(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string }): NotesResult {
  const plan = notesPlan(db, input.rfp_id);
  const what = applyWords(plan);
  if (!what) return { ok: false, message: "Write the notes or choose a drafting speed first." };
  if (plan.running) return { ok: false, message: "Answers are already being brought in line." };
  if (plan.targets.length === 0) return { ok: false, message: plan.waiting ? "Every drafted answer already has a change to review." : "No drafted answer to apply them to." };
  const batch_id = `notes-${input.rfp_id}-${Date.now()}`;
  enqueue(
    db,
    { kind: NOTES_KIND, rfp_id: input.rfp_id, correlation_id: batch_id, progress_message: `Bringing ${count(plan.targets.length, "answer")} in line with ${what}`, payload: { actor_id: input.actor_id, only: plan.targets, ...chargedToStarter(input.actor_id) } },
    { gateway },
  );
  return { ok: true, message: `Bringing ${count(plan.targets.length, "drafted answer")} in line with ${what}. Each change waits for you to review.` };
}

defineJobKind(NOTES_KIND, {
  run: async ({ db, gateway, job }) => {
    const rfp_id = job.rfp_id!;
    const { actor_id, only } = job.payload as { actor_id: string; only: string[] };
    // Picked up again after a restart: an answer already proposed, or approved meanwhile, is left alone.
    const now = notesPlan(db, rfp_id);
    const notes = now.notes.trim();
    if (!applyWords(now)) throw new Error("The drafting notes were cleared and the speed was put back.");
    const behind = new Set(now.behind);
    const noteFor = (requirement_id: string): RevisionNote | null => {
      const speed = behind.has(requirement_id) ? now.speedToApply : null;
      const text = [speed ? SPEED_NOTE[speed] : null, notes ? `The team's drafting notes for every answer on this RFP: ${notes}` : null].filter(Boolean).join(" ");
      return text ? { kind: "drafting_notes", id: "drafting_notes", text, by: actor_id, quote: notes || text } : null;
    };
    const plan = new Set(now.targets);
    const todo = only.filter((id) => plan.has(id));
    let proposed = 0;
    for (const [i, requirement_id] of todo.entries()) {
      const note = noteFor(requirement_id);
      if (!note) continue;
      const r = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id: job.correlation_id, revise: { notes: [note], propose: { batch_id: job.correlation_id, actor_id, reason: "Brought in line with the drafting notes." } } });
      if (r.proposed) proposed++;
      db.update(jobs)
        .set({ progress: (i + 1) / todo.length, progress_message: `${i + 1} of ${todo.length} read, ${count(proposed, "change")} to review` })
        .where(eq(jobs.job_id, job.job_id))
        .run();
    }
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: proposed ? `${count(proposed, "change")} to review` : "Every answer already follows the notes", finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // What it had left: notesPlan leaves out the answers it already proposed.
  again: (db, job) => {
    if (!job.rfp_id) return null;
    const plan = new Set(notesPlan(db, job.rfp_id).targets);
    const left = ((job.payload as { only?: string[] }).only ?? []).filter((id) => plan.has(id));
    return left.length ? { ...job.payload, only: left } : null;
  },
});
