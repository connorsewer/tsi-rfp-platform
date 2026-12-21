import type { Reversal, Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { takeOutAdded } from "./unadd";

/** D-639. A document a press of Add a document added leaves the Library while nothing built on it; its file stays, named by its hash. */

export type Meta = { source?: unknown; replaces?: unknown; upload_batch?: unknown; title?: unknown; file_name?: unknown };
export const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Meta;

export const DOCUMENT_UPLOAD = "document_upload";

export const UPLOAD_BATCH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uploaded = (e: WorkflowEventRow) => meta(e).source === DOCUMENT_UPLOAD && typeof meta(e).upload_batch === "string";

export const unaddDocument: Reverser = (db, e, by): Reversal => {
  if (typeof meta(e).replaces === "string") return { ok: false, why: `“${String(meta(e).title ?? meta(e).file_name ?? "That document")}” stays: it replaced another copy.` };
  return takeOutAdded(db, e, by, (title) => `Undo took "${title}" back out of the library.`);
};
unaddDocument.takes = uploaded;

