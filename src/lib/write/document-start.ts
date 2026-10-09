/** Client-safe: DocumentView imports this, so it takes only types from ./document (which reads the db). */
import type { DocumentAnswer, DocumentSection } from "./document";

/**
 * The writer's first open answer: their own that isn't drafted or still carries a note, then anyone's
 * undrafted one. Writers land on `#start` (DOCUMENT_START in lib/rfp/stages.ts), which scrolls here.
 * With "Only mine" on (`mineOnly`), a writer whose own answers are all done lands on their own first
 * answer, never on someone else's section (design audit B16).
 */
export function firstOpen(sections: DocumentSection[], mineOnly = false): string | null {
  const answers = sections.flatMap((s) => s.blocks).filter((b): b is DocumentAnswer => b.kind === "answer");
  const open = (a: DocumentAnswer) => !a.item || a.item.notes.length > 0;
  const own = answers.find((a) => a.mine && open(a)) ?? (mineOnly ? answers.find((a) => a.mine) : undefined);
  return (own ?? answers.find((a) => !a.item))?.requirement_id ?? null;
}
