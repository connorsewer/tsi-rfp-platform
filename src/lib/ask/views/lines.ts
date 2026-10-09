import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { accepted } from "../untrusted";

/**
 * Audit B4 (marking, option b). An RFP's question lines and section titles as a view hands them to
 * Ask (`accepted`). A line counts as reviewed once its requirement is past "unreviewed": a person
 * added it, confirmed it, or started work on it. A line whose requirement isn't found reads as the
 * buyer's words, and marks.
 */
export interface Lines {
  /** A question line or a heading's words, by its requirement's id. */
  line(requirement_id: string | null | undefined, text: string | null | undefined): ReturnType<typeof accepted>;
}

type Row = { id: string; status: string; kind: string; text: string };

function linesFrom(rows: readonly Row[]): Lines & { title(text: string): ReturnType<typeof accepted> } {
  const reviewed = new Set(rows.filter((r) => r.status !== "unreviewed").map((r) => r.id));
  const headings = rows.filter((r) => r.kind === "heading");
  return {
    line: (id, text) => accepted(text, !!id && reviewed.has(id)),
    // A section named by its heading's words: reviewed only when every heading with those words is.
    // A name no heading carries is the app's own ("Section 3", "Before the first heading") and reads as it is.
    title: (text) => {
      const named = headings.filter((h) => h.text === text);
      return named.length ? accepted(text, named.every((h) => reviewed.has(h.id))) : text;
    },
  };
}

const COLUMNS = { id: requirements.requirement_id, status: requirements.status, kind: requirements.kind, text: requirements.requirement_text };

/** Every line of one RFP, read once for the view. */
export const rfpLines = (db: Db, rfp_id: string) => linesFrom(db.select(COLUMNS).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all());

/** The lines with these ids, on any RFP. */
export function linesOf(db: Db, ids: Iterable<string | null | undefined>): Lines {
  const wanted = [...new Set([...ids].filter((id): id is string => !!id))];
  return linesFrom(wanted.length ? db.select(COLUMNS).from(requirements).where(inArray(requirements.requirement_id, wanted)).all() : []);
}
