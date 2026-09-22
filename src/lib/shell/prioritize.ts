import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";

export interface Prioritizable {
  submission_deadline: string | null;
  blocker: string | null;
  lifecycle_state: string;
}

const STATE_ORDER = new Map<string, number>(RFP_LIFECYCLE_STATE.map((s, i) => [s, i]));

/**
 * Command-center order (WO-app-shell item 5): deadline risk first — submission_deadline
 * ascending with nulls last — then a blocker present, then lifecycle_state in process order.
 */
export function comparePriority(a: Prioritizable, b: Prioritizable): number {
  const da = a.submission_deadline;
  const db = b.submission_deadline;
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  const ba = a.blocker ? 0 : 1;
  const bb = b.blocker ? 0 : 1;
  if (ba !== bb) return ba - bb;
  return (STATE_ORDER.get(a.lifecycle_state) ?? 99) - (STATE_ORDER.get(b.lifecycle_state) ?? 99);
}

export function prioritize<T extends Prioritizable>(rows: readonly T[]): T[] {
  return [...rows].sort(comparePriority);
}
