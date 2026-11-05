import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { SpendCeilingError, type AiGateway, type UntrustedText } from "@/lib/ai-gateway/contracts";
import { unclearSpotReaderTask } from "@/lib/ai-gateway/tasks/unclear-spot-reader";
import type { UNCLEAR_SPOT_BASIS } from "@/lib/ai-gateway/task-schemas";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { priorityOf } from "@/lib/extract/context";
import { parts, renderPassage, shortId, type PassageRow } from "@/lib/extract/passage-read";
import { ensurePassages, passagesOf } from "@/lib/ingest/passages/store";

/**
 * D-397. Questions for the buyer from every file that is part of the RFP, not only from the rows on
 * the Requirements list. A fast read of each file (AI-TASK-045) names the places worth a question,
 * by passage id, from the passages that did not become a row: an addendum, a form, terms, and the
 * RFP's own scope and background text. AI-TASK-017 then writes the questions from these places and
 * the rows together. Background files and files kept without reading are never read here, and a
 * replaced copy of a file is skipped. A file's places are kept with the run and used again while
 * its passages are the same, so asking again pays only for new or changed files.
 */

/** About this many characters of passages are read in one run, files in reading order; the rest are named as left out. */
export const RUN_CHARS = 600_000;
/** The places handed to the question read, most important file first. */
export const MAX_SPOTS = 60;
/** A place's words, as long as the question read needs. */
const SPOT_WORDS = 700;

export interface FileSpot {
  /** The passages it rests on, by their stored ids. */
  passage_ids: string[];
  page: number | null;
  basis: (typeof UNCLEAR_SPOT_BASIS)[number];
  note: string;
  words: string;
  ai_run_id: string;
}

export interface FileSpotsOfFile {
  package_item_id: string;
  name: string;
  /** An addendum or answers: its places go first, since it changes the text it amends. */
  addendum: boolean;
  /** Changes when the passages read change (a new copy of the file, or a passage that became a row) or the read's prompt does. Empty when the read did not finish, so the next run reads it again. */
  fingerprint: string;
  spots: FileSpot[];
}

export interface FileSpotsRead {
  files: FileSpotsOfFile[];
  /** Files not read whole because the run reached its size: their names. */
  left_out: string[];
  ai_run_ids: string[];
}

/** The files a run reads: part of the RFP (not background, not kept without reading) and not replaced by a later copy, in reading order. */
export function spotFiles(db: Db, rfp_id: string) {
  const rows = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const replaced = new Set(rows.map((r) => r.supersedes_package_item_id).filter((x): x is string => !!x));
  return rows
    .filter((r) => r.version_status !== "reference" && r.version_status !== "superseded" && !replaced.has(r.package_item_id))
    .sort((a, b) => priorityOf(a.document_type, a.original_filename) - priorityOf(b.document_type, b.original_filename) || a.normalized_display_name.localeCompare(b.normalized_display_name));
}

const fingerprintOf = (ps: PassageRow[]) => createHash("sha256").update([unclearSpotReaderTask.version, ...ps.map((p) => p.passage_id)].join("\n")).digest("hex").slice(0, 32);

/**
 * Reads each file for the places worth a question. `inRows` holds the passages of the rows the
 * question read gets, which are left out here. `previous` is the last run's files: one whose
 * fingerprint is unchanged is used again without a model call. A part whose call fails adds nothing
 * and the run goes on, but the file is read again next time. Throws only what the passage reader throws.
 */
export async function readFileSpots(
  db: Db,
  gateway: Pick<AiGateway, "generate">,
  rfp_id: string,
  correlation_id: string,
  inRows: Set<string>,
  previous: FileSpotsOfFile[] = [],
): Promise<FileSpotsRead> {
  const before = new Map(previous.map((f) => [`${f.package_item_id}:${f.fingerprint}`, f]));
  const files: FileSpotsOfFile[] = [];
  const left_out: string[] = [];
  const ai_run_ids: string[] = [];
  let budget = RUN_CHARS;
  for (const f of spotFiles(db, rfp_id)) {
    const name = f.original_filename ?? f.normalized_display_name;
    const addendum = f.document_type === "addendum" || f.version_status === "addendum";
    const coverage = await ensurePassages(db, f.package_item_id);
    if (coverage.status !== "read") continue;
    let passages = passagesOf(db, f.package_item_id).filter((p) => p.shape !== "furniture" && !inRows.has(p.passage_id));
    if (!passages.some((p) => p.shape !== "heading")) continue;
    const fingerprint = fingerprintOf(passages);
    const kept = before.get(`${f.package_item_id}:${fingerprint}`);
    if (kept) {
      files.push({ ...kept, name, addendum });
      continue;
    }
    const size = passages.reduce((n, p) => n + p.text.length, 0);
    const cut = size > budget;
    if (cut) {
      const fits: PassageRow[] = [];
      for (const p of passages) {
        if (p.text.length > budget) break;
        budget -= p.text.length;
        fits.push(p);
      }
      left_out.push(name);
      passages = fits;
      if (!passages.length) continue;
    } else budget -= size;

    const byShort = new Map(passages.map((p) => [shortId(p), p] as const));
    const spots: FileSpot[] = [];
    let failed = false;
    for (const part of parts(passages)) {
      const ids = part.map(shortId);
      const run = await gateway
        .generate(
          unclearSpotReaderTask,
          { file: { name, type: f.document_type }, passage_ids: ids, passages: { source_object_type: "package_item", source_object_id: f.package_item_id, text: part.map(renderPassage).join("\n") } },
          { rfp_id, correlation_id },
        )
        // A spent allowance stops the run at once, so the person sees why; any other failure skips the part.
        .catch((e: unknown) => {
          if (e instanceof SpendCeilingError) throw e;
          return null;
        });
      if (!run) {
        failed = true;
        continue;
      }
      ai_run_ids.push(run.ai_run_id);
      if (run.output.status !== "ok" || !run.output.result) {
        failed = true;
        continue;
      }
      const inPart = new Set(ids);
      for (const s of run.output.result.spots) {
        // Only ids this part holds: an id the model made up is refused, and so is the spot when none is left.
        const ps = [...new Set(s.passages.map((x) => x.trim()))].filter((x) => inPart.has(x)).map((x) => byShort.get(x)!);
        if (!ps.length) continue;
        spots.push({
          passage_ids: ps.map((p) => p.passage_id),
          page: ps[0].page ?? null,
          basis: s.basis,
          note: s.note.trim(),
          words: ps.map((p) => p.text.replace(/\t/g, " | ")).join(" … ").slice(0, SPOT_WORDS),
          ai_run_id: run.ai_run_id,
        });
      }
    }
    // A file cut at the run's size, or with a part whose read failed, is not kept for next time: the next run reads it again.
    files.push({ package_item_id: f.package_item_id, name, addendum, fingerprint: cut || failed ? "" : fingerprint, spots });
  }
  return { files, left_out, ai_run_ids };
}

/**
 * "Addendum 2, page 3": a place's label on Q&A. The file's name without its extension; a long name keeps
 * its start and its end ("Attachment B - FAU…REVISED 11-2"), since the end often says which copy it is.
 */
export function spotLabel(name: string, page: number | null): string {
  const bare = name.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
  const short = bare.length > 32 ? `${bare.slice(0, 18).trimEnd()}…${bare.slice(-13).trimStart()}` : bare;
  return page ? `${short}, page ${page}` : short;
}

export interface NumberedSpot extends FileSpot {
  /** "F3": the id the question read uses in about. */
  id: string;
  package_item_id: string;
  label: string;
}

/**
 * The places handed to the question read, numbered F1, F2…, at most `MAX_SPOTS`: addenda first, since
 * an addendum changes the text it amends, then the other files in reading order. `dropped` counts the rest.
 */
export function numberSpots(files: FileSpotsOfFile[]): { spots: NumberedSpot[]; dropped: number } {
  const spots: NumberedSpot[] = [];
  let dropped = 0;
  for (const f of [...files.filter((x) => x.addendum), ...files.filter((x) => !x.addendum)])
    for (const s of f.spots) {
      if (spots.length >= MAX_SPOTS) dropped++;
      else spots.push({ ...s, id: `F${spots.length + 1}`, package_item_id: f.package_item_id, label: spotLabel(f.name, s.page) });
    }
  return { spots, dropped };
}

/** One untrusted segment per place: the file and page, why it was flagged, and its words. */
export function spotSegments(spots: NumberedSpot[]): UntrustedText[] {
  return spots.map((s) => ({ source_object_type: "file_spot", source_object_id: s.id, text: `${s.label} (${s.basis.replace("_", " ")}): ${s.note}\nWords: ${s.words}` }));
}
