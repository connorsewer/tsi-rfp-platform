import { FACET_KEYS, QUEUES, SORTS } from "./facets";

/**
 * D-264. What a saved Library view keeps, pure so the Library's client and the server read it alike:
 * the Library's own URL params, cleaned to the ones a view may carry.
 */

/** The Library params a view keeps: the facets, the queue, the sort and "show retired". */
const KEPT = [...FACET_KEYS, "queue", "sort", "all"] as const;

export interface SavedView {
  id: string;
  name: string;
  /** The Library's URL params, as strings: `{ cleanup: "facts", lob: "ARM" }`. */
  params: Record<string, string>;
  assigneeId: string | null;
  assigneeName: string | null;
  createdBy: string;
  createdByName: string;
}

/** Only the params a view keeps, each a valid value, so a stored view can't carry anything else into the URL. */
export function cleanParams(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const k of KEPT) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v !== "string" || !v.trim() || v.length > 2000) continue;
    if (k === "queue" && !(QUEUES as readonly string[]).includes(v)) continue;
    if (k === "sort" && !(SORTS as readonly string[]).includes(v)) continue;
    if (k === "all" && v !== "1") continue;
    out[k] = v.trim();
  }
  return out;
}

/** Whether the Library is showing exactly this view's params. */
export function sameParams(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}
