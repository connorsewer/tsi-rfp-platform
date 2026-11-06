"use server";

import { getDb } from "@/lib/domain/db";
import { buildGatesExport, cleanChoice, exportError, exportGates, pickGates, recordGatesExport, seesRfp } from "@/lib/extract/gates-export";
import { writer } from "@/lib/shell/me";

type TextResult = { ok: true; text: string; count: number } | { ok: false; message: string };

/** D-395: the gates as text to copy. Reading it records nothing; `recordGatesCopy` records the copy itself. */
export async function gatesExportText(rfp_id: string, sent: unknown): Promise<TextResult> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const choice = cleanChoice(sent);
  if (!choice) return { ok: false, message: "Choose a group again." };
  try {
    const built = await buildGatesExport(getDb(), rfp_id, choice, "text", gate.me.name, gate.me.actorId);
    return { ok: true, text: built.text ?? "", count: built.count };
  } catch (err) {
    return { ok: false, message: exportError(err) };
  }
}

/** D-395: a copy of the gates as text, recorded as the downloads are, with the count read again here. */
export async function recordGatesCopy(rfp_id: string, sent: unknown): Promise<{ ok: boolean }> {
  const gate = await writer();
  const choice = cleanChoice(sent);
  if (!gate.ok || !choice) return { ok: false };
  const db = getDb();
  // A missing RFP, or another person's practice RFP, records nothing.
  if (!seesRfp(db, rfp_id, gate.me.actorId)) return { ok: false };
  const ids = pickGates(exportGates(db, rfp_id), choice).map((g) => g.id);
  if (ids.length === 0) return { ok: false };
  recordGatesExport(db, rfp_id, gate.me.actorId, choice, "text", ids);
  return { ok: true };
}
