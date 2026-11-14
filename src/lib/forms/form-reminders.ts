import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { reminderFor, senderName } from "@/lib/review/reminder-actions";
import { reminderText } from "@/lib/review/reminders";
import { formWork } from "./form-work";

/**
 * D-412. Copy reminder on a form's row is Today's reminder to that expert (D-304), word for word: it covers
 * everything late or due within a day on their link, the form among it. Only the experts who have a form out
 * on this RFP, and only when Today would offer them one.
 */
export function formReminders(db: Db, principal: Pick<Principal, "actor_id" | "person_id">, rfp_id: string, now: Date = new Date()): Record<string, { text: string; copied: boolean }> {
  const ids = new Set([...formWork(db, rfp_id, now).values()].flatMap((w) => (w.with ? [w.with.person_id] : [])));
  const out: Record<string, { text: string; copied: boolean }> = {};
  for (const id of ids) {
    const r = reminderFor(db, principal, id, now);
    if (r) out[id] = { text: reminderText(db, r, senderName(db, principal), now), copied: !!r.copied_at };
  }
  return out;
}
