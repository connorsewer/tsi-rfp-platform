import type { Db } from "@/lib/domain/db";
import { latestAuthorization, latestReceipt, packageFiles } from "@/lib/export/submission";
import { linesStopping, rfpOpenWork } from "@/lib/rfp/open-work-lines";

/** One thing that stops the send: what is wrong, in one line, and where a person fixes it. */
export interface SendStop {
  key: string;
  problem: string;
  place: { href: string; words: string } | null;
}

/**
 * S5a (D-481 step 4), and D-481 step 3: the head of the Send page. What stops the send, read from open
 * work's lines, so the page says what the Overview, Today and the drawer say, with the same words and
 * places; whether a person has authorized the send; and whether its receipt is on record. Signet never
 * sends: these only point to the acts.
 */
export function sendPage(db: Db, rfp_id: string, now: Date = new Date()) {
  const { lines } = rfpOpenWork(db, rfp_id, { now });
  const stops: SendStop[] = linesStopping(lines, "send").map((l) => ({ key: l.key, problem: l.words, place: l.place }));
  // Ready to send: nothing stops it (D-481 step 5: worked out here, never on a page).
  return { stops, ready: stops.length === 0, exported: packageFiles(db, rfp_id).length > 0, authorized: !!latestAuthorization(db, rfp_id), received: !!latestReceipt(db, rfp_id) };
}
