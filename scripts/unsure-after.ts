/**
 * `npx tsx scripts/unsure-after.ts [<rfp_id> ...]`
 *
 * Read-only, no AI call. Prints, per RFP and per file, why rows count as "unsure" on Start and Plan
 * (rfp/start.ts sums `to_confirm` and `text_open` from list-confirm.ts), so the reading rules are
 * built on measured causes. Prints counts and file types only, never row words.
 * Without ids it reports every RFP that has a requirements read.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { eq, inArray } from "drizzle-orm";
import { openAppDb } from "@/lib/domain/db";
import { package_items, requirement_reads, rfp_opportunities as rfps } from "@/lib/domain/schema";
import { fileOfRows, listStates } from "@/lib/extract/list-confirm";
import { obligationPhrase } from "@/lib/extract/obligation";
import { inDocumentOrder, isHeading } from "@/lib/extract/outline";

type Row = ReturnType<typeof inDocumentOrder>[number];

/** Why one row waits for a person to confirm its kind. Mirrors how extract/requirements.ts sets `second_read_kind`. */
function cause(r: Row): string | null {
  if (!r.second_read_kind) return null;
  // The reads differ on whether it is a question: the row is listed as a question (a split).
  if (r.kind === "question") return `split: question vs ${r.second_read_kind}`;
  // D-208: background whose own words tell the bidder what to do.
  if (r.kind === "boilerplate" && r.second_read_kind === "instruction" && obligationPhrase(r.requirement_text)) return "obligation words (D-208)";
  // A kind a person gave the same words on another RFP, held for a person here.
  return `held: ${r.kind} vs ${r.second_read_kind}`;
}

const add = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const line = (m: Map<string, number>) =>
  [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(", ") || "none";

function report(db: ReturnType<typeof openAppDb>, rfp_id: string) {
  const rfp = db.select({ name: rfps.rfp_name }).from(rfps).where(eq(rfps.rfp_id, rfp_id)).get();
  const rows = inDocumentOrder(db, rfp_id).filter((r) => !isHeading(r));
  const fileOf = fileOfRows(db, rfp_id, rows);
  const states = listStates(db, rfp_id);
  const files = new Map(
    states.length
      ? db
          .select({ id: package_items.package_item_id, type: package_items.document_type })
          .from(package_items)
          .where(inArray(package_items.package_item_id, states.map((s) => s.package_item_id)))
          .all()
          .map((f) => [f.id, f.type] as const)
      : [],
  );
  const unsure = states.reduce((s, f) => s + f.to_confirm + f.text_open, 0);
  console.log(`\n${rfp?.name ?? rfp_id} (${rfp_id})`);
  console.log(`  rows listed ${rows.length}, unsure ${unsure}`);
  const all = new Map<string, number>();
  states.forEach((s, i) => {
    const mine = rows.filter((r) => fileOf.get(r.requirement_id) === s.package_item_id);
    const kinds = new Map<string, number>();
    const causes = new Map<string, number>();
    const mandatory = new Map<string, number>();
    for (const r of mine) {
      add(kinds, r.kind);
      add(mandatory, `${r.kind}/${r.mandatory_level}`);
      const c = cause(r);
      if (c) add(causes, c);
    }
    if (s.text_open) add(causes, "scanned words not checked", s.text_open);
    for (const [k, n] of causes) add(all, `${files.get(s.package_item_id) ?? "?"} | ${k}`, n);
    console.log(`  file ${i + 1} [${files.get(s.package_item_id) ?? "?"}]: rows ${mine.length}, unsure ${s.to_confirm + s.text_open}`);
    console.log(`    kinds: ${line(kinds)}`);
    console.log(`    unsure because: ${line(causes)}`);
    console.log(`    kind/mandatory: ${line(mandatory)}`);
  });
  console.log(`  all files, by file type and cause: ${line(all)}`);
}

function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const todo = ids.length ? ids : [...new Set(db.select({ id: requirement_reads.rfp_id }).from(requirement_reads).all().map((r) => r.id))];
  for (const id of todo) report(db, id);
}

main();
