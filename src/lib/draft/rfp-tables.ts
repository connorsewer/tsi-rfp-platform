import { and, eq, like, ne } from "drizzle-orm";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { namesTable, tableNumber } from "@/lib/extract/fill-tables";
import { clipAtWord } from "@/lib/text/clip";
import { tableToFill, type TableToFill } from "./fill-table";

/**
 * D-651, part 3: an RFP often asks for one table in several places. The question that holds the table answers with it,
 * and reads what the other places say about it; those questions refer to it and never draw a second one.
 */

type Requirement = Pick<typeof requirements.$inferSelect, "requirement_id" | "rfp_id" | "requirement_text">;

const MOST_ASKS = 5;
const ASK_CHARS = 1_500;

/** The RFP's other rows that hold these words, headings and rows set aside left out. */
const others = (db: Db, r: Requirement, words: string) =>
  db
    .select({ requirement_id: requirements.requirement_id, requirement_text: requirements.requirement_text, kind: requirements.kind })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, r.rfp_id), ne(requirements.requirement_id, r.requirement_id), ne(requirements.status, "not_applicable"), ne(requirements.kind, "heading"), like(requirements.requirement_text, `%${words}%`)))
    .orderBy(requirements.ordinal)
    .all();

/** What the RFP says about this question's table in its other rows, as fenced text. */
export function asksForTable(db: Db, r: Requirement, table: TableToFill): UntrustedText[] {
  const number = table.title && tableNumber(table.title);
  if (!number) return [];
  const named = namesTable(number);
  return others(db, r, number.split(/[\s–-]+/).at(-1)!)
    .filter((o) => o.kind !== "boilerplate" && named.test(o.requirement_text))
    .slice(0, MOST_ASKS)
    .map((o) => ({ source_object_type: "asks_for_table", source_object_id: o.requirement_id, text: clipAtWord(o.requirement_text, ASK_CHARS) }));
}

/** The titles of the tables this question names that another question holds and answers. */
export function tablesElsewhere(db: Db, r: Requirement): string[] {
  if (!/\d|\b(?:form|exhibit|schedule|attachment|appendix)\b/i.test(r.requirement_text)) return [];
  return others(db, r, "|").flatMap((o) => {
    const title = o.kind === "question" ? tableToFill(o.requirement_text)?.title : null;
    const number = title && tableNumber(title);
    return number && namesTable(number).test(r.requirement_text) ? [title] : [];
  });
}
