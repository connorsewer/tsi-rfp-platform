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
  };
}

export const personal = (row: Pick<UploadRow<unknown>, "doc_type">) => row.doc_type === "resume" || row.doc_type === "bio";

export function rowMissing(row: Pick<UploadRow<unknown>, "title" | "doc_type" | "person">): "name" | "person" | null {
  if (!row.title.trim()) return "name";
  if (personal(row) && !row.person.trim()) return "person";
  return null;
}

export const toAdd = <F>(rows: readonly UploadRow<F>[]) => rows.filter((r) => !r.refused && (r.state === "ready" || r.state === "failed"));

/** D-100: the press stays live; pressed early, this line says what is still needed. */
export function pressMissing(rows: readonly UploadRow<unknown>[]): string | null {
  const open = toAdd(rows);
  if (!rows.length) return "Choose a file first.";
  if (!open.length) return rows.some((r) => r.refused) ? "Remove the files the library cannot take, or choose others." : null;
  const needs = open.map(rowMissing);
  if (needs.includes("name")) return open.length === 1 ? "Give it a name." : "Give each file a name.";
  if (needs.includes("person")) return open.length === 1 ? "Say whose it is." : "Say whose each resume or bio is.";
  return null;
}

export function pressLabel(rows: readonly UploadRow<unknown>[]): string {
  const n = toAdd(rows).length;
  return n > 1 ? `Add ${n} documents` : "Add to library";
}

export function pressSaid(added: number, already: number): string {
  const head = added ? (added === 1 ? "Added 1 document to the library as unreviewed." : `Added ${added} documents to the library as unreviewed.`) : "";
  const tail = already ? (already === 1 ? "1 was already in the library." : `${already} were already in the library.`) : "";
  return [head, tail].filter(Boolean).join(" ");
}
