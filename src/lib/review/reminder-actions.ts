import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { expertReminders, recordReminderCopy, reminderText, type ExpertReminder } from "./reminders";

/**
 * D-304. A reminder to an expert is a message the person copies and sends themselves: the app sends nothing.
 * Copying records `expert.reminder_copied`, so the Today row rests for a day; Remind again records it again.
 * Ask's way is the same act: its card shows the message word for word, who it's for and which asks it covers,
 * and pressing records the copy. Ask never sends it.
 */

/** This person's reminder for an expert: theirs to send, or, with sign-in off, the team's. */
export function reminderFor(db: Db, principal: Pick<Principal, "actor_id" | "person_id">, person_id: string, now: Date = new Date()): ExpertReminder | null {
  const all = expertReminders(db, now).filter((r) => r.person_id === person_id);
  return all.find((r) => r.remind === principal.actor_id || r.remind === principal.person_id) ?? (signInOn() ? null : (all[0] ?? null));
}

/** The name the message is signed with. */
export const senderName = (db: Db, principal: Pick<Principal, "actor_id" | "person_id">): string =>
  (principal.person_id ? db.select({ name: people.name }).from(people).where(eq(people.person_id, principal.person_id)).get()?.name : null) ?? actorName(principal.actor_id);

const things = (n: number) => (n === 1 ? "1 request" : `${n} requests`);

export const REMINDER_ACTIONS = {
  expert_reminder_copy: defineAction({
    name: "expert_reminder_copy",
    title: "Copy a reminder for an expert",
    describe: "Shows a ready reminder for an expert who has questions that are late or due within a day, and records the copy; nothing is sent.",
    lasting: "The app keeps a record that you copied it, and nothing was sent.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { outside: "The reminder is copied out of Signet, and the record only notes it." },
    input: z.object({ person_id: z.string().min(1).describe("The expert's id, from People or the Remind row on Today.") }),
    preview: (i, { db, principal }) => {
      const r = reminderFor(db, principal, i.person_id);
      if (!r) return refuse("invalid_input", "Nothing you sent this person is late or due within a day, so there is no reminder to copy.");
      return {
        says: `Copy this reminder for ${r.name}, about ${things(r.asks.length)} (${r.asks.map((a) => a.rfp_name).filter((n, k, all) => all.indexOf(n) === k).join(", ")}). Nothing is sent. You send it yourself.\n\n${reminderText(db, r, senderName(db, principal))}`,
        shows: { expert: r.name, asks: r.asks.map((a) => a.what) },
        versions: { [`reminders:${r.person_id}`]: digest(r.asks.map((a) => a.sme_question_id).join(","), r.copied_at) },
      };
    },
    refresh: () => ["/today"],
    run: (i, { db, principal }) => {
      const r = reminderFor(db, principal, i.person_id);
      if (!r) return { ok: false, message: "Nothing you sent this person is late or due within a day." };
      recordReminderCopy(db, { actor_id: principal.actor_id, person_id: r.person_id, sme_question_ids: r.asks.map((a) => a.sme_question_id), remind: r.remind });
      return { ok: true, message: `You copied the reminder for ${r.name}. Nothing was sent. Paste it into your own email or text message.`, text: reminderText(db, r, senderName(db, principal)) };
    },
  }),
};
