import type Database from "better-sqlite3";
import { emailKey } from "./email";

export interface EmailTwins {
  /** People rows with an address. */
  people: number;
  /** Addresses that two or more People rows share once case and spaces are set aside. */
  shared: number;
  /** Of those, how many SQLite's old lower(trim()) or lower() did not already treat as one. */
  newlyShared: number;
  /** Shared addresses where two or more of the rows can sign in. */
  sharedBySignIns: number;
}

/**
 * A read-only count before addresses are compared by `emailKey`: whether any two People rows, or two
 * sign-ins, now read as one address. Counts only; never an address or a name.
 */
export function countEmailTwins(db: Database.Database): EmailTwins {
  const rows = db
    .prepare("SELECT p.email AS email, a.person_id IS NOT NULL AS signs_in FROM people p LEFT JOIN accounts a ON a.person_id = p.person_id WHERE p.email IS NOT NULL AND trim(p.email) <> ''")
    .all() as { email: string; signs_in: number }[];
  const groups = new Map<string, { email: string; signs_in: number }[]>();
  for (const r of rows) groups.set(emailKey(r.email), [...(groups.get(emailKey(r.email)) ?? []), r]);
  // SQLite's lower() changes only A to Z.
  const oldKey = (s: string) => s.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  let shared = 0;
  let newlyShared = 0;
  let sharedBySignIns = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    shared++;
    if (new Set(g.map((r) => oldKey(r.email))).size > 1) newlyShared++;
    if (g.filter((r) => r.signs_in).length > 1) sharedBySignIns++;
  }
  return { people: rows.length, shared, newlyShared, sharedBySignIns };
}
