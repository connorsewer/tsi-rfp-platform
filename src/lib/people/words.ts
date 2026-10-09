import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";

/**
 * G-11b. Taking a person's name, email, phone and actor id out of stored text when they are
 * erased. A name matches as a whole word (case-insensitive when it has two or more words, exact
 * case when it is one, so "Will" doesn't take "will" out of every sentence); an email, phone or
 * actor id matches exactly, and never as part of a longer token. Ask turn ids and correlation ids
 * (`ask.jane.doe.<uuid>`) change only through the `ask` swap, which keeps the uuid, so a turn and
 * everything filed under its id still meet. JSON is replaced in its serialised form and kept only when it
 * still parses.
 */

export interface Swap {
  from: string;
  to: string;
  /** `ask`: the `ask.<actor id>` head of Ask turn ids and correlation ids, swapped wherever it stands. */
  kind: "name" | "email" | "phone" | "id" | "ask";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What each kind may not touch on either side. */
const EDGES: Record<Swap["kind"], [string, string]> = {
  name: ["(?<![\\p{L}\\p{N}])", "(?![\\p{L}\\p{N}])"],
  email: ["(?<![\\p{L}\\p{N}._%+-])", "(?![\\p{L}\\p{N}_@-]|\\.[\\p{L}\\p{N}])"],
  phone: ["(?<!\\d)", "(?!\\d)"],
  id: ["(?<![\\p{L}\\p{N}._-])", "(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])"],
  // After a dot too: an undo files its events under `undo.ask.<actor id>.<uuid>`.
  ask: ["(?<![\\p{L}\\p{N}_-])", "(?![\\p{L}\\p{N}_-])"],
};

/** Too short or empty values would match ordinary text; they are left out. */
export function usable(swaps: Swap[]): Swap[] {
  return swaps.filter((s) => {
    const v = s.from.trim();
    if (s.kind === "phone") return v.replace(/\D/g, "").length >= 7;
    return v.length >= 3;
  });
}

function pattern(s: Swap, json: boolean): RegExp {
  const from = json ? JSON.stringify(s.from.trim()).slice(1, -1) : s.from.trim();
  const caseless = s.kind !== "name" || /\s/.test(s.from.trim());
  const [before, after] = EDGES[s.kind];
  return new RegExp(`${before}${escape(from)}${after}`, caseless ? "giu" : "gu");
}

function apply(text: string, swaps: Swap[], json: boolean): string {
  let out = text;
  // Longest first, so a full name goes before an id or email that shares part of it.
  for (const s of [...usable(swaps)].sort((a, b) => b.from.length - a.from.length)) {
    const to = json ? JSON.stringify(s.to).slice(1, -1) : s.to;
    out = out.replace(pattern(s, json), () => to);
  }
  return out;
}

/** Plain text with every swap made; the same string when nothing matched. */
export function swapText(text: string, swaps: Swap[]): string {
  return apply(text, swaps, false);
}

/**
 * Serialised JSON with every swap made inside it: the new serialised text, or null when nothing
 * matched or the result no longer parses (the row is then left as it was).
 */
export function swapJson(serialised: string, swaps: Swap[]): string | null {
  const next = apply(serialised, swaps, true);
  if (next === serialised) return null;
  try {
    JSON.parse(next);
    return next;
  } catch {
    return null;
  }
}

/**
 * A LIKE pattern that finds candidate rows for one swap before the exact match runs in code.
 * SQLite's LIKE folds case for ASCII letters only, so a row whose only match differs from the
 * person's row in the case of a non-ASCII letter ("ÉMILE" for "Émile") is not found.
 */
export function likeOf(s: Swap): string {
  return `%${s.from.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Makes the swaps in one column of one table, row by row, and returns the keys of the rows it
 * changed. Rows are found with LIKE first, so only rows that may match are read.
 */
export function swapColumn(db: Db | Tx, t: { table: string; key: string; column: string; json: boolean }, swaps: Swap[]): string[] {
  const live = usable(swaps);
  if (!live.length) return [];
  const col = sql.identifier(t.column);
  const any = sql.join(
    live.map((s) => sql`${col} like ${likeOf(s)} escape '\\'`),
    sql` or `,
  );
  const rows = db.all<{ k: string | number; v: string }>(sql`select ${sql.identifier(t.key)} as k, ${col} as v from ${sql.identifier(t.table)} where ${col} is not null and (${any})`);
  const changed: string[] = [];
  for (const r of rows) {
    const next = t.json ? swapJson(r.v, live) : swapText(r.v, live);
    if (next === null || next === r.v) continue;
    db.run(sql`update ${sql.identifier(t.table)} set ${col} = ${next} where ${sql.identifier(t.key)} = ${r.k}`);
    changed.push(String(r.k));
  }
  return changed;
}
