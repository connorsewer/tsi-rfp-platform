import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_ties, exhibit_versions, requirements, rfp_exhibits } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import { latestResponses } from "@/lib/domain/latest-version";
import { describedAs, readsOf } from "@/lib/media/reads";
import { figureIds } from "./figures";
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
  /** Null for a graphic used only inside answers: it is no exhibit until it is tied (D-233). */
  number: number | null;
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
  /** D-233: the answers whose latest version shows it inside their words, in the RFP's order. */
  in_answers: ExhibitTieView[];
}

/** D-459: a PNG's or a JPEG's own first bytes, the pictures an answer can show. */
export const isPngOrJpeg = (b: Uint8Array) => (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff);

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
  // D-233: where each graphic sits inside an answer's words.
  const shownIn = new Map<string, ExhibitTieView[]>();
  const reqs = new Map(db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.id, r]));
  for (const a of latestResponses(db, rfp_id).values()) {
    if (!a.response_text.includes("[[figure:")) continue;
    const r = reqs.get(a.requirement_id);
    if (!r) continue;
    for (const id of figureIds(a.response_text)) shownIn.set(id, [...(shownIn.get(id) ?? []), { requirement_id: a.requirement_id, label: fix(r.label) ?? `#${r.ordinal + 1}`, ordinal: r.ordinal }]);
  }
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
        in_answers: (shownIn.get(r.exhibit_id) ?? []).sort((a, b) => a.ordinal - b.ordinal),
      } satisfies ExhibitView,
    ];
  });
  // Tied ones by their first reference; untied ones after, in the order they came (a stable sort keeps it);
  // a graphic only inside answers last, with no number (D-233).
  const answerOnly = (e: ExhibitView) => !e.ties.length && e.in_answers.length > 0;
  const first = (e: ExhibitView) => (e.ties.length ? e.ties[0].ordinal : answerOnly(e) ? Number.MAX_VALUE : Number.MAX_SAFE_INTEGER);
  let n = 0;
  return views.sort((a, b) => first(a) - first(b)).map((e) => ({ ...e, number: answerOnly(e) ? null : ++n }));
}

/** The exhibits tied to one requirement, numbered as the RFP's list numbers them. */
export function exhibitsFor(db: Db, rfp_id: string, requirement_id: string): ExhibitView[] {
  return exhibitsOf(db, rfp_id).filter((e) => e.ties.some((t) => t.requirement_id === requirement_id));
}

/** Requirement ids that have at least one exhibit tied, among those asked; a File upload slot with one is filled. */
/** Each requirement with a live exhibit tied (tie not undone, exhibit still on the RFP), and when the first such tie was made. */
export function firstTiedAt(db: Db, rfp_id: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of db
    .select({ requirement_id: exhibit_ties.requirement_id, at: exhibit_ties.tied_at })
    .from(exhibit_ties)
    .innerJoin(rfp_exhibits, eq(rfp_exhibits.exhibit_id, exhibit_ties.exhibit_id))
    .where(and(eq(exhibit_ties.rfp_id, rfp_id), isNull(exhibit_ties.untied_at), isNull(rfp_exhibits.taken_off_at)))
    .all()) {
    const was = out.get(t.requirement_id);
    if (!was || t.at < was) out.set(t.requirement_id, t.at);
  }
  return out;
}

export function tiedRequirementIds(db: Db, rfp_id: string): Set<string> {
  return new Set(firstTiedAt(db, rfp_id).keys());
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

/** D-233: a graphic as an answer shows it, on the RFP or taken off since. */
export interface FigureInfo {
  exhibit_id: string;
  name: string;
  /** The version in use: the picture the answer shows. */
  version_id: string;
  /** Its bytes' sha256, which keys its display copy and the AI's read of it (D-234). */
  sha256: string;
  n: number;
  /** Its exhibit number when it is also tied to a requirement. */
  number: number | null;
  image: boolean;
  /** False once it is taken off the RFP: the answer says so instead of showing it. */
  on: boolean;
}

/** Every graphic the RFP's answers can show, by exhibit id, for the pages that draw answers. */
export function figuresOf(db: Db, rfp_id: string): Record<string, FigureInfo> {
  const rows = db.select().from(rfp_exhibits).where(eq(rfp_exhibits.rfp_id, rfp_id)).all();
  if (!rows.length) return {};
  const numbered = new Map(exhibitsOf(db, rfp_id).map((e) => [e.exhibit_id, e]));
  const versions = new Map(db.select().from(exhibit_versions).where(inArray(exhibit_versions.version_id, rows.map((r) => r.version_id))).all().map((v) => [v.version_id, v]));
  const out: Record<string, FigureInfo> = {};
  for (const r of rows) {
    const v = versions.get(r.version_id);
    if (!v) continue;
    const e = numbered.get(r.exhibit_id);
    out[r.exhibit_id] = { exhibit_id: r.exhibit_id, name: v.name, version_id: v.version_id, sha256: v.sha256, n: v.n, number: e?.ties.length ? e.number : null, image: kindOf(v.mime) === "image", on: !r.taken_off_at };
  }
  return out;
}

/**
 * Each graphic as Ask reads an answer, for the ones still on the RFP: its name, and once the AI has
 * read the picture what it shows ("[Graphic: name, description]", D-234).
 */
export function figureNamer(db: Db, rfp_id: string): (exhibit_id: string) => string | undefined {
  const figures = figuresOf(db, rfp_id);
  const reads = readsOf(db, Object.values(figures).filter((f) => f.on && f.image).map((f) => f.sha256));
  return (id) => {
    const f = figures[id];
    if (!f?.on) return undefined;
    const name = f.name.replace(/[\[\]]/g, "").slice(0, 80);
    const shows = describedAs(reads.get(f.sha256));
    return shows ? `${name}, ${shows}` : name;
  };
}
