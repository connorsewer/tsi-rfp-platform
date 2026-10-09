import { asc, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, response_items } from "@/lib/domain/schema";
import { headingPaths, isHeading, REMOVED_STATUS } from "@/lib/extract/outline";
import { accepted } from "../untrusted";

/**
 * Audit B4 (marking, option b). An RFP's question lines and section titles as a view hands them to
 * Ask (`accepted`): plain once a person has looked at them, else the buyer's words, which mark.
 *
 * - A question is reviewed once its requirement is past "unreviewed", except that "drafted" counts
 *   only when a person drafted or last edited the answer: its latest version names who edited it
 *   (`edited_by`), which an AI draft never does (coordinator ruling on B4).
 * - A heading is reviewed when a person added it (it starts confirmed), or once any question under
 *   it is reviewed (coordinator ruling on B4): extracted headings never leave "unreviewed".
 * - A line whose requirement isn't found reads as the buyer's words.
 */
export interface Lines {
  /** A question line or a heading's words, by its requirement's id. */
  line(requirement_id: string | null | undefined, text: string | null | undefined): ReturnType<typeof accepted>;
}

const ROW = {
  requirement_id: requirements.requirement_id,
  rfp_id: requirements.rfp_id,
  ordinal: requirements.ordinal,
  status: requirements.status,
  kind: requirements.kind,
  heading_level: requirements.heading_level,
  requirement_text: requirements.requirement_text,
};

/** The requirement ids a person has looked at, across these RFPs. */
function reviewedIn(db: Db, rfp_ids: readonly string[]): { reviewed: Set<string>; headings: Array<{ id: string; text: string }> } {
  if (!rfp_ids.length) return { reviewed: new Set(), headings: [] };
  // In the order each RFP reads, as `inDocumentOrder` reads it.
  const rows = db.select(ROW).from(requirements).where(inArray(requirements.rfp_id, [...rfp_ids])).orderBy(asc(requirements.ordinal), sql`rowid`).all();
  // Each answer's latest version, and whether a person wrote or edited it.
  const latest = new Map<string, { version: number; person: boolean }>();
  for (const v of db.select({ id: response_items.requirement_id, version: response_items.version, edited_by: response_items.edited_by }).from(response_items).where(inArray(response_items.rfp_id, [...rfp_ids])).all()) {
    if ((latest.get(v.id)?.version ?? 0) < v.version) latest.set(v.id, { version: v.version, person: !!v.edited_by });
  }
  const reviewed = new Set<string>();
  for (const r of rows) {
    if (r.status === "unreviewed") continue;
    if (isHeading(r) || r.status !== "drafted" || latest.get(r.requirement_id)?.person) reviewed.add(r.requirement_id);
  }
  // A reviewed question reviews every heading it sits under. Removed rows leave the outline, as on the page.
  for (const rfp_id of rfp_ids) {
    const live = rows.filter((r) => r.rfp_id === rfp_id && r.status !== REMOVED_STATUS);
    const paths = headingPaths(live);
    for (const q of live) if (!isHeading(q) && reviewed.has(q.requirement_id)) for (const h of paths.get(q.requirement_id) ?? []) reviewed.add(h.requirement_id);
  }
  return { reviewed, headings: rows.filter(isHeading).map((h) => ({ id: h.requirement_id, text: h.requirement_text })) };
}

function linesFrom({ reviewed, headings }: ReturnType<typeof reviewedIn>): Lines & { title(text: string): ReturnType<typeof accepted> } {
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

/** Every line of one RFP, read once for the view. */
export const rfpLines = (db: Db, rfp_id: string) => linesFrom(reviewedIn(db, [rfp_id]));

/** The lines with these ids, on any RFP. */
export function linesOf(db: Db, ids: Iterable<string | null | undefined>): Lines {
  const wanted = [...new Set([...ids].filter((id): id is string => !!id))];
  const rfps = wanted.length ? db.selectDistinct({ rfp_id: requirements.rfp_id }).from(requirements).where(inArray(requirements.requirement_id, wanted)).all() : [];
  return linesFrom(reviewedIn(db, rfps.map((r) => r.rfp_id)));
}
