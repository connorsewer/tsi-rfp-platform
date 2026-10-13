import type { Pin } from "./open-ask";

/**
 * R2: the records added to Ask ("pinned" is a kept conversation, D-188), as the panel keeps them for this conversation. Pure, so the tests
 * hold the rules: each record once, at most `TRAY_MAX`, the oldest giving way to a ninth, and only
 * kind and id (with the RFP) leave the panel; the name is the chip's.
 */

export const TRAY_MAX = 8;

/** What each kind's chip calls it. */
export const KIND_WORD: Record<Pin["kind"], string> = { rfp: "RFP", task: "Task", milestone: "Milestone", question: "Question", library: "Library", finding: "Finding" };

/** The tray with `added` in it: a record already there stays where it is; past the cap the oldest comes off, and is returned. */
export function pinInto(tray: readonly Pin[], added: readonly Pin[]): { tray: Pin[]; dropped: Pin[] } {
  const next = [...tray];
  for (const p of added) if (!next.some((t) => t.kind === p.kind && t.id === p.id)) next.push(p);
  const over = Math.max(0, next.length - TRAY_MAX);
  return { tray: next.slice(over), dropped: next.slice(0, over) };
}

/** The pins as `POST /api/ask` takes them: never the chip's name. */
export const pinsToSend = (tray: readonly Pin[]) => (tray.length ? tray.map(({ kind, id, rfp_id }) => (rfp_id ? { kind, id, rfp_id } : { kind, id })) : undefined);

/** The line the chip row says when a pin made the oldest come off. */
export const droppedLine = (dropped: readonly Pin[]) => (dropped.length ? `Ask holds ${TRAY_MAX} added records, so ${dropped.map((d) => d.label).join(", ")} came off.` : null);
