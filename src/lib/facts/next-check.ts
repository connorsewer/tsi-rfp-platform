import { monthDayYear } from "@/lib/format/date";
import { instantMs } from "@/lib/time/zone";
import type { Stewardship } from "./stewardship";

/**
 * D-534, D-576. A fact's next check in words, for the Facts table, its phone line and the fact's panel:
 * "Never" for a fact on Never that a person checked once; "Due now" or "Due since Oct 3, 2026" only while
 * it is due (it has an expert to do it); a dash for a fact nobody keeps and nobody has checked; else the day.
 */
export function nextCheckWords(s: Pick<Stewardship, "due_at" | "state" | "review_every_days" | "checked_at">, zone: string, now = Date.now()): string {
  if (noNextCheck(s)) return "Never";
  if (!s.due_at) return s.state === "due" ? "Due now" : "—";
  return instantMs(s.due_at) <= now ? `Due since ${monthDayYear(s.due_at, zone)}` : monthDayYear(s.due_at, zone);
}

/**
 * D-576, D-640. A fact with no next check: on Never, checked once, and with no day it runs out (a valid-through day
 * gives it a due day whatever its cycle). The one reading for the table, its sort, its phone line and the panel.
 */
export const noNextCheck = (s: Pick<Stewardship, "due_at" | "review_every_days" | "checked_at">): boolean => s.review_every_days === null && !!s.checked_at && !s.due_at;

/** D-640. The name of a fact's last day, as documents name theirs. */
export const VALID_THROUGH = "Valid through";
