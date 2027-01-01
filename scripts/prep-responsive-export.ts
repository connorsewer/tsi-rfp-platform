/**
 * `npx tsx scripts/prep-responsive-export.ts <export folder or .docx files> [--library-doc <used-3x.docx>] [--db <sqlite>] [--out <folder>] [--files <folder>]`
 *
 * D-039. A dry run of Neil's full Responsive export (the "Set 1 / Set 2" Word files) through the
 * answer import and the model-free refine step, into a scratch database by default. It makes no
 * model calls. It prints what the library would hold, and writes to `--out`:
 *   - summary.json: counts per file, what is dropped from drafting and why, duplicates, ranking signals
 *   - folds.csv: every duplicate the words alone fold, with the answer it folds into
 *   - review.csv: one row per answer with its set, uses, 3x flag, lines of business, topics and flags
 *
 * `--db` pointed at the real database makes it the real import of these two sources (the KB wiki,
 * facts registry and SME list are left alone when not given). Default db: a new file under --out.
 * Answer images are copied to `--files` (default data/library), where the site serves them from (D-045).
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openAppDb } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";
import { importAll } from "@/lib/retrieve/import";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));

const csv = (rows: Array<Array<string | number | null | undefined>>) =>
  rows.map((r) => r.map((v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(",")).join("\n") + "\n";

async function main() {
  if (!positional.length) throw new Error("Give the export folder (or its .docx files).");
  const out = flag("out") ?? "./data/responsive-prep";
  mkdirSync(out, { recursive: true });
  const dbFile = flag("db") ?? path.join(out, "prep.sqlite");
  if (!flag("db")) for (const ext of ["", "-wal", "-shm"]) rmSync(`${dbFile}${ext}`, { force: true });
  const db = openAppDb(dbFile);
  const started = Date.now();
  const counts = await importAll(db, {
    responsiveDocs: positional,
    libraryDoc: flag("library-doc") ?? "",
    responsive: [],
    kbWiki: "",
    factsRegistry: "",
    smeList: "",
    skipMissing: true,
    onProgress: (m) => console.log(`  ${m}`),
    ...(flag("files") ? { libraryFileDir: flag("files")! } : {}),
  });
  const c = rawClient(db);
  type Row = { id: string; title: string; body: string; trust: string; usage: number | null; last_used: string | null; lob: string; domains: string; meta: string };
  const rows = c
    .prepare(`SELECT content_item_id id, title, content_text_or_reference body, trust_status trust, usage_count usage, last_used_at last_used, line_of_business_tags lob, domain_tags domains, metadata meta FROM content_items`)
    .all() as Row[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const meta = (r: Row) => JSON.parse(r.meta) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  const drafting = { usable: 0, dropped: {} as Record<string, number> };
  const drop = (why: string) => (drafting.dropped[why] = (drafting.dropped[why] ?? 0) + 1);
  const folds: Array<Array<string | number | null>> = [["duplicate", "folds into", "similarity", "duplicate uses", "kept uses"]];
  const review: Array<Array<string | number | null>> = [
    ["title", "file", "uses", "last used", "used 3x since 2025-07", "status", "lines of business", "topics", "flags", "characters", "title label", "written for", "blanks to fill", "images"],
  ];
  const tidy = { title_labels: 0, written_for: 0, blanks: 0, alerts: 0, images_found: 0, images_copied: 0 };
  let heavy = 0;
  let long = 0;
  let images = 0;
  let tables = 0;
  let untopiced = 0;
  for (const r of rows) {
    const m = meta(r);
    const quality: string[] = m.refine?.quality ?? [];
    const dup = m.refine?.duplicate_of as string | undefined;
    if (m.heavy_use) heavy++;
    if (r.body.length > 8000) long++;
    if (/\[image( \d+)?\]/.test(r.body)) images++;
    const label = m.labels ? [m.labels.market, m.labels.line, m.labels.section].filter(Boolean).join(" / ") || "General" : "";
    if (m.labels) tidy.title_labels++;
    if (m.written_for) tidy.written_for++;
    if (m.blanks) tidy.blanks++;
    if (m.alert) tidy.alerts++;
    const imgs: unknown[] = Array.isArray(m.images) ? m.images : [];
    tidy.images_found += imgs.length;
    tidy.images_copied += imgs.filter(Boolean).length;
    if (/ \| /.test(r.body)) tables++;
    if (JSON.parse(r.domains).length === 0) untopiced++;
    if (m.not_in_export) drop("not in the export (deleted or replaced in Responsive)");
    else if (m.older_reference) drop("older reference content");
    else if (["archived", "stale", "rejected", "superseded"].includes(r.trust)) drop(`status ${r.trust}`);
    else if (quality.includes("empty")) drop("empty answer");
    else if (quality.includes("pointer_only")) drop('only points elsewhere ("See attached")');
    else if (dup) drop("duplicate folded into another answer");
    else drafting.usable++;
    if (dup) folds.push([r.title, byId.get(dup)?.title ?? dup, m.refine?.similarity ?? null, r.usage, byId.get(dup)?.usage ?? null]);
    review.push([
      r.title,
      m.export_file ?? (m.not_in_export ? "3x doc only" : ""),
      r.usage,
      r.last_used,
      m.heavy_use ? "yes" : "",
      r.trust,
      JSON.parse(r.lob).join(" "),
      JSON.parse(r.domains).join(" "),
      [...quality, dup ? "duplicate" : "", m.refine?.conflicts_with?.length ? "may conflict" : "", m.not_in_export ? "not in export" : "", m.older_reference ? "older reference" : ""].filter(Boolean).join(" "),
      r.body.length,
      label,
      (m.written_for ?? []).join("; "),
      (m.blanks ?? []).join(" "),
      imgs.length || "",
    ]);
  }
  const lobCounts: Record<string, number> = {};
  for (const r of rows) for (const l of JSON.parse(r.lob) as string[]) lobCounts[l] = (lobCounts[l] ?? 0) + 1;
  const summary = {
    seconds: Math.round((Date.now() - started) / 1000),
    answers: rows.length,
    export: counts.responsive_docs,
    used_3x_doc: { entries: counts.library_entries, matched_in_export: counts.library_enriched, only_in_3x_doc: counts.library_only },
    not_in_export: counts.not_in_export,
    refine: counts.refine,
    drafting,
    heavy_use: heavy,
    long_answers_over_8000_chars: long,
    answers_with_images: images,
    answers_with_tables: tables,
    answers_with_no_topic: untopiced,
    tidy,
    lines_of_business: lobCounts,
  };
  writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2));
  writeFileSync(path.join(out, "folds.csv"), csv(folds));
  writeFileSync(path.join(out, "review.csv"), csv(review));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nWrote summary.json, folds.csv (${folds.length - 1}) and review.csv (${review.length - 1}) to ${out}. Database: ${dbFile}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
