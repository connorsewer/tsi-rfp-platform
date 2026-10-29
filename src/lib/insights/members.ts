import { lateWords } from "@/lib/rfp/deadline-state";
/**
 * Insights › what a bar counts (D-327 part c). The rollups push each record they count into a
 * Members map under the bar's key, in the same loop that counts it, so the panel's list and the
 * bar's number can never disagree. With no map passed, nothing is kept.
 */

export interface Member {
  /** null for work not tied to an RFP. */
  rfp_id: string | null;
  /** What the bar is about for this record, in words: "Won · confirmed Sep 12", "Expert question · Ana Diaz · 4 days". */
  note: string;
  /** Orders the list: larger first. */
  weight?: number;
}

export type Members = Map<string, Member[]>;

export function keep(m: Members | undefined, key: string, row: Member): void {
  if (!m) return;
  const list = m.get(key);
  if (list) list.push(row);
  else m.set(key, [row]);
}

/** "Q3 2026" as the URL says it: "2026-Q3". */
export const quarterKey = (label: string) => label.replace(/^Q(\d) (\d{4})$/, "$2-Q$1");

/** "Late 6 days" (D-288's word, as the RFP header's chip says it), "Today", "In 3 days". */
export const dueWords = (days: number) => (days < 0 ? lateWords(days) : days === 0 ? "Today" : `In ${days} ${days === 1 ? "day" : "days"}`);
