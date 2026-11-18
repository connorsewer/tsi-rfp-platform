import { count, plural } from "@/lib/format/count";
import { isOverdue, type SmeRow } from "./sme-rows";

/**
 * D-527: the Sign-off page's By person view. One group per expert (a person or a department on
 * People), with what they were asked and how much is answered. A question asked of two experts is
 * two asks, one under each, so the groups always add up to the page line. Withdrawn asks are left
 * out. Pure, with no database import, so the client list and Ask's view read the same groups.
 */

export interface ExpertGroup {
  /** The expert's person id; null for asks with no expert yet. */
  id: string | null;
  name: string;
  department: string | null;
  asks: number;
  answered: number;
  late: number;
  rows: SmeRow[];
}

export const NO_EXPERT = "No expert yet";

export const isAnswered = (r: Pick<SmeRow, "status" | "answer">) => r.status === "answered" || !!r.answer;

/**
 * The groups in the order Sarah chases them: anyone with a late ask, then the most still open, then
 * by name. Asks with no expert yet come last. `live` is `asksLive` for the RFP (D-332).
 */
export function groupByExpert(rows: SmeRow[], now: Date, live = true): ExpertGroup[] {
  const groups = new Map<string, ExpertGroup>();
  for (const r of rows) {
    if (r.status === "withdrawn") continue;
    const key = r.person?.id ?? "";
    const g = groups.get(key) ?? { id: r.person?.id ?? null, name: r.person?.name ?? NO_EXPERT, department: r.person?.department ?? null, asks: 0, answered: 0, late: 0, rows: [] };
    g.asks += 1;
    if (isAnswered(r)) g.answered += 1;
    if (isOverdue(r, now, live)) g.late += 1;
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.id === null) - Number(b.id === null) ||
      Number(b.late > 0) - Number(a.late > 0) ||
      b.asks - b.answered - (a.asks - a.answered) ||
      a.name.localeCompare(b.name),
  );
}

/** The page line: "6 asks to 3 people. 1 answered." Asks with no expert yet count as asks, not people. */
export function askLine(groups: ExpertGroup[]): string {
  if (groups.length === 0) return "";
  const asks = groups.reduce((s, g) => s + g.asks, 0);
  const answered = groups.reduce((s, g) => s + g.answered, 0);
  const people = groups.filter((g) => g.id !== null).length;
  return `${count(asks, "ask")} to ${people} ${plural(people, "person", "people")}. ${answered} answered.`;
}
