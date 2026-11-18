"use server";

import { getDb } from "@/lib/domain/db";
import { serverAction } from "@/lib/actions/server";
import { buildGatesExport, cleanChoice, exportError, type ExportChoice } from "@/lib/extract/gates-export";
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

/** D-395, D-398: a copy of the gates as text is the act Ask offers too, `gates_export`, which records the copy. */
export const recordGatesCopy = serverAction("gates_export", (rfp_id: string, choice: ExportChoice) => ({
  rfp_id,
  group: choice?.group ?? null,
  gates: choice?.open === false ? ("every" as const) : ("open" as const),
  format: "text" as const,
  file_id: choice?.file ?? null,
}));
