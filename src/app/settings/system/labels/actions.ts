"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { writer } from "@/lib/shell/me";
import { clearLabel, lastLabeled, recordLabel, samplePairsIntoStore, startMeasure, SAMPLE_SIZE } from "@/lib/evals/label-store";

type Result = { ok: boolean; message: string };

/** D-116: pairs from the app's drafts, for a person to label. Reads only. */
export async function samplePairsAction(): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const { added } = samplePairsIntoStore(getDb(), SAMPLE_SIZE);
  revalidatePath("/settings/system");
  return added ? { ok: true, message: `Added ${added} pairs to label.` } : { ok: false, message: "Every pair the drafts have is already in the sample. Draft more answers, then sample again." };
}

export async function labelPairAction(fd: FormData): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const r = recordLabel(getDb(), { pair_id: String(fd.get("pair_id") ?? ""), label: String(fd.get("label") ?? ""), note: String(fd.get("note") ?? ""), actor_id: gate.me.actorId });
  revalidatePath("/settings/system/labels");
  return r.ok ? { ok: true, message: "" } : { ok: false, message: r.error };
}

/** Puts the last labeled pair back on screen. */
export async function undoLabelAction(): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  const last = lastLabeled(db);
  if (!last) return { ok: false, message: "Nothing to undo." };
  const r = clearLabel(db, last.pair_id);
  revalidatePath("/settings/system/labels");
  return r.ok ? { ok: true, message: "" } : { ok: false, message: r.error };
}

/** One Jev read per labeled pair, in the background; a pair read before reuses its read. */
export async function measureAction(): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const r = startMeasure(getDb(), { gateway });
  revalidatePath("/settings/system");
  return r.ok ? { ok: true, message: "Measuring in the background. The result shows here when it lands." } : { ok: false, message: r.error };
}
