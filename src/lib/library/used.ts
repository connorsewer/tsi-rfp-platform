import type { Db } from "@/lib/domain/db";
import { libraryListFingerprint } from "./fingerprint";
import { bidsByEntry, RESPONSIVE_FROZEN_ON } from "./shipped";
import type { SentSince } from "./used-count";

export { usedOf, usedWords, type SentSince, type Used } from "./used-count";

/** D-256 (`used-count.ts`): the bids each entry went out in after Responsive stopped counting. */
export function sentSince(db: Db): Map<string, SentSince> {
  const out = new Map<string, SentSince>();
  for (const [item, bids] of bidsByEntry(db)) {
    const after = [...bids.values()].map((b) => b.at).filter((at) => at > RESPONSIVE_FROZEN_ON);
    if (after.length) out.set(item, { bids: after.length, last: after.sort().at(-1)! });
  }
  return out;
}

/** One map per database, kept until anything is written (the Library list's fingerprint). */
const cached = new WeakMap<Db, { fingerprint: string; map: Map<string, SentSince> }>();

/** `sentSince`, reused across reads until the next write. */
export function sentSinceCached(db: Db): Map<string, SentSince> {
  const fingerprint = libraryListFingerprint(db);
  const hit = cached.get(db);
  if (hit && hit.fingerprint === fingerprint) return hit.map;
  const map = sentSince(db);
  cached.set(db, { fingerprint, map });
  return map;
}
