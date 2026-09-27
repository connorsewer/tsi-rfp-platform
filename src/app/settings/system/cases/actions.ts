"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { writer } from "@/lib/shell/me";
import { clearCaseLabel, lastLabeledCase, recordCaseLabel } from "@/lib/evals/jev-cases";

type Result = { ok: boolean; message: string };

/** Jev audit step 4: a person's answer to one sampled read. */
export async function labelCaseAction(fd: FormData): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const r = recordCaseLabel(getDb(), { case_id: String(fd.get("case_id") ?? ""), label: String(fd.get("label") ?? ""), actor_id: gate.me.actorId });
  revalidatePath("/settings/system/cases");
  return r.ok ? { ok: true, message: "" } : { ok: false, message: r.error };
}

/** Puts the last labelled case back on screen. */
export async function undoCaseAction(): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  const last = lastLabeledCase(db);
  if (!last) return { ok: false, message: "Nothing to undo." };
  const r = clearCaseLabel(db, last.case_id);
  revalidatePath("/settings/system/cases");
  return r.ok ? { ok: true, message: "" } : { ok: false, message: r.error };
}
