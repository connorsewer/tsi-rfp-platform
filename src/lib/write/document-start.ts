/** Client-safe: DocumentView imports this, so it takes only types from ./document (which reads the db). */
import type { DocumentAnswer, DocumentSection } from "./document";

/**
 * The writer's first open answer: their own that isn't drafted or still carries a note, then anyone's
 * undrafted one. Writers land on `#start` (DOCUMENT_START in lib/rfp/stages.ts), which scrolls here.
 */
export function firstOpen(sections: DocumentSection[]): string | null {
  const answers = sections.flatMap((s) => s.blocks).filter((b): b is DocumentAnswer => b.kind === "answer");
  const open = (a: DocumentAnswer) => !a.item || a.item.notes.length > 0;
  return (answers.find((a) => a.mine && open(a)) ?? answers.find((a) => !a.item))?.requirement_id ?? null;
}
