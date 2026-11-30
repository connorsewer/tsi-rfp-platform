import type { Db } from "@/lib/domain/db";
import { rowName } from "@/lib/extract/row-name";

/**
 * A question as the app names it (D-585): its row name ("4.2", "#40"), or "an answer" for a row that isn't
 * there. A run over many answers passes `rowNamers` (or the RFP's `rowNamer`), so each RFP's rows are read once.
 */
export function answerName(db: Db, requirement_id: string, named?: (id: string) => string | null): string {
  return (named ? named(requirement_id) : rowName(db, requirement_id)) ?? "an answer";
}
