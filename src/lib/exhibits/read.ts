import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_ties, exhibit_versions, requirements, rfp_exhibits } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import type { ExhibitVersionRow } from "./store";

/**
 * D-222. The RFP's exhibits as every page reads them. An exhibit's number is never stored: exhibits
 * tied to a requirement are numbered in the order the response first refers to them (the earliest
 * requirement each is tied to, by the RFP's own order), then the ones tied to nothing, in the order
 * they were added. So the numbers renumber themselves as ties change, and nobody moves one by hand.
 */

export type ExhibitRow = typeof rfp_exhibits.$inferSelect;

/** How a page shows a file: a PDF it turns the pages of, a picture it shows whole, or a name with Download. */
export type ExhibitKind = "pdf" | "image" | "other";

export interface ExhibitTieView {
  requirement_id: string;
  /** As the requirement's pages call it: "3.17". */
  label: string;
  ordinal: number;
}

export interface ExhibitView {
  exhibit_id: string;
  rfp_id: string;
  number: number;
  /** The version in use's name. */
  name: string;
  kind: ExhibitKind;
  mime: string;
  ext: string;
  size_bytes: number;
  /** The version in use, and how many there are. */
  version: { version_id: string; n: number; added_by: string; added_at: string; how: ExhibitVersionRow["how"] };
  versions: number;
  from_library: boolean;
  added_by: string;
  added_at: string;
  ties: ExhibitTieView[];
}

export const kindOf = (mime: string): ExhibitKind => (mime === "application/pdf" ? "pdf" : mime === "image/png" || mime === "image/jpeg" ? "image" : "other");

/** Where the page serves an exhibit's file in use. */
export const exhibitFileUrl = (rfp_id: string, exhibit_id: string, version_id?: string) => `/rfps/${rfp_id}/exhibits/file/${exhibit_id}${version_id ? `?v=${version_id}` : ""}`;

/** The RFP's exhibits still on it, numbered, each with the requirements it is tied to in the RFP's order. */
export function exhibitsOf(db: Db, rfp_id: string): ExhibitView[] {
  const rows = db
    .select()
    .from(rfp_exhibits)
    .where(and(eq(rfp_exhibits.rfp_id, rfp_id), isNull(rfp_exhibits.taken_off_at)))
    .orderBy(asc(rfp_exhibits.added_at), asc(rfp_exhibits.exhibit_id))
    .all();
  if (!rows.length) return [];
  const ids = rows.map((r) => r.exhibit_id);
  const versions = db.select().from(exhibit_versions).where(inArray(exhibit_versions.exhibit_id, ids)).all();
  const ties = db
    .select({ exhibit_id: exhibit_ties.exhibit_id, requirement_id: exhibit_ties.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
    .from(exhibit_ties)
    .innerJoin(requirements, eq(requirements.requirement_id, exhibit_ties.requirement_id))
    .where(and(inArray(exhibit_ties.exhibit_id, ids), isNull(exhibit_ties.untied_at)))
    .all();
  const fix = labelFixer(db, rfp_id);
  const tiesOf = (id: string) =>
    ties
      .filter((t) => t.exhibit_id === id)
      .map((t) => ({ requirement_id: t.requirement_id, label: fix(t.label) ?? `#${t.ordinal + 1}`, ordinal: t.ordinal }))
      .sort((a, b) => a.ordinal - b.ordinal);
  const views = rows.flatMap((r) => {
    const own = versions.filter((v) => v.exhibit_id === r.exhibit_id);
    const v = own.find((x) => x.version_id === r.version_id);
    if (!v) return [];
    return [
      {
        exhibit_id: r.exhibit_id,
        rfp_id,
        number: 0,
        name: v.name,
        kind: kindOf(v.mime),
        mime: v.mime,
        ext: v.ext,
        size_bytes: v.size_bytes,
        version: { version_id: v.version_id, n: v.n, added_by: v.added_by, added_at: v.added_at, how: v.how },
        versions: own.length,
        from_library: r.from_content_item_id !== null,
        added_by: r.added_by,
        added_at: r.added_at,
        ties: tiesOf(r.exhibit_id),
      } satisfies ExhibitView,
    ];
  });
  // Tied ones by their first reference; untied ones after, in the order they came (a stable sort keeps it).
  const first = (e: ExhibitView) => (e.ties.length ? e.ties[0].ordinal : Number.POSITIVE_INFINITY);
  return views.sort((a, b) => first(a) - first(b)).map((e, i) => ({ ...e, number: i + 1 }));
}

/** The exhibits tied to one requirement, numbered as the RFP's list numbers them. */
export function exhibitsFor(db: Db, rfp_id: string, requirement_id: string): ExhibitView[] {
  return exhibitsOf(db, rfp_id).filter((e) => e.ties.some((t) => t.requirement_id === requirement_id));
}

/** Requirement ids that have at least one exhibit tied, among those asked; a File upload slot with one is filled. */
export function tiedRequirementIds(db: Db, rfp_id: string): Set<string> {
  const rows = db
    .select({ requirement_id: exhibit_ties.requirement_id })
    .from(exhibit_ties)
    .innerJoin(rfp_exhibits, eq(rfp_exhibits.exhibit_id, exhibit_ties.exhibit_id))
    .where(and(eq(exhibit_ties.rfp_id, rfp_id), isNull(exhibit_ties.untied_at), isNull(rfp_exhibits.taken_off_at)))
    .all();
  return new Set(rows.map((r) => r.requirement_id));
}

/** One exhibit of this RFP, on it or taken off, or undefined. */
export function exhibitRow(db: Db, rfp_id: string, exhibit_id: string): ExhibitRow | undefined {
  const row = db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, exhibit_id)).get();
  return row && row.rfp_id === rfp_id ? row : undefined;
}

/** An exhibit's versions, newest first. */
export function versionsOf(db: Db, exhibit_id: string): ExhibitVersionRow[] {
  return db.select().from(exhibit_versions).where(eq(exhibit_versions.exhibit_id, exhibit_id)).orderBy(asc(exhibit_versions.n)).all().reverse();
}

/** Every question on the RFP, in its order, for the requirement finder: id, label as the buyer prints it, and words. */
export function questionsOf(db: Db, rfp_id: string): Array<{ requirement_id: string; label: string; text: string }> {
  const fix = labelFixer(db, rfp_id);
  return db
    .select({ requirement_id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .map((q) => ({ requirement_id: q.requirement_id, label: fix(q.label) ?? `#${q.ordinal + 1}`, text: q.text }));
}
