import type { Db } from "@/lib/domain/db";
import { libraryListFingerprint } from "./fingerprint";
import { bidsByEntry, RESPONSIVE_FROZEN_ON } from "./shipped";
import type { SentSince } from "./used-count";

export { usedOf, usedWords, type SentSince, type Used } from "./used-count";

type Bids = ReturnType<typeof bidsByEntry>;

/** D-256 (`used-count.ts`): the bids each entry went out in after Responsive stopped counting. */
export function sentSince(db: Db, bids: Bids = bidsByEntry(db)): Map<string, SentSince> {
  const out = new Map<string, SentSince>();
  for (const [item, per] of bids) {
    const after = [...per.values()].map((b) => b.at).filter((at) => at > RESPONSIVE_FROZEN_ON);
    if (after.length) out.set(item, { bids: after.length, last: after.sort().at(-1)! });
  }
  return out;
}

/** One read per database, kept until anything is written (the Library list's fingerprint). */
const cached = new WeakMap<Db, { fingerprint: string; bids: Bids; sent: Map<string, SentSince> }>();

function read(db: Db) {
  const fingerprint = libraryListFingerprint(db);
  const hit = cached.get(db);
  if (hit && hit.fingerprint === fingerprint) return hit;
  const bids = bidsByEntry(db);
  const fresh = { fingerprint, bids, sent: sentSince(db, bids) };
  cached.set(db, fresh);
  return fresh;
}

/** `sentSince`, reused across reads until the next write. */
export const sentSinceCached = (db: Db): Map<string, SentSince> => read(db).sent;

/** `bidsByEntry`, reused across reads until the next write: the Library's Bid filter reads it (D-616). */
export const bidsByEntryCached = (db: Db): Bids => read(db).bids;
