import path from "node:path";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { ExhibitPlace } from "@/lib/domain/enums";
import { content_items, exhibit_versions, package_items, required_artifacts, requirements, rfp_exhibits, source_references } from "@/lib/domain/schema";
import { destinations, type Destination } from "@/lib/extract/destinations";
import { DOCUMENT_ORIGIN, LIBRARY_FILE_DIR, type StoredFile } from "@/lib/retrieve/import/documents";
import { labelFixer } from "@/lib/rfp/source-label";
import { exhibitPlaces, type ExhibitPlaceView } from "./exhibit-place";
import { exhibitsOf, kindOf, type ExhibitKind } from "./read";

/**
 * D-419. Every file that goes to the buyer apart from the Word response, under one name the proposal,
 * the .zip, Plan and Export all use. A buyer's exhibit (`required_artifacts`, kind document, with the bid)
 * keeps the label the RFP gave it ("Attachment C: Cost proposal form"); one without a label takes the next
 * letter the buyer has not used under any word ("Appendix A"). The buyer's come first, in the order the RFP
 * first asks for each; then TSI's own exhibits tied to a question that answer no buyer exhibit, as further
 * letters, in their Exhibits order. So no two files share a label.
 */

/** "Attachment C", "Exhibit 4", "Appendix B-1", "Form W-9": the buyer's own label at the start of a name. */
const LABEL = /^\s*(appendix|attachment|exhibit|schedule|form|enclosure|annex|tab)\s+([A-Za-z0-9][\w.-]*?)(?=$|[\s:\u2013\u2014,]|[.-](?:\s|$))[\s:.\u2013\u2014-]*(.*)$/i;
/** What may follow the word: one capital letter, a number, or a capital and a number ("C", "4", "B-1", "2.1", "W-9"). */
const LABEL_ID = /^(?:[A-Z]|[A-Z]?-?\d{1,3}(?:[.-]\d{1,3})?|[A-Z]-\d{1,3})$/;

/** The buyer's label and the rest of the name, or no label. */
export function buyerLabel(name: string): { label: string; rest: string } | null {
  const m = LABEL.exec(name);
  if (!m || !LABEL_ID.test(m[2])) return null;
  const word = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  return { label: `${word} ${m[2]}`, rest: m[3].trim() };
}

/** A single letter the buyer's label uses ("Attachment C" uses C), under any word. */
const letterOf = (label: string) => /\s([a-z])$/i.exec(label)?.[1].toUpperCase() ?? null;

/** A, B, …, Z, AA, AB, … skipping what is taken. */
function* letters(taken: Set<string>): Generator<string> {
  for (let i = 0; ; i++) {
    const s = i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
    if (!taken.has(s)) yield s;
  }
}

/** A name with no path in it and no character a file system refuses, short enough for a zip. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);

/** "Appendix A - Work plan.pdf": the label, " - ", the name, the file type once. The later library Add door strips the label. */
export function separateFileName(label: string, name: string, ext: string): string {
  const e = ext ? (ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`) : "";
  const base = safe(e && name.toLowerCase().endsWith(e) ? name.slice(0, -e.length) : name);
  return `${safe(label)}${base ? ` - ${base}` : ""}${e}`;
}

/** The file that goes out for a line: an exhibit's version in use, or a library document's own file. */
export interface SeparateFileSource {
  /** Where the bytes are on the volume. */
  stored_path: string;
  size_bytes: number;
  sha256: string;
  ext: string;
  kind: ExhibitKind;
  exhibit_id: string | null;
  content_item_id: string | null;
}

/** Where a file goes besides the .zip: a portal answer's or a File upload question's slot, by the question's label. */
export interface FileSlot {
  requirement_id: string;
  label: string;
  how: "portal" | "upload";
}

export interface AppendixLine {
  /** The buyer's exhibit's id, or null for TSI's own tied exhibit. */
  required_artifact_id: string | null;
  label: string;
  /** "Attachment C: Cost proposal form", or the label alone when the buyer's name was only a label. */
  title: string;
  /** The name after the label: what a person called it. */
  name: string;
  /** `upload` goes as a separate file; `appendix` goes inside the Word file. */
  place: ExhibitPlace;
  from: ExhibitPlaceView["from"];
  /** Its file, when one is known. */
  file: SeparateFileSource | null;
  /** Its name in the .zip, when it has a file; the same as an earlier line's when they share one. */
  file_name: string | null;
  /** The earlier line's title when another buyer exhibit already sends the same file. */
  same_file_as: string | null;
  /** The questions it answers, for "See Appendix A." */
  requirement_ids: string[];
  slots: FileSlot[];
}

type Artifact = typeof required_artifacts.$inferSelect;

/** The order the RFP first asks for each: its first cited file, then page, then the row's own order. */
function rfpOrder(db: Db, rows: Artifact[]): Artifact[] {
  const refIds = [...new Set(rows.flatMap((a) => a.source_reference_ids))];
  const refs = new Map(
    (refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : []).map((r) => [r.source_reference_id, r] as const),
  );
  const fileIds = [...new Set([...refs.values()].map((r) => r.source_object_id))];
  const fileOrder = new Map(
    (fileIds.length ? db.select({ id: package_items.package_item_id, n: sql<number>`rowid` }).from(package_items).where(inArray(package_items.package_item_id, fileIds)).all() : []).map((f) => [f.id, f.n] as const),
  );
  const rowOrder = new Map(
    (rows.length ? db.select({ id: required_artifacts.required_artifact_id, n: sql<number>`rowid` }).from(required_artifacts).where(inArray(required_artifacts.required_artifact_id, rows.map((a) => a.required_artifact_id))).all() : []).map((r) => [r.id, r.n] as const),
  );
  const BIG = Number.MAX_SAFE_INTEGER;
  const key = (a: Artifact): [number, number, number] => {
    let best: [number, number] = [BIG, BIG];
    for (const id of a.source_reference_ids) {
      const r = refs.get(id);
      if (!r) continue;
      const k: [number, number] = [fileOrder.get(r.source_object_id) ?? BIG, Number(/\d+/.exec(r.locator_value)?.[0] ?? BIG)];
      if (k[0] < best[0] || (k[0] === best[0] && k[1] < best[1])) best = k;
    }
    return [best[0], best[1], rowOrder.get(a.required_artifact_id) ?? BIG];
  };
  const keys = new Map(rows.map((a) => [a.required_artifact_id, key(a)] as const));
  return [...rows].sort((a, b) => {
    const x = keys.get(a.required_artifact_id)!;
    const y = keys.get(b.required_artifact_id)!;
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
}

/** The buyer's exhibits that go out with the bid, in the RFP's order. */
export function bidExhibits(db: Db, rfp_id: string): Artifact[] {
  const rows = db
    .select()
    .from(required_artifacts)
    .where(and(eq(required_artifacts.rfp_id, rfp_id), eq(required_artifacts.kind, "document")))
    .all()
    .filter((a) => !a.merged_into && (a.timing === null || a.timing === "with_bid") && a.name.trim());
  return rfpOrder(db, rows);
}

/** A library document's own file, when it is still there. */
function libraryDocFile(db: Db, content_item_id: string): SeparateFileSource | null {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  const file = (item?.metadata as { file?: StoredFile } | null)?.file;
  if (!item || item.origin !== DOCUMENT_ORIGIN || !file || !/^[a-f0-9]{64}(\.[a-z0-9]{1,8})?$/.test(file.stored)) return null;
  return { stored_path: path.join(LIBRARY_FILE_DIR, file.stored), size_bytes: file.size_bytes, sha256: file.sha256, ext: path.extname(file.name) || path.extname(file.stored), kind: kindOf(file.mime), exhibit_id: null, content_item_id };
}

/** Every file that goes to the buyer apart from the Word response, and every buyer's exhibit, named once. */
export function appendixLines(db: Db, rfp_id: string, opts: { places?: Map<string, Destination> } = {}): AppendixLine[] {
  const buyer = bidExhibits(db, rfp_id);
  const map = opts.places ?? destinations(db, rfp_id);
  const placeOf = exhibitPlaces(db, rfp_id);
  const live = exhibitsOf(db, rfp_id);
  const liveById = new Map(live.map((e) => [e.exhibit_id, e] as const));
  const versions = new Map(
    (live.length ? db.select().from(exhibit_versions).where(inArray(exhibit_versions.version_id, live.map((e) => e.version.version_id))).all() : []).map((v) => [v.exhibit_id, v] as const),
  );
  const fromLibrary = new Map(
    db
      .select({ exhibit_id: rfp_exhibits.exhibit_id, from: rfp_exhibits.from_content_item_id })
      .from(rfp_exhibits)
      .where(and(eq(rfp_exhibits.rfp_id, rfp_id), isNull(rfp_exhibits.taken_off_at)))
      .all()
      .filter((r) => r.from && liveById.has(r.exhibit_id))
      .map((r) => [r.from!, r.exhibit_id] as const),
  );
  const exhibitFile = (id: string): SeparateFileSource | null => {
    const e = liveById.get(id);
    const v = versions.get(id);
    if (!e || !v) return null;
    return { stored_path: v.stored_path, size_bytes: v.size_bytes, sha256: v.sha256, ext: v.ext, kind: e.kind, exhibit_id: id, content_item_id: null };
  };
  // A file chosen or provided for the row; a library document attached on Plan goes out from the copy on Exhibits when there is one, else from the library.
  const fileOf = (a: Artifact): SeparateFileSource | null => {
    if (a.exhibit_id) return exhibitFile(a.exhibit_id);
    if (a.provided && a.content_item_id) {
      const copy = fromLibrary.get(a.content_item_id);
      return copy ? exhibitFile(copy) : libraryDocFile(db, a.content_item_id);
    }
    return null;
  };

  const labelled = buyer.map((a) => ({ a, own: buyerLabel(a.name) }));
  const taken = new Set(labelled.flatMap((l) => (l.own ? [letterOf(l.own.label)].filter((x): x is string => !!x) : [])));
  const next = letters(taken);
  const fix = labelFixer(db, rfp_id);
  const reqLabel = new Map(
    db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.id, fix(r.label) ?? `#${r.ordinal + 1}`] as const),
  );
  const slotsOf = (exhibit_id: string | null): FileSlot[] =>
    (exhibit_id ? (liveById.get(exhibit_id)?.ties ?? []) : []).flatMap((t) => {
      const d = map.get(t.requirement_id)?.value;
      return d === "portal" || d === "upload" ? [{ requirement_id: t.requirement_id, label: reqLabel.get(t.requirement_id) ?? t.label, how: d }] : [];
    });

  const out: AppendixLine[] = [];
  for (const { a, own } of labelled) {
    const label = own?.label ?? `Appendix ${next.next().value}`;
    const name = own ? own.rest : a.name.trim();
    const p = placeOf.get(a.required_artifact_id);
    const file = fileOf(a);
    out.push({
      required_artifact_id: a.required_artifact_id,
      label,
      title: name ? `${label}: ${name}` : label,
      name,
      place: p?.value ?? "upload",
      from: p?.from ?? "suggested",
      file,
      file_name: null,
      same_file_as: null,
      requirement_ids: file?.exhibit_id ? (liveById.get(file.exhibit_id)?.ties.map((t) => t.requirement_id) ?? []) : [],
      slots: slotsOf(file?.exhibit_id ?? null),
    });
  }
  // TSI's own exhibits tied to a question and sent for no buyer exhibit: further letters, in Exhibits order. A picture stays inside the Word document.
  const used = new Set(out.flatMap((l) => (l.file?.exhibit_id ? [l.file.exhibit_id] : [])));
  for (const e of live) {
    if (e.number === null || !e.ties.length || used.has(e.exhibit_id) || e.kind === "image") continue;
    const file = exhibitFile(e.exhibit_id);
    if (!file) continue;
    const label = `Appendix ${next.next().value}`;
    const name = e.name.replace(/\.[a-z0-9]{1,8}$/i, "");
    out.push({ required_artifact_id: null, label, title: `${label}: ${name}`, name, place: "upload", from: "suggested", file, file_name: null, same_file_as: null, requirement_ids: e.ties.map((t) => t.requirement_id), slots: slotsOf(e.exhibit_id) });
  }

  // One file goes in once, under the first name; two names that would still match get " (2)".
  const byFile = new Map<string, AppendixLine>();
  const names = new Set<string>();
  for (const l of out) {
    if (!l.file || l.place !== "upload") continue;
    const key = l.file.exhibit_id ?? `library:${l.file.content_item_id}`;
    const first = byFile.get(key);
    if (first) {
      l.file_name = first.file_name;
      l.same_file_as = first.title;
      continue;
    }
    let name = separateFileName(l.label, l.name, l.file.ext);
    for (let i = 2; names.has(name.toLowerCase()); i++) name = separateFileName(l.label, `${l.name} (${i})`, l.file.ext);
    names.add(name.toLowerCase());
    l.file_name = name;
    byFile.set(key, l);
  }
  return out;
}

/** The lines that go as separate files and have one, once each: what the .zip and the authorization carry. */
export function separateFiles(lines: readonly AppendixLine[]): Array<AppendixLine & { file: SeparateFileSource; file_name: string }> {
  return lines.filter((l): l is AppendixLine & { file: SeparateFileSource; file_name: string } => l.place === "upload" && !!l.file && !!l.file_name && !l.same_file_as);
}

/** "See Appendix A." / "See Appendix A and Attachment C.", or null for none. */
export function seeLabels(labels: readonly string[]): string | null {
  const ls = [...new Set(labels)];
  if (!ls.length) return null;
  if (ls.length === 1) return `See ${ls[0]}.`;
  return `See ${ls.slice(0, -1).join(", ")} and ${ls.at(-1)}.`;
}

/** The labels each requirement refers to, for "See Appendix A." after its answer. */
export function labelsByRequirement(lines: readonly AppendixLine[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of lines) for (const r of l.requirement_ids) out.set(r, [...(out.get(r) ?? []), l.label]);
  return out;
}

/** Where a separate file goes, in a person's words: "In the .zip", "Buyer's portal, 4.2", "Upload for 2.1". */
export function whereItGoes(l: Pick<AppendixLine, "slots">): string {
  if (!l.slots.length) return "In the .zip";
  return l.slots.map((s) => (s.how === "portal" ? `Buyer's portal, ${s.label}` : `Upload for ${s.label}`)).join("; ");
}
