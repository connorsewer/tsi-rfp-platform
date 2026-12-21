import { classifyDocument, type DocType, type Entity } from "@/lib/retrieve/import/document-classify";
import { uploadProblem } from "./upload-types";

/** D-639. Add a document's rows: one per file, filled from its name, corrected by a person, added by one press. Client-safe. */

export const FILES_PER_PRESS = 20;

export type RowState = "ready" | "adding" | "added" | "already" | "failed";

export interface UploadRow<F = File> {
  key: string;
  file: F;
  title: string;
  doc_type: DocType;
  entity: Entity;
  valid_through: string;
  person: string;
  read: { valid_through: string | null };
  state: RowState;
  said: string | null;
  id: string | null;
  refused: boolean;
  /** The file's sha-256, once read; two rows with the same bytes add once. */
  sha: string | null;
}

export function rowFor<F extends { name: string; size: number }>(file: F, key: string, opts: { person?: string; replaces?: { doc_type: DocType; entity: Entity } } = {}): UploadRow<F> {
  const read = classifyDocument(file.name);
  const doc_type: DocType = opts.person ? (read.doc_type === "bio" ? "bio" : "resume") : opts.replaces ? opts.replaces.doc_type : read.doc_type === "sme_list" ? "document" : read.doc_type;
  const problem = uploadProblem(file.name, file.size);
  return {
    key,
    file,
    title: read.title,
    doc_type,
    entity: opts.replaces?.entity ?? read.entity,
    valid_through: read.valid_through ?? "",
    person: opts.person ?? read.person ?? "",
    read: { valid_through: read.valid_through },
    state: problem ? "failed" : "ready",
    said: problem,
    id: null,
    refused: !!problem,
    sha: null,
  };
}

export const personal = (row: Pick<UploadRow<unknown>, "doc_type">) => row.doc_type === "resume" || row.doc_type === "bio";

export function rowMissing(row: Pick<UploadRow<unknown>, "title" | "doc_type" | "person">): "name" | "person" | null {
  if (!row.title.trim()) return "name";
  if (personal(row) && !row.person.trim()) return "person";
  return null;
}

export const sameFileSaid = (name: string) => `Same file as “${name}” above.`;

/** Rows whose bytes an earlier row already holds, each with that row's file name: only the first is added. */
export function repeats(rows: readonly UploadRow<unknown>[]): Map<string, string> {
  const seen = new Map<string, string>();
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!r.sha || r.refused) continue;
    const first = seen.get(r.sha);
    if (first !== undefined) out.set(r.key, first);
    else seen.set(r.sha, (r.file as { name?: string }).name ?? "");
  }
  return out;
}

export function toAdd<F>(rows: readonly UploadRow<F>[]): UploadRow<F>[] {
  const same = repeats(rows);
  return rows.filter((r) => !r.refused && !same.has(r.key) && (r.state === "ready" || r.state === "failed"));
}

/** D-100: the press stays live; pressed early, this line says what is still needed. */
export function pressMissing(rows: readonly UploadRow<unknown>[]): string | null {
  const open = toAdd(rows);
  if (!rows.length) return "Choose a file first.";
  if (!open.length) return rows.some((r) => r.refused) ? "Remove the files the library cannot take, or choose others." : repeats(rows).size ? "Remove the repeated file, or choose another." : null;
  const needs = open.map(rowMissing);
  if (needs.includes("name")) return open.length === 1 ? "Give it a name." : "Give each file a name.";
  if (needs.includes("person")) return open.length === 1 ? "Say whose it is." : "Say whose each resume or bio is.";
  return null;
}

export function pressLabel(rows: readonly UploadRow<unknown>[]): string {
  const n = toAdd(rows).length;
  return n > 1 ? `Add ${n} documents` : "Add to library";
}

const docs = (n: number) => (n === 1 ? "1 document" : `${n} documents`);

/** What one press did, counted honestly: added, already there, and not added. */
export function pressSaid(added: number, already: number, failed = 0, toPeople = 0): string {
  return [
    added ? `Added ${docs(added)}${toPeople && toPeople < added ? ` (${toPeople} to People)` : ""}.` : "",
    already ? `${already} ${already === 1 ? "was" : "were"} already in the library.` : "",
    failed ? `${failed} could not be added.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Closed while adding: the files not started yet are not sent. */
export const stoppedSaid = (added: number, total: number) => `Added ${added} of ${total} documents. The rest were not added.`;

/** More files chosen than one press takes. */
export const limitSaid = (taken: number, more: number) =>
  taken ? `${taken} ${taken === 1 ? "file" : "files"} added to the list. ${more} more ${more === 1 ? "was not. Add it" : "were not. Add them"} in another press.` : `The list holds ${FILES_PER_PRESS} files. Add the rest in another press.`;
