/**
 * `npx tsx scripts/import-proposals.ts "<unzipped proposals folder>"`
 *
 * D-152. Reads every shipped Word response in the download (scripts/prep-proposals.ts shows the
 * split without a database) and writes each piece to `shipped_answers`, matched to the CRM's record
 * of its bid and to the Library entry it repeats or rewords. It never changes a Library entry: the
 * matches become evidence ("sent in 6 bids, 2 won") and Inbox candidates for a person to decide.
 * No model calls. Safe to rerun.
 *
 * On the live site this is a data change: Connor runs it (`railway ssh -- npx tsx scripts/...`).
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { openDb } from "@/lib/domain/db";
import { importShipped } from "@/lib/library/shipped";
import { readProposalFolder } from "@/lib/retrieve/import/proposals";

async function main() {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: npx tsx scripts/import-proposals.ts "<folder>"');
    process.exit(2);
  }
  const { pieces, report } = await readProposalFolder(root);
  console.log(`${report.word_responses} Word responses, ${report.bids} bids, ${pieces.length} pieces (${report.older_versions_dropped} older versions dropped).`);
  if (report.unreadable.length) console.log(`Couldn't read:\n  ${report.unreadable.join("\n  ")}`);
  const undated = new Set(report.undated_bids);
  const dated = pieces.filter((p) => !undated.has(p.bid_key));
  if (undated.size) console.log(`Left out, no date: ${[...undated].join(", ")}`);
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const r = importShipped(
    db,
    dated.map((p) => ({ ...p, entity: p.entity, line_of_business: p.line_of_business })),
  );
  console.log(`\n${r.added} added, ${r.updated} updated. ${r.bids_matched} of ${r.bids} bids matched to a CRM record.`);
  console.log(`Against the Library: ${r.by_match.same} repeat an entry, ${r.by_match.newer} reword one after it was written (${r.entries_with_newer} entries), ${r.by_match.older} reword one before, ${r.by_match.new} match none.`);
}

main();
