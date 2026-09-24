import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { rawClient } from "../fts";
import { parseLibraryDoc, type LibraryDocRecord } from "./library-doc";

/**
 * D-039. The full Responsive library as Word exports (Neil Reforsado, 2026-09-23: "Set 1" is
 * every entry used at least once, "Set 2" every entry never used, plus "Older Reference
 * content"). Same layout as the "used 3x" library doc: a question, a metadata table with a
 * "Question Id" row, then the answer. When this export is present it is the spine of the
 * answer library instead of the June .xlsx files: its text is newer, and it carries
 * Collections, review dates and Used Count for every entry.
 */

/** The `.docx` files of an export: a folder's Word files, or the files named. Sorted. */
export function responsiveDocFiles(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) if (/\.docx$/i.test(f) && !f.startsWith("~$")) out.push(path.join(p, f));
    } else if (/\.docx$/i.test(p)) out.push(p);
  }
  return [...new Set(out)].sort();
}

/** "Older Reference content": client references Neil marked as older. Kept, but not drafted from. */
export const isOlderReferenceFile = (file: string) => /older reference/i.test(path.basename(file));

export const usedCountOf = (m: Record<string, string>): number | null => {
  const raw = (m["Used Count"] ?? "").replace(/,/g, "").trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

/**
 * An entry's state ("ACTIVE", "ARCHIVED"). The 2026-09 export calls the row "Current Process
 * State (Cannot update)"; the older doc calls it "Status". Upper case, or "" when neither is set.
 */
export const statusOf = (m: Record<string, string>): string => (m["Status"]?.trim() || m["Current Process State (Cannot update)"]?.trim() || "").toUpperCase();

/** The file names in an "Attached Files" cell. */
export const attachedFilesOf = (m: Record<string, string>): string[] =>
  (m["Attached Files"] ?? "")
    .split(/[;\n]/)
    .map((f) => f.trim())
    .filter(Boolean);

/** A date cell as `YYYY-MM-DD`, or null. */
export const dateOf = (raw: string | undefined): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec((raw ?? "").trim());
  return m ? m[1] : null;
};

export interface ExportEntry {
  file: string;
  record: LibraryDocRecord;
}

/** Every entry in the export, first file wins when an ID repeats. */
export async function readResponsiveDocs(files: readonly string[], onFile?: (file: string, n: number) => void): Promise<{ entries: ExportEntry[]; repeated: number }> {
  const seen = new Set<string>();
  const entries: ExportEntry[] = [];
  let repeated = 0;
  for (const file of files) {
    let n = 0;
    for await (const record of parseLibraryDoc(file)) {
      if (!record.question_id) continue;
      if (seen.has(record.question_id)) {
        repeated++;
        continue;
      }
      seen.add(record.question_id);
      entries.push({ file, record });
      n++;
    }
    onFile?.(file, n);
  }
  return { entries, repeated };
}

/** Title-prefix segments the team writes ("Healthcare - …", "TSI Canada - …") as extra LOB words. */
export function segmentWords(question: string): string {
  const m = /^\s*([A-Za-z][A-Za-z &/]{1,30}?)\s+[-–]\s+/.exec(question);
  return m ? m[1] : "";
}

/** More than this share of live answers missing at once reads as a partial or unreadable export, not deletions. */
export const RETIRE_MAX_SHARE = 0.1;
/** Below this many missing answers the share rule does not apply (a small library can lose a few). */
export const RETIRE_MIN_REFUSE = 25;

/**
 * Answers the export no longer has. When the full export is loaded, an unreviewed answer whose
 * Responsive ID is missing from it was deleted or replaced in Responsive since the last import,
 * so it is archived with the reason. Anything a person has reviewed keeps its status and gets
 * the same note, for them to decide.
 *
 * A partial export would otherwise archive most of the library, so when more than
 * RETIRE_MAX_SHARE of the live answers are missing nothing is archived or flagged and `refused`
 * says how many were missing. An answer that is back in the export loses the note, and one this
 * rule archived goes back to unreviewed.
 */
export function retireMissing(
  db: Db,
  exportIds: ReadonlySet<string>,
  at: string,
): { archived: string[]; flagged: string[]; restored: string[]; refused: number | null } {
  const client = rawClient(db);
  const rows = client
    .prepare(`SELECT content_item_id, origin_ref, trust_status, metadata FROM content_items WHERE origin IN ('responsive_export', 'library_doc')`)
    .all() as Array<{ content_item_id: string; origin_ref: string; trust_status: string; metadata: string }>;
  const archive = client.prepare(`UPDATE content_items SET trust_status = 'archived', metadata = ? WHERE content_item_id = ?`);
  const unarchive = client.prepare(`UPDATE content_items SET trust_status = 'imported_unreviewed', metadata = ? WHERE content_item_id = ?`);
  const flag = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const archived: string[] = [];
  const flagged: string[] = [];
  const restored: string[] = [];
  const retired = ["archived", "rejected", "superseded"];

  const parsed = rows.map((r) => ({ ...r, meta: JSON.parse(r.metadata || "{}") as Record<string, unknown> }));
  const live = parsed.filter((r) => !retired.includes(r.trust_status));
  const missing = live.filter((r) => !exportIds.has(r.origin_ref) && !r.meta.not_in_export);
  const refused = missing.length >= RETIRE_MIN_REFUSE && missing.length > live.length * RETIRE_MAX_SHARE ? missing.length : null;

  for (const r of parsed) {
    const note = r.meta.not_in_export as { archived?: boolean } | undefined;
    if (exportIds.has(r.origin_ref)) {
      if (!note) continue;
      const rest = { ...r.meta };
      delete rest.not_in_export;
      // Older notes did not say whether this rule archived the answer; an archived answer carrying one did.
      if (r.trust_status === "archived" && note.archived !== false) {
        unarchive.run(JSON.stringify(rest), r.content_item_id);
        restored.push(r.content_item_id);
      } else flag.run(JSON.stringify(rest), r.content_item_id);
      continue;
    }
    if (refused !== null || note) continue;
    const isNew = r.trust_status === "imported_unreviewed";
    const next = JSON.stringify({
      ...r.meta,
      not_in_export: { at, archived: isNew, note: `Not in the Responsive export loaded ${at.slice(0, 10)}; deleted or replaced in Responsive.` },
    });
    if (isNew) {
      archive.run(next, r.content_item_id);
      archived.push(r.content_item_id);
    } else if (!retired.includes(r.trust_status)) {
      flag.run(next, r.content_item_id);
      flagged.push(r.content_item_id);
    }
  }
  return { archived, flagged, restored, refused };
}
