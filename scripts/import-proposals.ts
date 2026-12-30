/**
 * `npx tsx scripts/import-proposals.ts "<unzipped proposals folder>"`
 * `npx tsx scripts/import-proposals.ts pieces.jsonl`
 *
 * D-152. Reads every shipped Word response in the download (scripts/prep-proposals.ts shows the
 * split without a database) and writes each piece to `shipped_answers`, matched to the CRM's record
 * of its bid and to the Library entry it repeats or rewords. It never changes a Library entry: the
 * matches become evidence ("sent in 6 bids, 2 won") and Inbox candidates for a person to decide.
 * No model calls. Safe to rerun.
 *
 * The live site never holds the download (about 1.4 GB). Run `scripts/prep-proposals.ts` where the
 * files are, upload its pieces.jsonl (a few MB of text), and import that. On the live site this is a
 * data change: Connor runs it (`railway ssh -- npx tsx scripts/...`).
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { readFileSync } from "node:fs";
import { openAppDb } from "@/lib/domain/db";
import { importShipped } from "@/lib/library/shipped";
import { readProposalFolder, type FolderPiece } from "@/lib/retrieve/import/proposals";

async function main() {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: npx tsx scripts/import-proposals.ts "<folder>"');
    process.exit(2);
  }
  let dated: FolderPiece[];
  if (root.endsWith(".jsonl")) {
    const lines = readFileSync(root, "utf8").split("\n").filter((l) => l.trim());
    dated = lines.map((l) => JSON.parse(l) as FolderPiece).filter((p) => p.shipped_on);
    console.log(`${lines.length} pieces read from ${root}${dated.length < lines.length ? `, ${lines.length - dated.length} without a date left out` : ""}.`);
  } else {
    const { pieces, report } = await readProposalFolder(root);
    console.log(`${report.word_responses} Word responses, ${report.bids} bids, ${pieces.length} pieces (${report.older_versions_dropped} older versions dropped).`);
    if (report.unreadable.length) console.log(`Couldn't read:\n  ${report.unreadable.join("\n  ")}`);
    const undated = new Set(report.undated_bids);
    dated = pieces.filter((p) => !undated.has(p.bid_key));
    if (undated.size) console.log(`Left out, no date: ${[...undated].join(", ")}`);
  }
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const r = importShipped(db, dated);
  console.log(`\n${r.added} added, ${r.updated} updated. ${r.bids_matched} of ${r.bids} bids matched to a CRM record.`);
  console.log(`Against the Library: ${r.by_match.same} repeat an entry, ${r.by_match.newer} reword one after it was written (${r.entries_with_newer} entries), ${r.by_match.older} reword one before, ${r.by_match.new} match none.`);
}

main();
