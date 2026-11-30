import { APP_SOURCE } from "./terms";

/**
 * D-579. Where a value comes from is a record, never a gate (D-545): a value saves without it, and is marked
 * "No source" until someone adds one. One rule, here, for every reader (the table, the panel, the filter).
 *
 * A registry row has no source when its value was set in the app (an app row, or a KB row whose value was
 * changed in the app, `set_in_app.value`) and its note is empty. A row the KB file wrote has the file as its
 * source, so it is never marked. A company's own value (D-547) has no source when its reason is empty.
 */
export function hasNoSource(row: { source: string; note: string | null; set_in_app?: Record<string, unknown> | null }): boolean {
  const setHere = row.source === APP_SOURCE || !!row.set_in_app?.value;
  return setHere && !row.note?.trim();
}

export const companyValueHasNoSource = (v: { reason: string | null }): boolean => !v.reason?.trim();

/** The filter's value for facts that need a source; a separate test from Proof, since a Verified fact may still need one. */
export const NEEDS_SOURCE = "source";

/** The quiet mark on a value with no source. */
export const NO_SOURCE = "No source";
