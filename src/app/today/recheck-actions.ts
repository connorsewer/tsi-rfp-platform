"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { createRecheckPacket } from "@/lib/library/recheck-packets";
import { emailLink, linkNote } from "@/lib/email/send";
import { acting } from "@/lib/shell/me";

/** D-029: one recheck link for one owner. The link comes back once; with email on (D-142) the owner gets it by email. */
export async function makeRecheckPacket(owner_id: string): Promise<{ ok: boolean; message: string; path?: string; emailed_to?: string | null }> {
  const db = getDb();
  const requested_by = await acting();
  const r = createRecheckPacket(db, { owner_id, requested_by });
  revalidatePath("/", "layout");
  if (!r.ok) return r;
  const mailed = await emailLink(db, { kind: "recheck", person_id: owner_id, path: r.path, requested_by, review_ids: r.review_ids, count: r.count, expires_at: r.expires_at, due_at: new Date(Date.now() + 7 * 86_400_000).toISOString() });
  return { ok: true, message: `Link made for ${r.count} ${r.count === 1 ? "entry" : "entries"}. ${linkNote(mailed, "Nothing was sent.")}`, path: r.path, emailed_to: mailed.sent ? mailed.to : null };
}
