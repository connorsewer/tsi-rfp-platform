import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { APPROVED_TRUST } from "@/lib/retrieve/trust";
import { newBatchId } from "./bulk";
import { editContentItem } from "./edit";

/**
 * D-045. Find and replace across library entries. A preview lists every entry the words
 * appear in, with the first place shown before and after; the person unticks any that
 * should stay, then applies. Each change is the entry's next version through
 * `editContentItem`, so it is on the entry's history and an approved entry goes back to
 * review like any other edit. No model is asked.
 */

export interface ReplaceOptions {
  find: string;
  replace: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  /** Also change the question or heading, not only the answer. */
  titles?: boolean;
}

/** Entries the preview returns at most; the rest are counted. */
export const PREVIEW_MAX = 500;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "[\\p{L}\\p{N}_]";

export function replacePattern(o: Pick<ReplaceOptions, "find" | "matchCase" | "wholeWord">): RegExp | null {
  const find = o.find.replace(/\r\n/g, "\n");
  if (!find.trim()) return null;
  const core = escape(find);
  return new RegExp(o.wholeWord ? `(?<!${WORD})${core}(?!${WORD})` : core, `g${o.matchCase ? "" : "i"}u`);
}

/** Replaces every match with the literal text (no `$1` patterns). */
export function applyTo(text: string, re: RegExp, replacement: string): { text: string; count: number } {
  let count = 0;
  const out = text.replace(re, () => {
    count += 1;
    return replacement;
  });
  return { text: out, count };
}

export interface ReplaceMatch {
  id: string;
  title: string;
  trust: string;
  version: number;
  /** Matches in the answer, plus the heading when titles are included. */
  count: number;
  /** The first match with some words either side. */
  context: { pre: string; hit: string; post: string; where: "title" | "body" };
  /** New words on an approved entry send it back to review. */
  approved: boolean;
}

export interface ReplacePreview {
  matches: ReplaceMatch[];
  /** Entries with a match, including any past PREVIEW_MAX. */
  entries: number;
  occurrences: number;
  /** Matching SharePoint files: their text is read from the file, so it changes there. */
  files: number;
}

const SIDE = 60;

function contextOf(text: string, re: RegExp, where: "title" | "body"): ReplaceMatch["context"] | null {
  re.lastIndex = 0;
  const m = re.exec(text);
  re.lastIndex = 0;
  if (!m) return null;
  const start = Math.max(0, m.index - SIDE);
  const end = Math.min(text.length, m.index + m[0].length + SIDE);
  const tidy = (s: string) => s.replace(/\s+/g, " ");
  // Cut at a space, so the context never ends partway through a word.
  let pre = tidy(text.slice(start, m.index));
  if (start > 0) pre = pre.replace(/^\S*\s?/, "");
  let post = tidy(text.slice(m.index + m[0].length, end));
  if (end < text.length) post = post.replace(/\s?\S*$/, "");
  return { pre: `${start > 0 ? "…" : ""}${pre.trimStart()}`, hit: m[0], post: `${post.trimEnd()}${end < text.length ? "…" : ""}`, where };
}

function rowsFor(db: Db, ids: string[]) {
  const unique = [...new Set(ids)];
  const out: Array<{ id: string; title: string; body: string; trust: string; version: number; origin: string }> = [];
  for (let i = 0; i < unique.length; i += 500) {
    out.push(
      ...db
        .select({ id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, trust: content_items.trust_status, version: content_items.version, origin: content_items.origin })
        .from(content_items)
        .where(inArray(content_items.content_item_id, unique.slice(i, i + 500)))
        .all(),
    );
  }
  return out;
}

export function previewReplace(db: Db, input: ReplaceOptions & { ids: string[] }): ReplacePreview | { error: string } {
  const re = replacePattern(input);
  if (!re) return { error: "Type the words to find." };
  if (input.find === input.replace) return { error: "The replacement is the same as the words found." };
  const matches: ReplaceMatch[] = [];
  let entries = 0;
  let occurrences = 0;
  let files = 0;
  for (const r of rowsFor(db, input.ids)) {
    const inBody = applyTo(r.body, re, input.replace).count;
    const inTitle = input.titles ? applyTo(r.title, re, input.replace).count : 0;
    if (!inBody && !inTitle) continue;
    if (r.origin === "document_library") {
      files += 1;
      continue;
    }
    entries += 1;
    occurrences += inBody + inTitle;
    if (matches.length >= PREVIEW_MAX) continue;
    matches.push({
      id: r.id,
      title: r.title,
      trust: r.trust,
      version: r.version,
      count: inBody + inTitle,
      context: (inTitle ? contextOf(r.title, re, "title") : null) ?? contextOf(r.body, re, "body")!,
      approved: (APPROVED_TRUST as readonly string[]).includes(r.trust),
    });
  }
  matches.sort((a, b) => Number(b.approved) - Number(a.approved) || b.count - a.count || a.title.localeCompare(b.title));
  return { matches, entries, occurrences, files };
}

export type ReplaceResult =
  | { ok: true; batch_id: string; changed: number; backToReview: number; stale: string[]; message: string }
  | { ok: false; message: string };

/**
 * Writes the replacement into each picked entry at the version the preview showed. An entry
 * someone saved since is left alone and named, so nobody's newer words are overwritten.
 */
export function applyReplace(db: Db, input: ReplaceOptions & { items: Array<{ id: string; version: number }>; note?: string; actor_id: string }): ReplaceResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const re = replacePattern(input);
  if (!re) return { ok: false, message: "Type the words to find." };
  if (!input.items.length) return { ok: false, message: "Pick the entries to change." };
  const batch_id = newBatchId();
  const versions = new Map(input.items.map((i) => [i.id, i.version]));
  const summary = input.replace.trim() ? `Replaced “${input.find.trim()}” with “${input.replace.trim()}”` : `Removed “${input.find.trim()}”`;
  const note = input.note?.trim() ? `${summary}. ${input.note.trim()}` : `${summary}.`;
  let changed = 0;
  let backToReview = 0;
  const stale: string[] = [];
  for (const r of rowsFor(db, [...versions.keys()])) {
    if (r.origin === "document_library") continue;
    if (r.version !== versions.get(r.id)) {
      stale.push(r.title);
      continue;
    }
    const body = applyTo(r.body, re, input.replace).text;
    const title = input.titles ? applyTo(r.title, re, input.replace).text.trim() || r.title : r.title;
    if (body === r.body && title === r.title) continue;
    const result = editContentItem(db, { content_item_id: r.id, title, body, note, base_version: r.version, actor_id: input.actor_id, batch_id });
    if (!result.ok) {
      stale.push(r.title);
      continue;
    }
    changed += 1;
    if (result.demoted) backToReview += 1;
  }
  if (!changed) return { ok: false, message: stale.length ? "Every picked entry changed since the preview. Preview again." : "Nothing changed." };
  const n = (k: number) => `${k.toLocaleString("en-US")} ${k === 1 ? "entry" : "entries"}`;
  return {
    ok: true,
    batch_id,
    changed,
    backToReview,
    stale,
    message: `Changed ${n(changed)}.${backToReview ? ` ${n(backToReview)} went back to review, since the approval covered the old words.` : ""}${stale.length ? ` ${n(stale.length)} changed since the preview and were left alone.` : ""}`,
  };
}
