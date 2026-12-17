import type { Reversal, Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { takeOutAdded } from "./unadd";

/**
 * D-639. The way back for a document added in the app (Add a document, alone or several at once, or Ask's card): it
 * leaves the Library while nothing has built on it (`takeOutAdded`). An add that replaced another copy stays, since
 * that copy was retired by it. The stored file stays on disk: it is named by its hash, so adding it again reuses it.
 * One press of several files shares one batch id (`upload_batch`), which the page's Undo takes back at once.
 */

export type Meta = { source?: unknown; replaces?: unknown; upload_batch?: unknown; title?: unknown; file_name?: unknown };
export const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Meta;

export const DOCUMENT_UPLOAD = "document_upload";

/** A batch id the page minted for one press: a UUID, so nothing else can pass for one. */
export const UPLOAD_BATCH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uploaded = (e: WorkflowEventRow) => meta(e).source === DOCUMENT_UPLOAD;

export const unaddDocument: Reverser = (db, e, by): Reversal => {
  if (typeof meta(e).replaces === "string") return { ok: false, why: `“${String(meta(e).title ?? meta(e).file_name ?? "That document")}” stays: it replaced another copy.` };
  return takeOutAdded(db, e, by, (title) => `Undo took "${title}" back out of the library.`);
};
unaddDocument.takes = uploaded;

