"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { createRecheckPacket } from "@/lib/library/recheck-packets";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

/** D-029: one recheck link for one owner. The link comes back once; nothing is sent. */
export async function makeRecheckPacket(owner_id: string): Promise<{ ok: boolean; message: string; path?: string }> {
  const r = createRecheckPacket(getDb(), { owner_id, requested_by: DEMO_ACTOR_ID });
  revalidatePath("/", "layout");
  if (!r.ok) return r;
  return { ok: true, message: `Link made for ${r.count} ${r.count === 1 ? "entry" : "entries"}. Nothing was sent.`, path: r.path };
}
