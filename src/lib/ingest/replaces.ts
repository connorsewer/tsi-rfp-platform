import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type * as E from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { package_items } from "@/lib/domain/schema";
import { isBackground } from "./file-roles";

/**
 * D-524. Which file replaces which. A buyer reissues a file, often under a new name ("v2" to "v3"):
 * the new file's `supersedes_package_item_id` names the one it replaces. Adding a file of the same
 * name sets it (store.ts), and a person can set it for a file of another name. Both go through
 * `setReplaces`, and every reader asks `replacedIds` / `isReplaced`, so "replaced" is one fact.
 *
 * Nothing is deleted: the earlier file stays listed and downloadable, it is only no longer read or
 * filled. The inventory's own word ("superseded") still counts, so a file the model or a person
 * typed superseded is treated the same way.
 */

type FileRow = typeof package_items.$inferSelect;

/** The form field for the earlier file a new one replaces, one per file on Add files, one on the pencil. */
export const REPLACES_FIELD = "file_replaces";
type Who = { actor_id: string; actor_type: (typeof E.ACTOR_TYPE)[number]; correlation_id: string; via?: E.Via };

/** The files a later file replaces. */
export function replacedIds(rows: ReadonlyArray<Pick<FileRow, "supersedes_package_item_id">>): Set<string> {
  return new Set(rows.map((r) => r.supersedes_package_item_id).filter((x): x is string => !!x));
}

/** Whether a file is no longer the buyer's current copy: a later file replaces it, or it is typed superseded. */
export function isReplaced(file: Pick<FileRow, "package_item_id" | "version_status">, replaced: ReadonlySet<string>): boolean {
  return replaced.has(file.package_item_id) || file.version_status === "superseded";
}

const nameOf = (f: Pick<FileRow, "original_filename" | "normalized_display_name">) => `“${f.original_filename ?? f.normalized_display_name}”`;

/** Why `package_item_id` can't replace `replaces`, or null. `replaces: null` (no earlier file) is never refused here. */
export function replacesRefusal(
  db: Db,
  i: {
    rfp_id: string;
    package_item_id: string;
    replaces: string | null;
    /** Whether the new file is background, when it was just added and its role isn't stored yet (Add files sets it after). */
    background?: boolean;
  },
): string | null {
  const rows = db.select().from(package_items).where(eq(package_items.rfp_id, i.rfp_id)).all();
  const byId = new Map(rows.map((r) => [r.package_item_id, r] as const));
  const file = byId.get(i.package_item_id);
  if (!file) return "That file is not in this RFP's files.";
  if (i.replaces === null) return null;
  if (i.replaces === i.package_item_id) return "A file cannot replace itself.";
  const old = byId.get(i.replaces);
  if (!old) return "That earlier file is not in this RFP's files.";
  if ((i.background ?? isBackground(file)) !== isBackground(old)) return "A background file and a file of the RFP cannot replace each other.";
  const holder = rows.find((r) => r.supersedes_package_item_id === old.package_item_id && r.package_item_id !== file.package_item_id);
  if (holder) return `${nameOf(old)} is already replaced by ${nameOf(holder)}. Choose the newest copy.`;
  // Walk back from the earlier file: reaching this one means this one is already older than it.
  const seen = new Set<string>();
  for (let at: FileRow | undefined = old; at?.supersedes_package_item_id && !seen.has(at.package_item_id); at = byId.get(at.supersedes_package_item_id)) {
    seen.add(at.package_item_id);
    if (at.supersedes_package_item_id === file.package_item_id) return `${nameOf(old)} already replaces ${nameOf(file)}, directly or through another copy.`;
  }
  return null;
}

export type ReplacesResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * Sets which earlier file `package_item_id` replaces (or none), dropping any link it had, and logs
 * `package_item.superseded` with the link before and after. `by_person` is false only for the name
 * match while a file is added; Undo takes back a person's choice only.
 */
export function setReplaces(
  db: Db,
  i: { rfp_id: string; package_item_id: string; replaces: string | null; background?: boolean; by: Who },
  opts: { by_person?: boolean; identical_bytes?: boolean; /** Undo's reason and what it reverses (`reverses`). */ reason?: string; metadata?: Record<string, unknown> } = {},
): ReplacesResult {
  const why = replacesRefusal(db, i);
  if (why) return { ok: false, message: why };
  const file = db.select().from(package_items).where(eq(package_items.package_item_id, i.package_item_id)).get()!;
  const before = file.supersedes_package_item_id ?? null;
  if (before === i.replaces) return { ok: false, message: i.replaces ? `${nameOf(file)} already replaces that file.` : `${nameOf(file)} replaces no earlier file.` };
  db.update(package_items).set({ supersedes_package_item_id: i.replaces }).where(eq(package_items.package_item_id, file.package_item_id)).run();
  const old = i.replaces ? db.select().from(package_items).where(eq(package_items.package_item_id, i.replaces)).get() : undefined;
  recordEvent(db, {
    rfp_id: i.rfp_id,
    event_type: "package_item.superseded",
    actor_type: i.by.actor_type,
    actor_id: i.by.actor_id,
    correlation_id: i.by.correlation_id,
    ...(i.by.via ? { via: i.by.via } : {}),
    ...(opts.reason ? { reason: opts.reason } : {}),
    related_object_type: "package_item",
    related_object_id: file.package_item_id,
    metadata: {
      ...opts.metadata,
      supersedes_package_item_id: i.replaces,
      before,
      original_filename: file.original_filename,
      replaces_filename: old?.original_filename ?? null,
      by_person: opts.by_person ?? true,
      ...(opts.identical_bytes !== undefined ? { identical_bytes: opts.identical_bytes } : {}),
    },
  });
  return { ok: true, message: old ? `${nameOf(file)} now replaces ${nameOf(old)}. Signet no longer reads or fills ${nameOf(old)}; it stays listed.` : `${nameOf(file)} no longer replaces an earlier file.` };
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
 * D-524. Signet's guess at the earlier file a new one replaces: the one file of this RFP, of the same
 * kind (RFP or background), not yet replaced, whose name matches once version words are taken out.
 * A same-named file is the name match's, so it is not guessed here. Null when none or several match.
 */
export function guessReplaces(name: string, files: ReadonlyArray<Pick<FileRow, "package_item_id" | "original_filename" | "normalized_display_name" | "version_status" | "supersedes_package_item_id">>, opts: { background?: boolean } = {}): string | null {
  const replaced = replacedIds(files);
  const key = versionlessName(name);
  if (!key) return null;
  const hits = files.filter((f) => {
    const own = f.original_filename ?? f.normalized_display_name;
    return own !== name && !replaced.has(f.package_item_id) && isBackground(f) === !!opts.background && versionlessName(own) === key;
  });
  return hits.length === 1 ? hits[0].package_item_id : null;
}
