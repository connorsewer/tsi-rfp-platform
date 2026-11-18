import { isBackground } from "./file-roles";

/**
 * D-524, client-safe (no db): which file replaces which, and Signet's guess at the earlier file a new
 * one replaces, from the names. The writes are in replaces.ts.
 */

export type ReplaceFile = { package_item_id: string; original_filename: string | null; normalized_display_name: string; version_status: string; supersedes_package_item_id: string | null };
type FileRow = ReplaceFile;

/** The form field for the earlier file a new one replaces, one per file on Add files, one on the pencil. */
export const REPLACES_FIELD = "file_replaces";

/** The files a later file replaces. */
export function replacedIds(rows: ReadonlyArray<Pick<FileRow, "supersedes_package_item_id">>): Set<string> {
  return new Set(rows.map((r) => r.supersedes_package_item_id).filter((x): x is string => !!x));
}

/** Whether a file is no longer the buyer's current copy: a later file replaces it, or it is typed superseded. */
export function isReplaced(file: Pick<FileRow, "package_item_id" | "version_status">, replaced: ReadonlySet<string>): boolean {
  return replaced.has(file.package_item_id) || file.version_status === "superseded";
}

/**
 * Whether a file of one kind may replace an earlier file of the other. A file of the RFP may replace an earlier
 * background file: a person may have set the earlier copy to background before the new one arrived (New Jersey,
 * 16 Nov). A background file never replaces a file of the RFP, so a file added as background cannot stop Signet
 * reading the RFP.
 */
/** The one refusal `mayReplace` gives, on the pencil and on Add files alike. */
export const CANNOT_REPLACE_RFP = "A background file cannot replace a file of the RFP.";

export function mayReplace(newIsBackground: boolean, oldIsBackground: boolean): boolean {
  return !newIsBackground || oldIsBackground;
}

/** Version words a buyer adds to a reissued file's name: v3, version 2, rev 1, revised, updated, final, amended, a date, "(1)". */
const VERSION_WORDS = /\b(?:v|ver|version|rev|revision)\s*\.?\s*\d+(?:\.\d+)*\b|\b(?:revised|updated|update|final|amended|clean|redline)\b|\b\d{1,4}[-./_]\d{1,2}[-./_]\d{1,4}\b|\(\d+\)/gi;

/** A file's name with its version words taken out, for comparing a new copy with an earlier one. */
export function versionlessName(name: string): string {
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot).toLowerCase()] : [name, ""];
  const words = base
    .replace(/[_]+/g, " ")
    .replace(VERSION_WORDS, " ")
    .replace(/[\s\-–—]+/g, " ")
    .trim()
    .toLowerCase();
  return `${words}${ext}`;
}

/**
 * D-524. Signet's guess at the earlier file a new one replaces: the one file of this RFP it may replace
 * (`mayReplace`), not yet replaced, whose name matches once version words are taken out.
 * A same-named file is the name match's, so it is not guessed here. Null when none or several match.
 */
export function guessReplaces(name: string, files: ReadonlyArray<Pick<FileRow, "package_item_id" | "original_filename" | "normalized_display_name" | "version_status" | "supersedes_package_item_id">>, opts: { background?: boolean } = {}): string | null {
  const replaced = replacedIds(files);
  const key = versionlessName(name);
  if (!key) return null;
  const hits = files.filter((f) => {
    const own = f.original_filename ?? f.normalized_display_name;
    return own !== name && !replaced.has(f.package_item_id) && mayReplace(!!opts.background, isBackground(f)) && versionlessName(own) === key;
  });
  return hits.length === 1 ? hits[0].package_item_id : null;
}
