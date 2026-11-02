import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { refineLibrary } from "@/lib/retrieve/refine";
import { plainText } from "@/lib/text/rich";
import { editContentItem } from "./edit";
import { replaceEntry, type ActResult } from "./entry-acts";
import { isRetired } from "@/lib/domain/trust-sets";
import { recordEvent } from "@/lib/domain/events";
import { sentSinceCached, usedOf } from "./used";

/**
 * D-072. Two library entries side by side, the words that differ marked, and the
 * four ways a person settles the pair: keep one (the other is retired as replaced by it, D-068),
 * keep both (they stay apart from now on, and the refine pass stops pairing them), or merge
 * (the kept entry gets the merged words as a new version, which goes back to review, and the
 * other is retired as replaced by it). Folds and conflict marks are recomputed from cached
 * verdicts, so no model is called.
 */


export interface Segment {
  text: string;
  /** Words the other side doesn't have. */
  changed: boolean;
}

export interface CompareSide {
  id: string;
  title: string;
  trust_status: string;
  version: number;
  usage_count: number | null;
  updated: string | null;
  owner_id: string | null;
  /** The stored words, with their light marks, for the merge editor. */
  raw: string;
  /** The plain words the marks are worked out on. */
  text: string;
  segments: Segment[];
}

export type Relation = { kind: "conflict"; probability: number } | { kind: "folded"; into: string } | { kind: "kept_separate" } | { kind: "none" };

export interface Comparison {
  a: CompareSide;
  b: CompareSide;
  relation: Relation;
  /** Past this many words a side the difference isn't marked. */
  too_long: boolean;
  retired: boolean;
}

/** Past this, word marks would take too long to work out on each view. */
const DIFF_MAX_WORDS = 2_500;

const tokens = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];
const norm = (t: string) => t.toLowerCase().replace(/[.,;:!?()"“”‘’']/g, "");

/** Marks the words on each side that the other doesn't have (longest common run of words). */
export function wordDiff(left: string, right: string): { a: Segment[]; b: Segment[]; too_long: boolean } {
  const ta = tokens(left);
  const tb = tokens(right);
  const wa = ta.filter((t) => !/^\s+$/.test(t));
  const wb = tb.filter((t) => !/^\s+$/.test(t));
  if (wa.length > DIFF_MAX_WORDS || wb.length > DIFF_MAX_WORDS) return { a: [{ text: left, changed: false }], b: [{ text: right, changed: false }], too_long: true };
  const n = wa.length;
  const m = wb.length;
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = norm(wa[i]) === norm(wb[j]) ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const keepA = new Array<boolean>(n).fill(false);
  const keepB = new Array<boolean>(m).fill(false);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (norm(wa[i]) === norm(wb[j])) {
      keepA[i++] = true;
      keepB[j++] = true;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  const build = (all: string[], keep: boolean[]): Segment[] => {
    // Each word's mark; a space is marked only between two marked words, so a changed phrase reads as one run.
    let k = 0;
    const marks = all.map((t) => (/^\s+$/.test(t) ? null : !keep[k++]));
    const out: Segment[] = [];
    all.forEach((t, i) => {
      const changed = marks[i] ?? (!!marks[i - 1] && !!marks[i + 1]);
      const last = out.at(-1);
      if (last && last.changed === changed) last.text += t;
      else out.push({ text: t, changed });
    });
    return out;
  };
  return { a: build(ta, keepA), b: build(tb, keepB), too_long: false };
}

type Refine = { duplicate_of?: string; conflicts_with?: Array<{ id: string; probability: number }> };
const metaOf = (row: { metadata: unknown }) => (row.metadata ?? {}) as { refine?: Refine; refine_keep_separate?: string[]; responsive_updated?: string; edited_in_app?: { at?: string } };

function relationOf(a: typeof content_items.$inferSelect, b: typeof content_items.$inferSelect): Relation {
  const ma = metaOf(a);
  const mb = metaOf(b);
  if (ma.refine_keep_separate?.includes(b.content_item_id) || mb.refine_keep_separate?.includes(a.content_item_id)) return { kind: "kept_separate" };
  const c = ma.refine?.conflicts_with?.find((x) => x.id === b.content_item_id) ?? mb.refine?.conflicts_with?.find((x) => x.id === a.content_item_id);
  if (c) return { kind: "conflict", probability: c.probability };
  if (ma.refine?.duplicate_of === b.content_item_id) return { kind: "folded", into: b.content_item_id };
  if (mb.refine?.duplicate_of === a.content_item_id) return { kind: "folded", into: a.content_item_id };
  return { kind: "none" };
}

export function comparePair(db: Db, a_id: string, b_id: string): Comparison | null {
  if (a_id === b_id) return null;
  const read = (id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get();
  const a = read(a_id);
  const b = read(b_id);
  if (!a || !b) return null;
  const ta = plainText(a.content_text_or_reference ?? "");
  const tb = plainText(b.content_text_or_reference ?? "");
  const d = wordDiff(ta, tb);
  const sent = sentSinceCached(db);
  const side = (r: typeof a, text: string, segments: Segment[]): CompareSide => ({
    id: r.content_item_id,
    title: r.title,
    trust_status: r.trust_status,
    version: r.version,
    // D-256: Responsive's count plus each bid sent since, the Library's Used.
    usage_count: usedOf(r, sent.get(r.content_item_id)).total || r.usage_count,
    updated: metaOf(r).edited_in_app?.at ?? metaOf(r).responsive_updated ?? null,
    owner_id: r.owner_id,
    raw: r.content_text_or_reference ?? "",
    text,
    segments,
  });
  return { a: side(a, ta, d.a), b: side(b, tb, d.b), relation: relationOf(a, b), too_long: d.too_long, retired: isRetired(a.trust_status) || isRetired(b.trust_status) };
}

export type PairAct = "keep_a" | "keep_b" | "keep_both" | "merge";

function keptApart(db: Db, a: string, b: string) {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    const row = db.select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, x)).get();
    if (!row) continue;
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const kept = new Set([...((meta.refine_keep_separate as string[] | undefined) ?? []), y]);
    db.update(content_items).set({ metadata: { ...meta, refine_keep_separate: [...kept] } }).where(eq(content_items.content_item_id, x)).run();
  }
}

/** What paired the two: the refine pass's fold or conflict mark, else one answer family (D-048). */
function pairKind(db: Db, c: Comparison): "conflict" | "folded" | "variant" | null {
  if (c.relation.kind === "conflict" || c.relation.kind === "folded") return c.relation.kind;
  const main = (id: string) => (db.select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, id)).get()?.metadata as { family?: { main_id?: string } } | undefined)?.family?.main_id;
  const a = main(c.a.id);
  return a && a === main(c.b.id) ? "variant" : null;
}

/** Settles a pair. `a` is the entry the page was opened from; merge writes the merged words to it. */
export async function resolvePair(db: Db, input: { a: string; b: string; act: PairAct; actor_id: string; merged_text?: string; base_version?: number }): Promise<ActResult> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const c = comparePair(db, input.a, input.b);
  if (!c) return { ok: false, message: "Those two entries cannot be compared." };
  if (c.retired) return { ok: false, message: "One of these entries is already retired. Open it to change its trust status." };
  const title = (s: CompareSide) => `“${s.title.trim().replace(/[.?!:;]+$/, "")}”`;
  let result: ActResult;
  switch (input.act) {
    case "keep_a":
    case "keep_b": {
      const [keep, drop] = input.act === "keep_a" ? [c.a, c.b] : [c.b, c.a];
      result = replaceEntry(db, { content_item_id: drop.id, replacement_id: keep.id, note: "Compared side by side.", actor_id: input.actor_id });
      if (result.ok) result = { ok: true, message: `Kept ${title(keep)}; the other is marked replaced by it.` };
      break;
    }
    case "keep_both": {
      const relation = pairKind(db, c);
      keptApart(db, c.a.id, c.b.id);
      recordEvent(db, {
        correlation_id: randomUUID(),
        event_type: "content.edited",
        actor_type: "user",
        actor_id: input.actor_id,
        related_object_type: "content_item",
        related_object_id: c.a.id,
        reason: "Compared side by side: both answers stay, and they are no longer paired as duplicates or conflicts.",
        // Which cleanup flag the pair settled, for the entry's cleanup record.
        metadata: { kept_separate_from: [c.b.id], ...(relation ? { relation } : {}) },
      });
      result = { ok: true, message: "Kept both. The library check will not pair them again." };
      break;
    }
    case "merge": {
      const text = input.merged_text?.trim();
      if (!text) return { ok: false, message: "Write the merged answer first." };
      const edit = editContentItem(db, { content_item_id: c.a.id, body: text, actor_id: input.actor_id, base_version: input.base_version, note: `Merged with ${title(c.b)} after comparing side by side.` });
      if (!edit.ok && edit.message !== "Nothing changed, so no version was written.") return edit;
      const replaced = replaceEntry(db, { content_item_id: c.b.id, replacement_id: c.a.id, note: "Merged into it after comparing side by side.", actor_id: input.actor_id });
      if (!replaced.ok) return replaced;
      result = {
        ok: true,
        message: edit.ok ? `Merged into ${title(c.a)} as version ${edit.version}${edit.demoted ? ", back in review since the approval covered the old words" : ""}. The other is marked replaced by it.` : `Kept ${title(c.a)} as it is; the other is marked replaced by it.`,
      };
      break;
    }
  }
  // Folds and conflict marks follow at once, from cached verdicts (no model calls).
  if (result.ok) await refineLibrary(db, null);
  return result;
}
