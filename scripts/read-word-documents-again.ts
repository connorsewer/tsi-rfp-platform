/**
 * D-638. Reads every Word document in the library again, so one added before D-638 keeps its table
 * rows (a label holding a "|" no longer drops its row) and each bullet and paragraph in a cell on its
 * own line. Words a person edited in the app stay. New text on an approved entry goes back to review.
 *
 *   npx tsx scripts/read-word-documents-again.ts            dry run: prints what --apply would do, writes nothing
 *   npx tsx scripts/read-word-documents-again.ts --apply    writes it
 *
 * A live data change: a super admin runs it over railway ssh, the dry run first. No model calls.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { openAppDb } from "@/lib/domain/db";
import { readWordDocumentsAgain } from "@/lib/library/word-documents-again";

async function main() {
  const apply = process.argv.includes("--apply");
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const lines = await readWordDocumentsAgain(db, { apply });
  const changed = lines.filter((l) => l.outcome === "changed");
  const out = [`# Word documents read again ${apply ? "(applied)" : "(dry run: nothing written)"}`, ""];
  out.push(`${lines.length} Word documents in the library. ${changed.length} ${apply ? "now read" : "would read"} with their table rows and bullets kept.`, "");
  for (const l of lines) out.push(`- ${l.title} (${l.id}): ${l.outcome === "changed" ? (apply ? "read again" : "would be read again") : l.outcome === "same" ? "already right" : l.outcome === "edited" ? "kept: a person edited its words" : "no readable file"}${l.back_to_review ? ", back to review (it was approved)" : ""}`);
  console.log(out.join("\n"));
}

void main();
