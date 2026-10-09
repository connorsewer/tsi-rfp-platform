/**
 * `npx tsx scripts/verify-events.ts` (on the live site: `railway ssh -- npx tsx scripts/verify-events.ts`)
 *
 * G-10a. Walks the whole event chain in the database DATABASE_PATH names and says whether it holds.
 * Prints the newest event's sequence and hash: keep that somewhere outside the site (the weekly
 * check also writes it to the log), and a later run can show nothing before it was rewritten.
 * Read-only apart from the one-time hash fill that opening the database does for old rows.
 * Exits 1 when the chain is broken.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import { openDb } from "@/lib/domain/db";
import { verifyChain } from "@/lib/domain/event-chain";

const r = verifyChain(openDb());
if (r.ok) {
  console.log(`The event record holds: ${r.checked} events checked.`);
  if (r.head) console.log(`Newest: event ${r.head.sequence}, hash ${r.head.hash}`);
} else {
  console.log(`The event record is broken at event ${r.broken?.sequence}: ${r.broken?.problem}`);
  console.log(`${r.checked} events before it checked out.`);
  process.exitCode = 1;
}
