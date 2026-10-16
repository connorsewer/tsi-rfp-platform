"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { refusal } from "@/lib/actions/refusals";
import { getDb } from "@/lib/domain/db";
import { FEEDBACK_STATUS } from "@/lib/domain/enums";
import { answersFeedback, REPLY_MAX, replyToFeedback } from "@/lib/feedback/notes";
import { canRead, currentMe } from "@/lib/shell/me";
import { hasSiteAccess } from "@/lib/shell/site-gate";

const Answer = z.strictObject({
  body: z
    .string()
    .max(REPLY_MAX * 2)
    .nullish(),
  status: z.enum(FEEDBACK_STATUS).nullish(),
});

type Answered = { ok: true } | { ok: false; message: string };

/**
 * D-239. An answer on a feedback note: its sender's own follow-up, or a super admin's answer, who may
 * also set where it stands. A viewer answers their own note too, so this never goes through `acting()`.
 * Anyone else's note reads as missing. Never an Ask act (ASK_EXCLUDED).
 */
export async function answerFeedbackAction(note_id: string, input: { body?: string | null; status?: string | null }): Promise<Answered> {
  if (!(await canRead(hasSiteAccess((await headers()).get("authorization"))))) return refusal("signed_out");
  const me = await currentMe();
  if (!me) return refusal("signed_out");
  const parsed = Answer.safeParse(input);
  if (!parsed.success) return refusal("request_shape", { says: "Send the answer's words, and where it stands if you answer feedback." });
  const db = getDb();
  const done = replyToFeedback(db, { actor_id: me.actorId, answers: me.role === "super_admin" && answersFeedback(db, me.actorId) }, note_id, parsed.data);
  return done.ok ? { ok: true } : { ok: false, message: done.message };
}
