/**
 * `npx tsx scripts/import-library-docs.ts "<synced SharePoint folder>"`
 *
 * Files every document in the folder onto the library's shelves (docs/LIBRARY-IMPORT.md):
 * certifications, insurance and tax, people, templates. Reads the SME list if the folder has
 * one. No model calls. Safe to rerun: it updates in place and never undoes a person's review.
 *
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { openAppDb } from "@/lib/domain/db";
import { SHELF_LABELS, SHELVES } from "@/lib/library/shelves";
import { importDocuments } from "@/lib/retrieve/import/documents";

function list(title: string, rows: string[], max = 25) {
  if (!rows.length) return;
  console.log(`\n${title} (${rows.length})`);
  for (const r of rows.slice(0, max)) console.log(`  ${r}`);
  if (rows.length > max) console.log(`  ... and ${rows.length - max} more`);
}

async function main() {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: npx tsx scripts/import-library-docs.ts "<folder>"');
    process.exit(2);
  }
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const r = await importDocuments(db, { root, onProgress: (m) => console.log(m) });

  console.log(`\n${r.files_seen} files in ${r.root}: ${r.added} added, ${r.updated} updated.`);
  for (const s of SHELVES) if (r.by_shelf[s]) console.log(`  ${SHELF_LABELS[s].padEnd(20)} ${r.by_shelf[s]}`);
  if (r.archived) console.log(`  ${"(in Archive)".padEnd(20)} ${r.archived}`);

  list("Past the expiry date in the filename, marked stale", r.expired);
  list("Dated two or more years back and not in Archive", r.looks_old);
  list("Older versions, marked superseded", r.superseded.map((s) => `${s.file}  ->  ${s.by}`));
  list("No searchable text (probably scans)", r.no_text);
  list("Couldn't read", r.unreadable.map((u) => `${u.file}: ${u.reason}`));
  list("Same file twice, kept once", r.duplicates.map((d) => `${d.file}  =  ${d.same_as}`));
  list("Imported before but not in the folder now (left as they are)", r.missing);
  for (const s of r.sme_lists) {
    console.log(`\nSME list ${s.file}: ${s.people_added} people added, ${s.owners_added} owner assignments added${s.owners_ended ? `, ${s.owners_ended} ended for people marked leaving` : ""}.`);
    list("SME list notes", s.warnings, 40);
  }
  list("Skipped system files", r.skipped, 5);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
