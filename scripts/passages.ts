/**
 * Prints the passages the app cuts a file into, and the coverage count (parsing step 1).
 *   npx tsx scripts/passages.ts <file> [--json]
 * Offline only: reads the file, writes nothing.
 */
import { readerFor } from "@/lib/ingest/passages/readers";

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) throw new Error("usage: npx tsx scripts/passages.ts <file> [--json]");
  const read = await readerFor(file).read(file);
  if (flag === "--json") {
    process.stdout.write(JSON.stringify(read, null, 2) + "\n");
    return;
  }
  for (const p of read.passages) {
    const tag = `${p.locator}${p.page_end ? `-${p.page_end}` : ""} ${p.shape}${p.label ? ` [${p.label}]` : ""}${p.style.lead ? ` lead="${p.style.lead}"` : ""}`;
    console.log(`${tag}\n  ${p.text.slice(0, 160)}${p.text.length > 160 ? "…" : ""}`);
  }
  const covered = read.passages.reduce((n, p) => n + p.chars, 0);
  console.log(`\n${read.reader}: ${read.passages.length} passages; ${covered} of ${read.source_chars} characters in passages; pages ${read.pages_read ?? "-"} of ${read.page_count ?? "-"}${read.pages_without_text ? `, ${read.pages_without_text} with no text` : ""}${read.capped ? ", capped" : ""}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
