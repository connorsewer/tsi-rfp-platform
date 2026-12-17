import { classifyDocument, type DocType, type Entity } from "@/lib/retrieve/import/document-classify";
import { uploadProblem } from "./upload-types";

/**
 * D-639. The rows of Add a document: one per file chosen, filled from what its name says, each corrected by a person
 * before one press adds them all. Pure and client-safe; the dialog draws them and the server checks each file again.
 */

/** Files one press adds at most. Each still goes up as its own call, so each keeps the 40 MB limit. */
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
  /** What the name said, so a field can say it came from the name. */
  read: { valid_through: string | null };
  state: RowState;
  /** The result in one line: what the file was added as, or why it was not. */
  said: string | null;
  /** The entry it is now, or the copy already there. */
  id: string | null;
  /** The type or size the library refuses: no press can add this file, so it is only removed. */
  refused: boolean;
}

/** One row for a file just chosen. With `person`, it is a resume or bio for that person; with `replaces`, a newer copy of that document. */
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

/** What a row still needs before it can be added, or null. */
export function rowMissing(row: Pick<UploadRow<unknown>, "title" | "doc_type" | "person">): "name" | "person" | null {
  if (!row.title.trim()) return "name";
  if (personal(row) && !row.person.trim()) return "person";
  return null;
}

/** The rows a press adds: not added yet, and not refused for type or size. */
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

/** "Add to library", or "Add 3 documents" when the press adds several. */
export function pressLabel(rows: readonly UploadRow<unknown>[]): string {
  const n = toAdd(rows).length;
  return n > 1 ? `Add ${n} documents` : "Add to library";
}

/** The line a finished press leaves, for its Undo toast. */
export function pressSaid(added: number, already: number): string {
  const head = added ? (added === 1 ? "Added 1 document to the library as unreviewed." : `Added ${added} documents to the library as unreviewed.`) : "";
  const tail = already ? (already === 1 ? "1 was already in the library." : `${already} were already in the library.`) : "";
  return [head, tail].filter(Boolean).join(" ");
}
