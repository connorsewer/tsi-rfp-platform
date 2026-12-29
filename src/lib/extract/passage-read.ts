import type { document_passages } from "@/lib/domain/schema";
import type { PassageClass } from "@/lib/ai-gateway/task-schemas";

/**
 * Parsing step 2, the pure half. The requirements read hands a model the passages the app cut from
 * a file (step 1) by short id, and takes back only what each one is. These helpers render the
 * passages, cut them into parts the model reads at once, and check every answer against the ids it
 * was given: an answer naming any other passage is refused, and a passage nobody answered for stays
 * unaccounted rather than dropped.
 */

export type PassageRow = typeof document_passages.$inferSelect;

/** "P12": the passage's place in its file, from 1. Stable while the file's passages are. */
export const shortId = (p: Pick<PassageRow, "ordinal">) => `P${p.ordinal + 1}`;

const SHAPE_WORD: Record<string, string> = { heading: "heading", list_item: "list item", paragraph: "paragraph", table_row: "table row", furniture: "page furniture" };

/** A passage's words, as long as a reader needs to say what it is. The row still copies the whole passage. */
const READ_UP_TO = 1_500;

/** A dropdown's choices, as many as a reader needs to see what the cell asks for. */
const DROPDOWN_UP_TO = 20;

/** One line per passage: `[P12; page 4; list item; no. 1; bold title "EXECUTION OF PROPOSAL:"] 1. EXECUTION OF…`. */
export function renderPassage(p: PassageRow): string {
  const s = p.style ?? {};
  const where = p.page ? (p.page_end && p.page_end !== p.page ? `pages ${p.page}–${p.page_end}` : `page ${p.page}`) : p.locator;
  const meta = [
    shortId(p),
    where,
    SHAPE_WORD[p.shape] ?? p.shape,
    p.label ? `no. ${p.label}` : null,
    s.bold ? "bold" : null,
    s.lead ? `bold title "${s.lead}"` : null,
    s.level ? `heading level ${s.level}` : null,
    s.list ? `Word ${s.list.ordered ? "numbered" : "bulleted"} list, level ${s.list.level + 1}, item ${s.list.index}` : null,
    ...(s.choices ?? []).map((c) => `dropdown in ${c.column}: ${c.options.slice(0, DROPDOWN_UP_TO).join(" / ")}${c.options.length > DROPDOWN_UP_TO ? " / …" : ""}`),
  ].filter(Boolean);
  const words = p.text.replace(/\t/g, " | ");
  return `[${meta.join("; ")}] ${words.length > READ_UP_TO ? `${words.slice(0, READ_UP_TO - 1)}…` : words}`;
}

/** A heading the read already met, which a later part's passages may sit under. */
export interface InForce {
  id: string;
  level: number;
  text: string;
}

/** The headings still open after `heading` at its level: deeper ones close. */
export function openHeading(stack: InForce[], heading: InForce): InForce[] {
  return [...stack.filter((h) => h.level < heading.level), heading];
}

/** What a part of the file looks like to the model: the headings in force above it, then its passages. */
export function renderPart(passages: PassageRow[], inForce: InForce[]): string {
  const above = inForce.length
    ? ["Headings already in force above this part (a passage here may name one as its parent):", ...inForce.map((h) => `[${h.id}; heading level ${h.level}] ${h.text}`), "", "This part:"]
    : [];
  return [...above, ...passages.map(renderPassage)].join("\n");
}

/**
 * Cuts a file's passages into parts read in one call: at most `maxPassages` passages and about
 * `maxChars` characters each, never splitting a passage. A table that fits in one part is never cut in
 * two (D-651), so its rows are read under their own headings.
 */
export function parts(passages: PassageRow[], opts: { maxPassages?: number; maxChars?: number } = {}): PassageRow[][] {
  const maxPassages = opts.maxPassages ?? 120;
  const maxChars = opts.maxChars ?? 24_000;
  const out: PassageRow[][] = [];
  let cur: PassageRow[] = [];
  let chars = 0;
  const size = (p: PassageRow) => Math.min(p.text.length, READ_UP_TO) + 40;
  const sizeOf = (ps: PassageRow[]) => ps.reduce((sum, p) => sum + size(p), 0);
  const tables = new Map<number, PassageRow[]>();
  for (const p of passages) if (p.style?.table) tables.set(p.style.table.n, [...(tables.get(p.style.table.n) ?? []), p]);
  for (const p of passages) {
    const n = size(p);
    if (cur.length && (cur.length >= maxPassages || chars + n > maxChars)) {
      const table = tables.get(p.style?.table?.n ?? -1);
      const from = table && table.length <= maxPassages && sizeOf(table) <= maxChars ? cur.indexOf(table[0]) : -1;
      const carried = from > 0 ? cur.splice(from) : [];
      out.push(cur);
      cur = carried;
      chars = sizeOf(carried);
    }
    cur.push(p);
    chars += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

export interface Checked<T> {
  /** One answer per id the part held, at most. */
  accepted: Map<string, T>;
  /** Answers or references that named a passage the part didn't hold, or answered one twice. */
  refused: number;
}

/**
 * The first read's answers, checked against the part: an answer for an id the part didn't hold, or a
 * second answer for one, is refused; a parent outside the part and the headings above it is cleared
 * and counted. So is a `continues` that would merge what the RFP keeps apart: one that doesn't point
 * back at an earlier passage of the part, from a passage carrying its own buyer number, onto a
 * heading, or onto a passage under a different parent. `labels` is each id's buyer number.
 */
export function checkClasses(ids: string[], above: ReadonlySet<string>, answers: PassageClass[], labels: ReadonlyMap<string, string | null> = new Map()): Checked<PassageClass> {
  const order = new Map(ids.map((id, i) => [id, i] as const));
  const accepted = new Map<string, PassageClass>();
  let refused = 0;
  for (const a of answers) {
    if (!order.has(a.id) || accepted.has(a.id)) {
      refused++;
      continue;
    }
    let parent = a.parent;
    if (parent !== null && (parent === a.id || !(order.has(parent) || above.has(parent)))) {
      parent = null;
      refused++;
    }
    const heading_level = a.kind === "heading" ? (a.heading_level ?? 1) : null;
    accepted.set(a.id, { ...a, parent, heading_level });
  }
  // Every answer is in before a join is checked, so the order the model answered in doesn't matter.
  for (const [id, c] of accepted) {
    if (c.continues === null) continue;
    const target = accepted.get(c.continues);
    const ok = target !== undefined && order.get(c.continues)! < order.get(id)! && !labels.get(id) && target.kind !== "heading" && target.parent === c.parent;
    if (!ok) {
      accepted.set(id, { ...c, continues: null });
      refused++;
    }
  }
  return { accepted, refused };
}

/** The second read's answers, checked the same way. */
export function checkKinds<T extends { id: string }>(ids: string[], answers: T[]): Checked<T> {
  const allowed = new Set(ids);
  const accepted = new Map<string, T>();
  let refused = 0;
  for (const a of answers) {
    if (!allowed.has(a.id) || accepted.has(a.id)) refused++;
    else accepted.set(a.id, a);
  }
  return { accepted, refused };
}

/**
 * Follows `continues` back to the passage that starts the requirement: the passages of one row. A
 * passage continuing one that isn't a row (page furniture, unaccounted) starts its own.
 */
export function rowStarts(order: string[], classes: ReadonlyMap<string, Pick<PassageClass, "kind" | "continues">>): Map<string, string> {
  const start = new Map<string, string>();
  for (const id of order) {
    const c = classes.get(id);
    if (!c) continue;
    const prev = c.continues ? start.get(c.continues) : undefined;
    const prevKind = c.continues ? classes.get(c.continues)?.kind : undefined;
    start.set(id, prev && prevKind !== "furniture" && c.kind !== "furniture" ? prev : id);
  }
  return start;
}

/** Whether the two reads disagree on the one thing that decides if a row reaches Draft. */
export function disagree(first: string, second: string | undefined): boolean {
  return second !== undefined && (first === "question") !== (second === "question");
}
