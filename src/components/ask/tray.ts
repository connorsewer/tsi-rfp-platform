import type { Pin } from "./open-ask";

/** Records added to Ask ("pinned" is a kept conversation, D-188). Each once, at most `TRAY_MAX`, oldest gives way; only
 * kind and id leave the panel. */

export const TRAY_MAX = 8;

export const KIND_WORD: Record<Pin["kind"], string> = { rfp: "RFP", task: "Task", milestone: "Milestone", question: "Question", library: "Library", finding: "Finding" };

export function pinInto(tray: readonly Pin[], added: readonly Pin[]): { tray: Pin[]; dropped: Pin[] } {
  const next = [...tray];
  for (const p of added) if (!next.some((t) => t.kind === p.kind && t.id === p.id)) next.push(p);
  const over = Math.max(0, next.length - TRAY_MAX);
  return { tray: next.slice(over), dropped: next.slice(0, over) };
}

/** Never the chip's name. */
export const pinsToSend = (tray: readonly Pin[]) => (tray.length ? tray.map(({ kind, id, rfp_id }) => (rfp_id ? { kind, id, rfp_id } : { kind, id })) : undefined);

export const droppedLine = (dropped: readonly Pin[]) => (dropped.length ? `Ask holds ${TRAY_MAX} added records, so ${dropped.map((d) => d.label).join(", ")} came off.` : null);
