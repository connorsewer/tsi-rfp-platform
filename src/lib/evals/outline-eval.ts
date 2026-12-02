import fs from "node:fs";
import { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import { readOutline } from "@/lib/extract/outline-read";
import {
  DELIVERABLE_KINDS,
  FIXED_PART_TYPES,
  OUTLINE_ITEM_KINDS,
} from "@/lib/response/kinds";

/**
 * The eval for the outline read (AI-TASK-048), written before the read exists.
 *
 * A case is a small RFP package (`evals/outline/cases.json`): its files and its passages in order, with ids,
 * and what the RFP asks TSI to send. That is a list of deliverables (the Word narrative, the buyer's
 * spreadsheet, a buyer's form, a portal...) and, in each, the response outline: its items in output order,
 * with the passages each answer must answer. The read under test returns the same shape, by ids only
 * (`OutlineRead`); the Response outline design's stage 4 turns it into the first outline.
 *
 * Items are matched by their words: an expected item names the words that must all appear in the read's
 * words for that item ("Tab E" and "Minimum Qualifications"), case and punctuation aside. Kind, parent,
 * order, print words and covered passages are then scored only on matched items, so one missed item costs
 * recall once, not every score. Covers are compared over an item and everything under it, so an answer
 * placed one level deeper than labeled still counts.
 */

export const OUTLINE_DIR = "evals/outline";

/** What the read returns: per deliverable, a flat list of items that form a tree by `parent`. */
export const OutlineReadSchema = z.strictObject({
  deliverables: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(DELIVERABLE_KINDS),
      /** The buyer's name for it ("Technical Proposal", "Attachment F, Financial Proposal Form"). */
      name: z.string(),
      /** The package file it comes from when the buyer supplied it; null when TSI makes it or it is not in the files. */
      file: z.string().nullable(),
      /** D-575: the format rule the RFP states for it, or null. */
      format: z.strictObject({ font: z.string().nullable(), min_size_pt: z.number().nullable(), line_spacing: z.number().nullable(), margins_in: z.number().nullable(), all_text: z.boolean().optional(), unsure: z.boolean().optional() }).nullable().optional(),
      items: z.array(
        z.strictObject({
          id: z.string(),
          kind: z.enum(OUTLINE_ITEM_KINDS),
          words: z.string(),
          print_words: z.boolean(),
          parent: z.string().nullable(),
          order: z.number(),
          covers: z.array(z.string()),
          fixed_type: z.enum(FIXED_PART_TYPES).nullable(),
        }),
      ),
    }),
  ),
});
export type OutlineRead = z.infer<typeof OutlineReadSchema>;

const ExpectedItem = z.strictObject({
  key: z.string(),
  /** Every one of these must appear in the read's words for the item to match. */
  match: z.array(z.string()).min(1),
  /** The kinds that count as right; more than one where the RFP leaves it open. */
  kind: z.array(z.enum(OUTLINE_ITEM_KINDS)).min(1),
  parent: z.string().nullable(),
  /** The passages this item, or the answers under it, must answer. */
  covers: z.array(z.string()).optional(),
  /** Set only where the RFP's own words say whether the asked words are printed. */
  print_words: z.boolean().optional(),
  fixed_type: z.array(z.enum(FIXED_PART_TYPES)).optional(),
  /** Why a label allows more than one reading, so an honest label can be told from a loosened one. */
  why: z.string().optional(),
});

const ExpectedDeliverable = z.strictObject({
  key: z.string(),
  match: z.array(z.string()).min(1),
  kind: z.array(z.enum(DELIVERABLE_KINDS)).min(1),
  /** The package file, or null where TSI makes it or the RFP names a form that is not in the files. */
  file: z.string().nullable(),
  /** The passages answered anywhere in this deliverable, whatever the items. */
  covers: z.array(z.string()).optional(),
  /** D-575: the format rule the RFP states for it, or null where it states none. Left out: not scored. */
  format: z.strictObject({ font: z.string().nullable(), min_size_pt: z.number().nullable(), line_spacing: z.number().nullable(), margins_in: z.number().nullable(), all_text: z.boolean().optional(), unsure: z.boolean().optional() }).nullable().optional(),
  /** In output order among siblings. */
  items: z.array(ExpectedItem),
});

const CaseSchema = z.strictObject({
  slug: z.string(),
  note: z.string(),
  files: z.array(z.strictObject({ name: z.string(), type: z.string() })),
  passages: z.array(
    z.strictObject({
      id: z.string(),
      file: z.string(),
      page: z.number().optional(),
      text: z.string(),
    }),
  ),
  expect: z.strictObject({ deliverables: z.array(ExpectedDeliverable) }),
});
export type OutlineCase = z.infer<typeof CaseSchema>;

/** Loads the cases and checks that every id they name is real, so a typo fails here, not as a low score. */
export function loadOutlineCases(
  file = `${OUTLINE_DIR}/cases.json`,
): OutlineCase[] {
  const cases = z
    .strictObject({ note: z.string(), cases: z.array(CaseSchema) })
    .parse(JSON.parse(fs.readFileSync(file, "utf8"))).cases;
  for (const c of cases) checkCase(c);
  return cases;
}

export function checkCase(c: OutlineCase): void {
  const passages = new Set<string>();
  for (const p of c.passages) {
    if (passages.has(p.id))
      throw new Error(`${c.slug}: passage ${p.id} is listed twice`);
    if (!c.files.some((f) => f.name === p.file))
      throw new Error(
        `${c.slug}: passage ${p.id} names file "${p.file}", which is not in files`,
      );
    passages.add(p.id);
  }
  const keys = new Set<string>();
  for (const d of c.expect.deliverables) {
    if (keys.has(d.key))
      throw new Error(`${c.slug}: key ${d.key} is used twice`);
    keys.add(d.key);
    if (d.file !== null && !c.files.some((f) => f.name === d.file))
      throw new Error(
        `${c.slug}: deliverable ${d.key} names file "${d.file}", which is not in files`,
      );
    for (const id of d.covers ?? [])
      if (!passages.has(id))
        throw new Error(
          `${c.slug}: deliverable ${d.key} covers ${id}, which is not a passage`,
        );
    const items = new Set<string>();
    for (const i of d.items) {
      if (keys.has(i.key))
        throw new Error(`${c.slug}: key ${i.key} is used twice`);
      keys.add(i.key);
      if (i.parent !== null && !items.has(i.parent))
        throw new Error(
          `${c.slug}: item ${i.key} has parent ${i.parent}, which is not an earlier item of ${d.key}`,
        );
      items.add(i.key);
      for (const id of i.covers ?? [])
        if (!passages.has(id))
          throw new Error(
            `${c.slug}: item ${i.key} covers ${id}, which is not a passage`,
          );
    }
  }
}

/** A ratio with its parts, so a sum over cases stays exact; `value` is null when nothing was scored. */
export interface Ratio {
  hit: number;
  of: number;
  value: number | null;
}

export interface OutlineScore {
  cases: number;
  /** Cases with no read to score: they are left out of every ratio. */
  not_read: string[];
  /** Expected deliverables the read found (by words), and read deliverables that match none expected. */
  deliverable_recall: Ratio;
  deliverable_precision: Ratio;
  /** On matched deliverables: kind right, and file right (null included). */
  deliverable_kind: Ratio;
  deliverable_file: Ratio;
  item_recall: Ratio;
  /** Matched items over read items, leaving out items inside a matched item. */
  item_precision: Ratio;
  /** Read items inside a matched item that match no label: left out of precision, counted here so extra answers stay visible. */
  items_under_match: number;
  /** On matched items. */
  item_kind: Ratio;
  item_parent: Ratio;
  /** Pairs of matched siblings in the expected order. */
  item_order: Ratio;
  print_words: Ratio;
  fixed_type: Ratio;
  /** Passage ids covered, over labeled items (each with everything under it) and labeled deliverables. */
  covers_recall: Ratio;
  covers_precision: Ratio;
  /** D-575: on matched deliverables whose label states a format (or none): each field read right, font in any case. */
  format: Ratio;
  misses: string[];
}

const ratio = (): Ratio => ({ hit: 0, of: 0, value: null });
const add = (r: Ratio, hit: boolean | number, of = 1) => {
  r.hit += typeof hit === "number" ? hit : hit ? 1 : 0;
  r.of += of;
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9.']+/g, " ")
    .trim();
/** True when every match word appears in the words, as whole words (so "Tab E" does not match "Tab EF"). */
export function wordsMatch(words: string, match: string[]): boolean {
  const hay = ` ${norm(words)} `;
  return match.every((m) => hay.includes(` ${norm(m)} `));
}

type ReadDeliverable = OutlineRead["deliverables"][number];
type ReadItem = ReadDeliverable["items"][number];

/** Each item's covers with all of its descendants'. */
function subtreeCovers(items: ReadItem[]): Map<string, Set<string>> {
  const kids = new Map<string | null, ReadItem[]>();
  for (const i of items) kids.set(i.parent, [...(kids.get(i.parent) ?? []), i]);
  const out = new Map<string, Set<string>>();
  const walk = (i: ReadItem, seen: Set<string>): Set<string> => {
    if (out.has(i.id)) return out.get(i.id)!;
    if (seen.has(i.id)) return new Set(); // a cycle in the read: count what was reached
    seen.add(i.id);
    const all = new Set(i.covers);
    for (const k of kids.get(i.id) ?? [])
      for (const id of walk(k, seen)) all.add(id);
    out.set(i.id, all);
    return all;
  };
  for (const i of items) walk(i, new Set());
  return out;
}

/** Answer items in the item's subtree, the item included. */
function subtreeAnswers(items: ReadItem[], root: ReadItem): ReadItem[] {
  const kids = new Map<string | null, ReadItem[]>();
  for (const i of items) kids.set(i.parent, [...(kids.get(i.parent) ?? []), i]);
  const out: ReadItem[] = [];
  const seen = new Set<string>();
  const walk = (i: ReadItem) => {
    if (seen.has(i.id)) return;
    seen.add(i.id);
    if (i.kind === "answer") out.push(i);
    for (const k of kids.get(i.id) ?? []) walk(k);
  };
  walk(root);
  return out;
}

function scoreCovers(s: OutlineScore, want: string[], got: Set<string>) {
  const w = new Set(want);
  add(s.covers_recall, [...w].filter((id) => got.has(id)).length, w.size);
  add(s.covers_precision, [...got].filter((id) => w.has(id)).length, got.size);
}

/** Scores one case's read against its labels, adding into `s`. */
type Format = NonNullable<OutlineRead["deliverables"][number]["format"]>;
const FORMAT_FIELDS = ["font", "min_size_pt", "line_spacing", "margins_in"] as const;
/** Each format field counts once: a rule read where none is stated, or missed where one is, counts every field wrong. */
function scoreFormat(s: OutlineScore, where: string, want: Format | null, got: Format | null) {
  for (const f of FORMAT_FIELDS) {
    const w = want?.[f] ?? null;
    const g = got?.[f] ?? null;
    const ok = typeof w === "string" && typeof g === "string" ? w.trim().toLowerCase() === g.trim().toLowerCase() : w === g;
    add(s.format, ok);
    if (!ok) s.misses.push(`${where}: format ${f} ${g ?? "none"}, expected ${w ?? "none"}`);
  }
  // Whether the RFP leaves the rule open counts only where the label says.
  for (const f of ["all_text", "unsure"] as const) {
    if (want?.[f] === undefined) continue;
    const ok = (got?.[f] ?? false) === want[f];
    add(s.format, ok);
    if (!ok) s.misses.push(`${where}: format ${f} ${got?.[f] ?? false}, expected ${want[f]}`);
  }
}

export function scoreCase(
  s: OutlineScore,
  c: OutlineCase,
  read: OutlineRead,
): void {
  const usedD = new Set<string>();
  for (const want of c.expect.deliverables) {
    const got = read.deliverables.find(
      (d) => !usedD.has(d.id) && wordsMatch(d.name, want.match),
    );
    add(s.deliverable_recall, !!got);
    if (!got) {
      s.misses.push(`${c.slug}: no deliverable "${want.match.join(" ")}"`);
      add(s.item_recall, 0, want.items.length);
      for (const i of want.items)
        if (i.covers?.length) add(s.covers_recall, 0, new Set(i.covers).size);
      if (want.covers?.length)
        add(s.covers_recall, 0, new Set(want.covers).size);
      continue;
    }
    usedD.add(got.id);
    const kindOk = want.kind.includes(got.kind);
    add(s.deliverable_kind, kindOk);
    if (!kindOk)
      s.misses.push(
        `${c.slug} ${want.key}: kind ${got.kind}, expected ${want.kind.join(" or ")}`,
      );
    add(s.deliverable_file, got.file === want.file);
    if (got.file !== want.file)
      s.misses.push(
        `${c.slug} ${want.key}: file ${got.file ?? "none"}, expected ${want.file ?? "none"}`,
      );

    if (want.format !== undefined) scoreFormat(s, `${c.slug} ${want.key}`, want.format, got.format ?? null);

    const covers = subtreeCovers(got.items);
    if (want.covers) {
      const all = new Set<string>();
      for (const i of got.items)
        if (i.kind === "answer" || i.kind === "grid")
          for (const id of i.covers) all.add(id);
      scoreCovers(s, want.covers, all);
    }

    // Match items in expected order, each read item at most once.
    const matched = new Map<string, ReadItem>();
    const usedI = new Set<string>();
    for (const wi of want.items) {
      const gi = got.items.find(
        (i) => !usedI.has(i.id) && wordsMatch(i.words, wi.match),
      );
      add(s.item_recall, !!gi);
      if (!gi) {
        s.misses.push(`${c.slug} ${want.key}: no item "${wi.match.join(" ")}"`);
        if (wi.covers?.length) add(s.covers_recall, 0, new Set(wi.covers).size);
        continue;
      }
      usedI.add(gi.id);
      matched.set(wi.key, gi);
      const k = wi.kind.includes(gi.kind);
      add(s.item_kind, k);
      if (!k)
        s.misses.push(
          `${c.slug} ${wi.key}: kind ${gi.kind}, expected ${wi.kind.join(" or ")}`,
        );
      const wantParent = wi.parent === null ? null : matched.get(wi.parent)?.id;
      // A parent that was itself missed cannot be checked.
      if (wi.parent === null || wantParent !== undefined) {
        add(s.item_parent, gi.parent === wantParent);
        if (gi.parent !== wantParent)
          s.misses.push(`${c.slug} ${wi.key}: under the wrong item`);
      }
      if (wi.print_words !== undefined) {
        const answers = subtreeAnswers(got.items, gi);
        for (const a of answers.length ? answers : [gi]) {
          add(s.print_words, a.print_words === wi.print_words);
          if (a.print_words !== wi.print_words)
            s.misses.push(
              `${c.slug} ${wi.key}: print words ${a.print_words}, expected ${wi.print_words}`,
            );
        }
      }
      // A fixed part's type is scored only where the read made it a fixed part; its kind is scored above.
      if (wi.fixed_type && gi.kind === "fixed_part") {
        const ok =
          gi.fixed_type !== null && wi.fixed_type.includes(gi.fixed_type);
        add(s.fixed_type, ok);
        if (!ok)
          s.misses.push(
            `${c.slug} ${wi.key}: fixed part ${gi.fixed_type ?? "none"}, expected ${wi.fixed_type.join(" or ")}`,
          );
      }
      if (wi.covers) scoreCovers(s, wi.covers, covers.get(gi.id) ?? new Set());
    }
    // Precision: a read item counts against it only when nothing above it matched a label, since the labels
    // name the outline's frame and leave the answers inside a matched section to the read.
    const byId = new Map(got.items.map((i) => [i.id, i]));
    const underMatch = (i: ReadItem) => {
      const seen = new Set<string>();
      for (
        let p = i.parent;
        p !== null && !seen.has(p);
        p = byId.get(p)?.parent ?? null
      ) {
        if (usedI.has(p)) return true;
        seen.add(p);
      }
      return false;
    };
    const judged = got.items.filter((i) => usedI.has(i.id) || !underMatch(i));
    add(s.item_precision, usedI.size, judged.length);
    s.items_under_match += got.items.length - judged.length;
    for (const i of judged)
      if (!usedI.has(i.id))
        s.misses.push(
          `${c.slug} ${want.key}: item "${i.words}" matches no label`,
        );

    // Order: every pair of matched siblings (same expected parent) in the expected order.
    const byParent = new Map<string | null, string[]>();
    for (const wi of want.items)
      if (matched.has(wi.key))
        byParent.set(wi.parent, [...(byParent.get(wi.parent) ?? []), wi.key]);
    for (const keys of byParent.values())
      for (let a = 0; a < keys.length; a++)
        for (let b = a + 1; b < keys.length; b++) {
          const ok = matched.get(keys[a])!.order < matched.get(keys[b])!.order;
          add(s.item_order, ok);
          if (!ok)
            s.misses.push(`${c.slug}: ${keys[b]} comes before ${keys[a]}`);
        }
  }
  add(s.deliverable_precision, usedD.size, read.deliverables.length);
  for (const d of read.deliverables)
    if (!usedD.has(d.id))
      s.misses.push(`${c.slug}: deliverable "${d.name}" matches no label`);
}

/** Scores every case; `readFor` returns null for a case with no read (it is listed, not scored). */
export function runOutlineEval(
  cases: OutlineCase[],
  readFor: (c: OutlineCase) => OutlineRead | null,
): OutlineScore {
  const s: OutlineScore = {
    cases: cases.length,
    not_read: [],
    deliverable_recall: ratio(),
    deliverable_precision: ratio(),
    deliverable_kind: ratio(),
    deliverable_file: ratio(),
    item_recall: ratio(),
    item_precision: ratio(),
    items_under_match: 0,
    item_kind: ratio(),
    item_parent: ratio(),
    item_order: ratio(),
    print_words: ratio(),
    fixed_type: ratio(),
    covers_recall: ratio(),
    covers_precision: ratio(),
    format: ratio(),
    misses: [],
  };
  for (const c of cases) {
    const read = readFor(c);
    if (!read) {
      s.not_read.push(c.slug);
      continue;
    }
    scoreCase(s, c, OutlineReadSchema.parse(read));
  }
  for (const v of Object.values(s))
    if (v && typeof v === "object" && "of" in v)
      (v as Ratio).value = (v as Ratio).of
        ? (v as Ratio).hit / (v as Ratio).of
        : null;
  return s;
}

/** The labels as a read, so a perfect read scores 1 everywhere (the scorer's own check, and a template for the read). */
export function labelsAsRead(c: OutlineCase): OutlineRead {
  return {
    deliverables: c.expect.deliverables.map((d) => ({
      id: d.key,
      kind: d.kind[0],
      name: d.match.join(" "),
      file: d.file,
      format: d.format ?? null,
      items: d.items.map((i) => ({
        id: i.key,
        kind: i.kind[0],
        words: i.match.join(" "),
        print_words: i.print_words ?? false,
        parent: i.parent,
        order: d.items.filter((x) => x.parent === i.parent).indexOf(i),
        covers: i.covers ?? [],
        fixed_type: i.fixed_type?.[0] ?? null,
      })),
    })),
  };
}

/** One case's read through the outline reader, timed; `read` is null when it has no stored output. */
export interface CaseRead {
  read: OutlineRead | null;
  refused: { ids: number; parents: number };
  ms: number;
}

/**
 * Reads every case with the outline reader (AI-TASK-048) through `gatewayFor`, the extraction eval's replay
 * gateway in practice, so a re-run costs nothing until the prompt or the cases change.
 */
export async function readCases(
  cases: OutlineCase[],
  gatewayFor: (db: Db) => Pick<AiGateway, "generate">,
): Promise<Map<string, CaseRead>> {
  const out = new Map<string, CaseRead>();
  for (const c of cases) {
    const db = openDb(":memory:");
    const t0 = Date.now();
    const r = await readOutline(
      gatewayFor(db),
      { files: c.files, passages: c.passages },
      { rfp_id: null, correlation_id: `outline-eval-${c.slug}` },
    );
    const ms = Date.now() - t0;
    if (r.status !== "read") {
      out.set(c.slug, { read: null, refused: { ids: 0, parents: 0 }, ms });
      continue;
    }
    out.set(c.slug, {
      read: {
        deliverables: r.deliverables.map((d) => ({
          id: d.id,
          kind: d.kind,
          name: d.name,
          file: d.file,
          format: d.format ? { font: d.format.font, min_size_pt: d.format.min_size_pt, line_spacing: d.format.line_spacing, margins_in: d.format.margins_in, all_text: d.format.all_text, unsure: d.format.unsure } : null,
          items: d.items,
        })),
      },
      refused: r.refused,
      ms,
    });
  }
  return out;
}
