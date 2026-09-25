/**
 * AI plan 3.5: intake drafts the RFP. What a notice says plainly about itself, read without a
 * model: its solicitation number and its due date. Each is a suggestion on the convert form,
 * shown with the words it came from, and nothing is created until a person presses Create.
 * Extraction later reads the package and replaces the day with the deadline's exact time.
 * Pure, so the tests read it directly.
 */

export interface IntakePrefill {
  solicitation_number: string | null;
  /** A bare day, "2026-10-14", as the RFP stores a deadline with no time (the Zoho import does the same). */
  due: string | null;
  /** The words the day was read from, for the form's help line. */
  due_said: string | null;
}

// "RFP 26-26", "RFP No. 1190", "Solicitation #2026-044", "Bid number: ITB-7731". The number needs a digit.
const SOLICITATION = /\b(?:rfp|rfq|rfi|ifb|itb|itn|rfx|bid|tender|solicitation)\s*(?:no\.?|number|num\.?|#)?\s*[:#]?\s*([a-z]{0,4}-?\d[\w./-]{0,24})/i;

/** The solicitation number a notice names, without its leading type word. */
export function solicitationFrom(text: string): string | null {
  const m = SOLICITATION.exec(text);
  if (!m) return null;
  const n = m[1].replace(/[.,;:)]+$/, "");
  return /\d/.test(n) && n.length >= 2 ? n : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const CUE = "(?:due|deadline|closing(?: date)?|closes|close[sd]? on|no later than|submit(?:ted)? by|submissions?(?: are)? due|responses?(?: are)? due|proposals?(?: are)? due)";
/** A cue, then up to 40 characters that aren't a sentence end, then a date. */
const DATES = [
  { re: new RegExp(`${CUE}[^.!?\\n]{0,40}?\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "i"), read: (m: RegExpExecArray) => ({ month: m[1], day: m[2], year: m[3] }) },
  { re: new RegExp(`${CUE}[^.!?\\n]{0,40}?\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+(\\d{4}))?`, "i"), read: (m: RegExpExecArray) => ({ month: m[2], day: m[1], year: m[3] }) },
  { re: new RegExp(`${CUE}[^.!?\\n]{0,40}?\\b(\\d{4})-(\\d{2})-(\\d{2})\\b`, "i"), read: (m: RegExpExecArray) => ({ month: m[2], day: m[3], year: m[1] }) },
  { re: new RegExp(`${CUE}[^.!?\\n]{0,40}?\\b(\\d{1,2})/(\\d{1,2})/(\\d{2}|\\d{4})\\b`, "i"), read: (m: RegExpExecArray) => ({ month: m[1], day: m[2], year: m[3] }) },
];

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The due day a notice names beside a word like "due", "deadline" or "closing", on or after
 * the day it arrived. A day with no year takes the next one on or after arrival. Numeric days
 * read month first, as US notices write them.
 */
export function dueFrom(text: string, received: Date): { day: string; said: string } | null {
  const arrived = `${received.getUTCFullYear()}-${pad(received.getUTCMonth() + 1)}-${pad(received.getUTCDate())}`;
  let best: { day: string; said: string; at: number } | null = null;
  for (const { re, read } of DATES) {
    const m = re.exec(text);
    if (!m) continue;
    const parts = read(m);
    const month = /^\d+$/.test(parts.month) ? Number(parts.month) : MONTHS.indexOf(parts.month.slice(0, 3).toLowerCase()) + 1;
    const day = Number(parts.day);
    let year = parts.year ? Number(parts.year.length === 2 ? `20${parts.year}` : parts.year) : received.getUTCFullYear();
    const iso = (y: number) => `${y}-${pad(month)}-${pad(day)}`;
    if (!parts.year && iso(year) < arrived) year += 1;
    const real = new Date(Date.UTC(year, month - 1, day));
    if (month < 1 || month > 12 || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) continue;
    if (iso(year) < arrived) continue;
    // The earliest mention in the text wins: a notice names its own deadline before later dates.
    if (!best || m.index < best.at) best = { day: iso(year), said: m[0].trim(), at: m.index };
  }
  return best ? { day: best.day, said: best.said } : null;
}

export function intakePrefill(text: string, received: Date): IntakePrefill {
  const due = dueFrom(text, received);
  return { solicitation_number: solicitationFrom(text), due: due?.day ?? null, due_said: due?.said ?? null };
}
