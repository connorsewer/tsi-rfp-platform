import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { eq, sql } from "drizzle-orm";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { ai_runs, rfp_opportunities } from "@/lib/domain/schema";
import { rfpTables } from "@/lib/rfp/delete";
import { teamDay } from "@/lib/time/days";

/**
 * Everything the app holds for one RFP, as a zip a super admin downloads before deleting it
 * (D-145), since the delete keeps none of it: its files (package, exports, uploads), every row that
 * names it (`rfp.json`, from the same table walk the delete uses, history included), what its AI
 * runs wrote (`ai-output/`, one file per run; the ledger rows in `rfp.json` carry no output), and
 * a README saying what is where. Kept prompts stay out (D-186): they are the model's input,
 * read in the app, and often shared with other RFPs. The zip streams, so a large package is never
 * held in memory whole.
 */

export interface RfpArchive {
  stream: ReadableStream<Uint8Array>;
  file_name: string;
  /** What it holds, for the `rfp.exported` event. */
  counts: { files: number; rows: number; ai_outputs: number };
}

const FOLDERS = ["packages", "exports", "uploads", "exhibits"] as const;

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

/** A file-safe name from the RFP's, at most 60 characters. */
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "rfp";

/** Rows as stored, with JSON columns read back into values so the file reads as one document. */
function readable(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "string" && /^[[{]/.test(v)) {
      try {
        out[k] = JSON.parse(v);
        continue;
      } catch {
        // Not JSON after all; kept as text.
      }
    }
    out[k] = v;
  }
  return out;
}

export function rfpArchive(
  db: Db,
  rfp_id: string,
  now: Date = new Date(),
  /** Where package, export and upload files live. */
  dataDir: string = path.join(process.cwd(), "data"),
): RfpArchive | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const zip = new JSZip();
  const rows = (q: ReturnType<typeof sql>) => db.all<Record<string, unknown>>(q).map(readable);

  const tables: Record<string, Array<Record<string, unknown>>> = {};
  for (const t of rfpTables(db)) {
    const r = rows(sql`select * from ${sql.identifier(t)} where rfp_id = ${rfp_id}`);
    if (r.length) tables[t] = r;
  }
  // Rows with no rfp_id that the delete also takes: the sources its files and rows cite, its upload's proposed changes, its facts.
  const sources = rows(sql`select * from source_references where source_object_type = 'package_item' and source_object_id in (select package_item_id from package_items where rfp_id = ${rfp_id})`);
  if (sources.length) tables.source_references = sources;
  // D-222: an exhibit's versions name the exhibit, not the RFP.
  const versions = rows(sql`select v.* from exhibit_versions v join rfp_exhibits e on e.exhibit_id = v.exhibit_id where e.rfp_id = ${rfp_id}`);
  if (versions.length) tables.exhibit_versions = versions;
  const changes = rows(sql`select * from document_import_changes where document_import_id in (select document_import_id from document_imports where rfp_id = ${rfp_id})`);
  if (changes.length) tables.document_import_changes = changes;
  const facts = rows(sql`select * from fact_values where scope = 'rfp' and scope_id = ${rfp_id}`);
  if (facts.length) tables.fact_values = facts;
  const shipped = rows(sql`select * from shipped_answers where rfp_id = ${rfp_id}`);
  if (shipped.length) tables.shipped_answers = shipped;

  // The spend ledger without what each run wrote; that goes in ai-output/, one file per run.
  const runs = db.select().from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id)).all();
  if (runs.length) tables.ai_runs = runs.map(({ output: _output, ...rest }) => rest);
  let ai_outputs = 0;
  for (const r of runs) {
    if (r.output === null || r.output === undefined) continue;
    zip.file(`ai-output/${r.ai_run_id}.json`, JSON.stringify({ ai_run_id: r.ai_run_id, task_id: r.task_id, task_version: r.task_version, generated_at: r.generated_at, output: r.output }, null, 2));
    ai_outputs++;
  }

  const rowCount = Object.values(tables).reduce((n, r) => n + r.length, 0) + 1;
  zip.file("rfp.json", JSON.stringify({ exported_at: now.toISOString(), rfp: readable(rfp as unknown as Record<string, unknown>), tables }, null, 2));

  let files = 0;
  for (const folder of FOLDERS) {
    const root = path.join(dataDir, folder, rfp_id);
    for (const abs of filesUnder(root)) {
      // One open stream per file until the zip reads it: fine at TSI's package sizes; thousands of files would want lazy streams.
      zip.file(`${folder}/${path.relative(root, abs).split(path.sep).join("/")}`, fs.createReadStream(abs));
      files++;
    }
  }

  zip.file(
    "README.txt",
    [
      `${rfp.rfp_name}, as the app held it on ${now.toISOString()}.`,
      "",
      "rfp.json      The RFP and every row that names it, history included, as stored.",
      "packages/     The files of its package, as received.",
      "exports/      Every file exported from it (Word, spreadsheets, the submission).",
      "uploads/      Files people uploaded to it.",
      "exhibits/     TSI's own documents added to it as exhibits, every version.",
      "ai-output/    What each AI run for it wrote, one file per run. rfp.json lists the runs without it.",
      "",
      "Prompts sent to the AI are not included.",
      "",
    ].join("\n"),
  );

  const node = zip.generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "DEFLATE" });
  return {
    // JSZip hands back its own bundled Readable; wrapping it gives a Node one the web stream can take.
    stream: Readable.toWeb(new Readable().wrap(node)) as ReadableStream<Uint8Array>,
    file_name: `${slug(rfp.rfp_name)}-archive-${teamDay(now)}.zip`,
    counts: { files, rows: rowCount, ai_outputs },
  };
}
