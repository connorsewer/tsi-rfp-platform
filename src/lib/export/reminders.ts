import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isDone } from "@/lib/rfp/lifecycle";
import { COVERS, type Cover } from "./proposal/templates";
import { proposalOpen, proposalSettings } from "./proposal/build";
import { lastEvent, recordEvent } from "./paths";

/**
 * D-417 (Nikki, team call 11-06). Two things Signet cannot do in the branded proposal, kept on
 * Submit › Checklist so nobody forgets them: the client's logo on the light cover, and the signature on
 * the letter. Each is a person's word that they did it: never blocking, outside the count, and never
 * marked by AI (amends D-269, which kept signing off the list).
 *
 * - Shown once a branded proposal has been downloaded while the proposal is open; the logo row only
 *   when that file has the light cover, the one with a place for the client's logo.
 * - On a submitted or closed RFP, a row shows only when it was marked done.
 * - One event type, `submission.reminder_marked`; the latest per reminder wins. No table.
 */

export const REMINDERS = ["client_logo", "letter_signed"] as const;
export type Reminder = (typeof REMINDERS)[number];
export const isReminder = (r: string): r is Reminder => (REMINDERS as readonly string[]).includes(r);

export interface ReminderMark {
  done: boolean;
  by: string;
  at: string;
}

/** The latest mark of each reminder on the RFP. */
export function reminderMarks(db: Db, rfp_id: string): Map<Reminder, ReminderMark> {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "submission.reminder_marked")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const out = new Map<Reminder, ReminderMark>();
  for (const e of events) {
    const r = String(e.metadata.reminder ?? "");
    if (!isReminder(r) || out.has(r)) continue;
    out.set(r, { done: e.metadata.done === true, by: e.actor_id, at: e.event_at });
  }
  return out;
}

export interface ReminderRow {
  key: Reminder;
  label: string;
  mark: ReminderMark | undefined;
  detail: string;
}

/** The reminder rows the checklist shows now, in order. */
export function reminderRows(db: Db, rfp_id: string): ReminderRow[] {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return [];
  const marks = reminderMarks(db, rfp_id);
  const done = (r: Reminder) => marks.get(r)?.done === true;
  const downloaded = lastEvent(db, rfp_id, "proposal.downloaded");
  const settings = downloaded ? proposalSettings(db, rfp_id).settings : null;
  // A download recorded before D-417 has no cover: the current choice stands in for it.
  const cover: Cover | null = downloaded ? ((COVERS as readonly string[]).includes(String(downloaded.metadata.cover)) ? (downloaded.metadata.cover as Cover) : settings!.cover) : null;
  const offered = (r: Reminder) => {
    if (isDone(rfp.state)) return done(r);
    if (!downloaded || !proposalOpen(rfp.state)) return done(r);
    return r === "client_logo" ? cover === "editorial" || done(r) : true;
  };
  const signer = settings?.fields.signer_name?.trim();
  const rows: ReminderRow[] = [
    {
      key: "client_logo",
      label: "Add the client's logo where the cover shows it",
      mark: marks.get("client_logo"),
      detail: "Signet stores no client logos. Add it in Word, then mark it done.",
    },
    {
      key: "letter_signed",
      label: "Sign the letter",
      mark: marks.get("letter_signed"),
      detail: `${signer ? `${signer} signs it` : "The person the letter names signs it"}, in Word or on the printed copy. Then mark it done.`,
    },
  ];
  return rows.filter((r) => offered(r.key));
}

/** A person says they did it, or takes that back. A person's word only: Ask has no way to it. */
export function markReminder(db: Db, input: { rfp_id: string; reminder: string; done: boolean; actor_id: string }): { ok: boolean; message: string } {
  if (!isReminder(input.reminder)) return { ok: false, message: "That reminder is not on the checklist." };
  if (!input.actor_id.trim()) return { ok: false, message: "Marking needs a named person." };
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP cannot be found." };
  if (isDone(rfp.state)) return { ok: false, message: "This RFP is submitted or closed, so its checklist is a record now." };
  const now = reminderMarks(db, input.rfp_id).get(input.reminder)?.done === true;
  if (now === input.done) return { ok: true, message: input.done ? "Already marked done." : "Not marked done." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.reminder_marked",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    related_object_type: "rfp",
    metadata: { reminder: input.reminder, done: input.done },
  });
  return { ok: true, message: input.done ? "Marked done." : "Marked not done." };
}
