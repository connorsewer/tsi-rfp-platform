/**
 * D-624. Reads again every proposal added on or after a day, with today's rules reader (D-626,
 * `src/lib/library/proposal-read-again.ts`): proposals added before the Word reader fix (D-623) give their answers as
 * the reader finds them now. Answers a person decided stay as they are.
 *
 *   npx tsx scripts/read-proposals-again.ts --since YYYY-MM-DD            dry run: prints what --apply would do, writes nothing
 *   npx tsx scripts/read-proposals-again.ts --since YYYY-MM-DD --apply    reads them again and prints each read's batch
 *   npx tsx scripts/read-proposals-again.ts --undo <batch_id>             takes one read back, as From RFPs' Undo does
 *
 * A live data change: a super admin runs it over railway ssh, the dry run first. A file the AI reader read is named with
 * what its first read cost and is not read: read it again from Add a submitted proposal. No model calls.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import type { Principal } from "@/lib/actions/principal";
import { openAppDb } from "@/lib/domain/db";
import { undoCandidateBatch } from "@/lib/library/inbox-decide";
import { readAgainSince } from "@/lib/library/proposal-read-again";

const ACTOR = "script.read-proposals-again";

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const args = process.argv.slice(2);
  const at = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const undo = at("--undo");
  if (undo) {
    const principal: Principal = { person_id: ACTOR, actor_id: ACTOR, role: "super_admin", via: "button", correlation_id: `undo-${undo}` };
    console.log(undoCandidateBatch(db, principal, { batch_id: undo }).message);
    return;
  }
  const since = at("--since");
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    console.error("Usage: npx tsx scripts/read-proposals-again.ts --since YYYY-MM-DD [--apply], or --undo <batch_id>");
    process.exit(2);
  }
  const apply = args.includes("--apply");
  const rows = await readAgainSince(db, since, { apply, actor_id: ACTOR });
  if (!rows.length) return console.log(`No proposals were added on or after ${since}.`);
  console.log(apply ? `Read ${rows.length} proposals again:` : `Dry run. Nothing was written. ${rows.length} proposals were added on or after ${since}:`);
  for (const r of rows) console.log(`- ${r.bid} (${r.file}): ${r.skipped ? `not read, ${r.skipped}.` : r.line}${r.batch_id ? ` Undo: --undo ${r.batch_id}` : ""}`);
}

void main();
