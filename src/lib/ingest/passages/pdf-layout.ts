import { bareMarker, leadingLabel } from "./labels";
import { countChars, type Passage, type PassageShape, type PassageSpan } from "./types";

/**
 * Cuts a PDF's text into passages from where each piece sits on the page and what font it's in.
 * Pure: it takes the text runs pdf.js reports and returns passages, so it is
 * tested without a PDF and any reader that reports runs can use it.
 *
 * What it keeps that page text loses: a list number drawn as its own object (Bonfire draws every
 * "1." after the page's prose, at the height of its item), bold run-in titles, headings, table
 * rows by aligned columns, a sentence carried over a page break, and page furniture (page numbers,
 * repeated headers), which is a passage of its own rather than something dropped.
 *
 * Every run with text lands in exactly one passage; `layoutCheck` in the tests holds it to that.
 */

/** One text-content item from pdf.js, with the font resolved. */
export interface PdfRun {
  /** Index of the item in the page's `getTextContent().items`: the anchor a page's text layer can find again. */
  i: number;
  str: string;
  /** Font name without its subset prefix ("Liberation-Sans-Bold"). */
  font: string;
  bold: boolean;
  size: number;
  /** Baseline origin in PDF user space (y up). */
  x: number;
  y: number;
  w: number;
  /** Not rotated or skewed: rotated text is kept, one run to a line. */
  upright: boolean;
  /** D-311: the key of each U+FFFD in `str`, in order ("Calibri#415"), when the page's glyphs could be matched. Gone once the letters are filled. */
  glyphs?: string[];
}

export interface PdfPageRuns {
  page: number;
  width: number;
  height: number;
  /** The page box's lower edge in user space (usually 0). */
  bottom?: number;
  runs: PdfRun[];
  /** What the page's operators say about scans; absent for pages built by hand (tests, scanned pages read from a picture). */
  signals?: import("./scan-detect").PageSignals;
}

interface Segment {
  x0: number;
  x1: number;
  runs: PdfRun[];
}

interface Line {
  page: number;
  /** Stream position of its first run: lines keep the order the file draws them in. */
  order: number;
  runs: PdfRun[];
  y: number;
  x0: number;
  x1: number;
  size: number;
  marker?: Line;
  furniture?: boolean;
  table?: boolean;
}

interface Block {
  page: number;
  lines: Line[];
  shape: PassageShape;
  /** Left edge of the text after any marker: where a wrapped line goes back to. */
  x0: number;
  size: number;
  /** A marker drawn as its own object, joined back by position. */
  detached?: Line;
  /** Started by a printed label or bullet at the start of its text. */
  labelled: boolean;
  /** Column starts, for a table row. */
  columns?: number[];
  /** A passage carried over from the previous page. */
  carried?: Block;
}

const ws = (s: string) => s.trim() === "";
const right = (r: PdfRun) => r.x + r.w;
/** Ends a sentence, a clause or a list lead-in. */
const CLOSED = /[.?!;:]["”’')\]]*$/;

function lineFrom(page: number, runs: PdfRun[]): Line {
  const body = runs.filter((r) => !ws(r.str));
  const rs = body.length ? body : runs;
  return {
    page,
    order: runs[0].i,
    runs,
    y: rs[0].y,
    x0: Math.min(...rs.map((r) => r.x)),
    x1: Math.max(...rs.map(right)),
    size: Math.max(...rs.map((r) => r.size)),
  };
}

/** Runs in stream order become lines: same baseline, moving right. A run that jumps back left or to another height starts a line. */
function buildLines(page: PdfPageRuns): Line[] {
  const lines: Line[] = [];
  let cur: PdfRun[] = [];
  let pending: PdfRun[] = [];
  /** Where the line being built sits: its baseline, its tallest run, and where its last run ends. */
  let at = null as { y: number; size: number; right: number } | null;
  const onLine = (run: PdfRun, a: { y: number; size: number } | null) => !!a && Math.abs(run.y - a.y) <= 0.4 * Math.max(run.size, a.size);
  for (const run of page.runs) {
    if (ws(run.str)) {
      // Spaces and empty runs belong to whatever line they sit on; one that sits on no line waits for the next.
      if (onLine(run, at)) cur.push(run);
      else pending.push(run);
      continue;
    }
    const same: boolean = run.upright && onLine(run, at) && run.x >= (at?.right ?? 0) - 0.5 * run.size;
    if (!same) {
      if (cur.length) lines.push(lineFrom(page.page, cur));
      cur = [];
      at = null;
    }
    cur.push(...pending, run);
    pending = [];
    at = { y: at ? at.y : run.y, size: Math.max(run.size, at?.size ?? 0), right: right(run) };
    if (!run.upright) {
      // Rotated text is kept one run to a line.
      lines.push(lineFrom(page.page, cur));
      cur = [];
      at = null;
    }
  }
  if (pending.length) {
    if (cur.length) cur.push(...pending);
    else if (lines.length) lines[lines.length - 1].runs.push(...pending);
  }
  if (cur.length) lines.push(lineFrom(page.page, cur));
  return lines;
}

/** Text of a set of runs on one line: a space where the file leaves a gap but draws no space. */
function joinRuns(runs: PdfRun[]): string {
  let out = "";
  let prev: PdfRun | null = null;
  for (const r of runs) {
    const apart = prev && (Math.abs(r.y - prev.y) > 0.4 * r.size || r.x - right(prev) > 0.12 * r.size);
    if (apart && out && !/\s$/.test(out) && !/^\s/.test(r.str)) out += " ";
    out += r.str;
    if (r.str.length) prev = r;
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * A line split where it has a wide gap: the cells of a table row. A gap is empty space wider than
 * 1.25 em, or a space drawn wider than 1.2 em (portal exports fill cell gaps with one wide space;
 * a justified line's spaces stay near 1 em).
 */
function segments(line: Line): Segment[] {
  const runs = [...line.runs].sort((a, b) => a.x - b.x);
  const out: Segment[] = [];
  let gapRun = false;
  for (const r of runs) {
    if (ws(r.str)) {
      if (r.w > 1.2 * r.size) gapRun = true;
      continue;
    }
    const last = out[out.length - 1];
    if (last && !gapRun && r.x - last.x1 <= 1.25 * r.size) {
      last.runs.push(r);
      last.x1 = Math.max(last.x1, right(r));
    } else out.push({ x0: r.x, x1: right(r), runs: [r] });
    gapRun = false;
  }
  return out;
}

const lineText = (line: Line) => joinRuns(line.runs);

/** Two lines whose cells start at the same places, more than one column: rows of one table. */
function aligned(a: Segment[], b: Segment[]): boolean {
  if (!cells(a) || !cells(b)) return false;
  if (Math.abs(a[0].x0 - b[0].x0) > 3) return false;
  return a.slice(1).some((s) => b.slice(1).some((t) => Math.abs(s.x0 - t.x0) <= 3));
}

/** Two or more cells, and not just a bullet or number set off from its words by a tab stop. */
function cells(s: Segment[]): boolean {
  if (s.length < 2) return false;
  return !(s.length === 2 && bareMarker(joinRuns(s[0].runs)));
}

/** Joins each marker drawn as its own object to the line at its height just right of it. */
function attachMarkers(lines: Line[]): Line[] {
  const markers = new Set<Line>();
  for (const m of lines) {
    if (!bareMarker(lineText(m))) continue;
    let best: Line | null = null;
    let bestGap = Infinity;
    for (const t of lines) {
      if (t === m || t.marker || markers.has(t) || bareMarker(lineText(t))) continue;
      if (Math.abs(t.y - m.y) > 0.4 * Math.max(t.size, m.size)) continue;
      const gap = t.x0 - m.x1;
      if (gap < -1 || gap > 8 * m.size) continue;
      if (gap < bestGap) {
        best = t;
        bestGap = gap;
      }
    }
    if (best) {
      best.marker = m;
      markers.add(m);
    }
  }
  return lines.filter((l) => !markers.has(l));
}

const PAGE_NUMBER = /^(page\s*)?#+(\s*(of|\/)\s*#+)?$/i;

/** Page numbers and the header or footer a file repeats on page after page. Kept as passages, marked so nothing reads them as content. */
function markFurniture(pages: { page: PdfPageRuns; lines: Line[] }[]) {
  const band = (p: PdfPageRuns, l: Line) => {
    const y = l.y - (p.bottom ?? 0);
    return y < 0.08 * p.height || y > 0.92 * p.height;
  };
  const key = (l: Line) => lineText(l).replace(/\d+/g, "#").toLowerCase();
  const seen = new Map<string, Set<number>>();
  for (const { page, lines } of pages)
    for (const l of lines) {
      if (!band(page, l) || lineText(l).length > 80) continue;
      const k = key(l);
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k)!.add(page.page);
    }
  const repeated = (k: string) => (seen.get(k)?.size ?? 0) >= Math.max(3, Math.ceil(pages.length * 0.3));
  for (const { page, lines } of pages)
    for (const l of lines) {
      if (!band(page, l) || l.marker) continue;
      const text = lineText(l);
      if (text.length > 80) continue;
      const k = key(l);
      if (PAGE_NUMBER.test(k.trim()) || repeated(k)) l.furniture = true;
    }
}

/** The usual distance between baselines for each font size on a page. */
function pitches(lines: Line[]): (size: number) => number {
  const bySize = new Map<number, number[]>();
  for (let k = 1; k < lines.length; k++) {
    const a = lines[k - 1];
    const b = lines[k];
    if (Math.abs(a.size - b.size) > 0.6) continue;
    const dy = a.y - b.y;
    if (dy < 0.8 * a.size || dy > 2.5 * a.size) continue;
    const s = Math.round(a.size);
    if (!bySize.has(s)) bySize.set(s, []);
    bySize.get(s)!.push(dy);
  }
  return (size) => {
    const ds = bySize.get(Math.round(size));
    if (!ds?.length) return 1.25 * size;
    const sorted = [...ds].sort((x, y) => x - y);
    return sorted[Math.floor(sorted.length / 2)];
  };
}

const bodyRuns = (lines: Line[]) => lines.flatMap((l) => l.runs).filter((r) => !ws(r.str));
const allBold = (runs: PdfRun[]) => runs.length > 0 && runs.every((r) => r.bold);
const firstBodyRun = (l: Line) => l.runs.find((r) => !ws(r.str));

function blockText(b: Block): string {
  if (b.shape === "table_row") {
    return b.lines
      .map((l, k) => {
        const cells = segments(l).map((s) => joinRuns(s.runs));
        if (l.marker) cells.unshift(lineText(l.marker));
        return k === 0 ? cells.join("\t") : ` ${cells.join(" ")}`;
      })
      .join("")
      .trim();
  }
  let out = "";
  b.lines.forEach((l, k) => {
    const t = (l.marker ? `${lineText(l.marker)} ` : "") + lineText(l);
    if (k === 0) out = t;
    // A word broken at the line's end ("non-" / "responsive") joins without a space.
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(t)) out += t;
    else out += ` ${t}`;
  });
  if (b.carried) {
    const rest = blockText(b.carried);
    out = /[A-Za-z]-$/.test(out) && /^[a-z]/.test(rest) ? out + rest : `${out} ${rest}`;
  }
  return out.replace(/[^\S\t]+/g, " ").trim();
}

function blockRuns(b: Block): PdfRun[][] {
  const own = b.lines.flatMap((l) => [...(l.marker?.runs ?? []), ...l.runs]);
  return [own, ...(b.carried ? blockRuns(b.carried) : [])];
}

function ranges(indexes: number[]): [number, number][] {
  const sorted = [...new Set(indexes)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

function spans(b: Block): PassageSpan[] {
  const pages: Block[] = [];
  for (let c: Block | undefined = b; c; c = c.carried) pages.push(c);
  return pages.map((c) => {
    const runs = blockRuns(c)[0];
    const body = runs.filter((r) => !ws(r.str));
    const rs = body.length ? body : runs;
    const box: [number, number, number, number] = [
      Math.min(...rs.map((r) => r.x)),
      Math.min(...rs.map((r) => r.y - 0.25 * r.size)),
      Math.max(...rs.map(right)),
      Math.max(...rs.map((r) => r.y + 0.9 * r.size)),
    ];
    return { page: c.page, runs: ranges(runs.map((r) => r.i)), box: box.map((n) => Math.round(n * 10) / 10) as [number, number, number, number] };
  });
}

/** The font most of the passage's characters are in. */
function mainFont(runs: PdfRun[]): { font: string; size: number } {
  const weight = new Map<string, number>();
  for (const r of runs) weight.set(`${r.font}|${r.size}`, (weight.get(`${r.font}|${r.size}`) ?? 0) + countChars(r.str));
  const [best] = [...weight.entries()].sort((a, b) => b[1] - a[1]);
  const [font, size] = (best?.[0] ?? "|0").split("|");
  return { font, size: Math.round(Number(size) * 10) / 10 };
}

function toPassage(b: Block): Passage {
  const text = blockText(b);
  const all = blockRuns(b).flat().filter((r) => !ws(r.str));
  const body = blockRuns(b)
    .flat()
    .filter((r) => !ws(r.str) && !(b.detached?.runs.includes(r) ?? false));
  const { font, size } = mainFont(all);
  const bold = allBold(all);

  let label: string | null = null;
  let body_start = 0;
  let bullet = false;
  if (b.shape !== "furniture") {
    const found = leadingLabel(text);
    // A table's item number is often a bare whole number in the first cell ("12<tab>Describe ...").
    const cell = b.shape === "table_row" ? /^(\d{1,3})\t/.exec(text) : null;
    if (found) {
      label = found.label;
      bullet = found.bullet;
      body_start = found.end;
    } else if (cell) {
      label = cell[1];
      body_start = cell[0].length;
    }
  }

  // A bold run-in title ("EXECUTION OF PROPOSAL:") at the start of a passage that isn't all bold.
  let lead: string | undefined;
  if (!bold && b.shape !== "furniture") {
    const lead_runs: PdfRun[] = [];
    for (const r of body) {
      if (!r.bold) break;
      lead_runs.push(r);
    }
    if (lead_runs.length && lead_runs.length < body.length) {
      // The title, not the number in front of it: a bold "1." alone is no lead.
      const marker = text.slice(0, body_start).trim();
      let t = joinRuns(lead_runs);
      if (marker && t.startsWith(marker)) t = t.slice(marker.length).trim();
      lead = t.slice(0, 200) || undefined;
    }
  }

  const title_line = lead || bold ? undefined : ownLineTitle(b, text.slice(0, body_start).trim());

  const anchor = spans(b);
  const pages = anchor.map((s) => ("page" in s ? s.page : 0));
  return {
    shape: b.shape,
    text,
    label,
    body_start,
    page: pages[0],
    page_end: pages.length > 1 ? pages[pages.length - 1] : null,
    locator: `page ${pages[0]}`,
    anchor,
    style: { font, size, ...(bold ? { bold } : {}), ...(lead ? { lead } : {}), ...(title_line ? { title_line } : {}), ...(bullet ? { bullet } : {}) },
    chars: countChars(text),
  };
}

/** The most words a title on its own line has. */
/** Small words a sentence can stop on at a line's end, and a title never ends on. */
const OPEN_END = /\b(a|an|and|as|at|by|for|from|in|of|on|or|the|to|with)$/i;
/** The most words a title on its own line has. */
const TITLE_LINE_WORDS = 8;

/**
 * A title on its own short first line, with the item's words on the lines below it
 * ("4. Legal Collections and Post-Judgment Services" / "Describe the criteria…"), as Oakland prints its items.
 * Only the cut is told here; the read decides whether it becomes a heading row (D-427, `runInTitle`).
 */
function ownLineTitle(b: Block, marker: string): string | undefined {
  if (b.shape === "furniture" || b.shape === "table_row" || b.carried || b.lines.length < 2) return undefined;
  const [first, second, ...more] = b.lines;
  let title = lineText(first).trim();
  // The item number printed on the same line is not part of the title.
  if (!first.marker && marker && title.startsWith(marker)) title = title.slice(marker.length).trim();
  const words = title.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > TITLE_LINE_WORDS || CLOSED.test(title) || /,["”’')\]]*$/.test(title)) return undefined;
  if (!/^\p{Lu}/u.test(title) || !/^\p{Lu}/u.test(lineText(second).trim())) return undefined;
  // A sentence that wraps early ("Proposals must be received by" / "November 12…") stops on a small word; a title does not.
  if (OPEN_END.test(title)) return undefined;
  // The widest line below it in the same column: a line beside it (a second column) says nothing about its length.
  const column = [second, ...more].filter((l) => l.x0 < first.x1 && l.x1 > first.x0);
  const widest = Math.max(0, ...column.map((l) => l.x1 - l.x0));
  return first.x1 - first.x0 < 0.75 * widest ? title : undefined;
}

/** Cuts one page's lines into blocks. */
function pageBlocks(lines: Line[]): Block[] {
  const pitch = pitches(lines.filter((l) => !l.furniture));
  const segs = new Map(lines.map((l) => [l, segments(l)]));
  // A table row is a line of several cells whose columns line up with a nearby row (a wrapped cell
  // can sit between two rows).
  const body = lines.filter((l) => !l.furniture);
  body.forEach((l, k) => {
    const near = body.slice(Math.max(0, k - 3), k + 4).filter((n) => n !== l && Math.abs(n.y - l.y) <= 4 * l.size);
    if (near.some((n) => aligned(segs.get(l)!, segs.get(n)!))) l.table = true;
  });

  const blocks: Block[] = [];
  let cur: Block | null = null;
  let prev: Line | null = null;
  const open = (l: Line): Block => {
    const label = l.marker ? null : leadingLabel(lineText(l));
    const b: Block = {
      page: l.page,
      lines: [l],
      shape: l.table ? "table_row" : "paragraph",
      x0: l.x0,
      size: l.size,
      detached: l.marker,
      labelled: !!label,
      ...(l.table ? { columns: segs.get(l)!.map((s) => s.x0) } : {}),
    };
    blocks.push(b);
    return b;
  };

  for (const l of lines) {
    if (l.furniture) {
      blocks.push({ page: l.page, lines: [l], shape: "furniture", x0: l.x0, size: l.size, labelled: false });
      continue;
    }
    if (!cur || !prev) {
      cur = open(l);
      prev = l;
      continue;
    }
    if (continues(cur, prev, l, pitch(l.size), segs)) cur.lines.push(l);
    else cur = open(l);
    prev = l;
  }

  for (const b of blocks) {
    if (b.shape !== "paragraph") continue;
    const runs = bodyRuns(b.lines);
    const withMarkers = [...runs, ...(b.detached?.runs.filter((r) => !ws(r.str)) ?? [])];
    const chars = runs.reduce((n, r) => n + countChars(r.str), 0);
    if (allBold(withMarkers) && b.lines.length <= 4 && chars <= 300) b.shape = "heading";
    else if (b.detached || b.labelled) b.shape = "list_item";
  }
  return blocks;
}

/** Does `l` carry on the passage `cur` (whose last line is `prev`), or start a new one? */
function continues(cur: Block, prev: Line, l: Line, pitch: number, segs: Map<Line, Segment[]>): boolean {
  if (l.marker) return false;
  const dy = prev.y - l.y;
  // Moved up the page, or a blank line's worth of space: a new passage.
  if (dy < -0.5 * l.size || dy > 1.45 * pitch) return false;

  if (cur.shape === "table_row" || l.table) {
    if (!(cur.shape === "table_row" && cur.columns)) return false;
    // A cell that wraps: no text in the first column, the rest under a column of this row.
    const s = segs.get(l)!;
    const cols = cur.columns;
    const underFirst = Math.abs(s[0].x0 - cols[0]) <= 3;
    return !underFirst && s.every((seg) => cols.slice(1).some((c) => Math.abs(seg.x0 - c) <= 3)) && dy <= 1.3 * pitch;
  }
  if (Math.abs(l.size - cur.size) > 0.6) return false;

  const prevText = lineText(prev);
  const text = lineText(l);
  const ended = CLOSED.test(prevText);
  const runs = bodyRuns(cur.lines);
  const withMarker = [...runs, ...(cur.detached?.runs.filter((r) => !ws(r.str)) ?? [])];
  if (leadingLabel(text)) {
    // A line that starts with a number or bullet starts an item after a finished sentence, a heading,
    // an outdent, or an item of its own that started at the same place (the next bullet).
    const sibling = (cur.labelled || !!cur.detached) && Math.abs(l.x0 - cur.lines[0].x0) <= 0.5 * l.size;
    if (ended || sibling || allBold(withMarker) || l.x0 < cur.x0 - 0.5 * l.size) return false;
  }
  // A heading (every character bold, its number too) ends where plain text starts.
  if (allBold(withMarker) && !firstBodyRun(l)?.bold) return false;
  // A bold line after plain text is a new heading, unless the bold carries on over the line break ("[Single" / "Choice]").
  const prevLast = [...prev.runs].reverse().find((r) => !ws(r.str));
  if (allBold(bodyRuns([l])) && !allBold(runs) && !prevLast?.bold) return false;

  if (l.x0 < cur.x0 - 0.6 * l.size) {
    // A first-line indent: the paragraph's second line goes back to the margin.
    const firstLineIndent = cur.lines.length === 1 && !cur.detached && !cur.labelled && !ended;
    if (!firstLineIndent) return false;
    cur.x0 = l.x0;
  }
  if (l.x0 > cur.x0 + 1.5 * l.size && ended) return false;
  // A bullet item hangs: its lines wrap under its words, not under the bullet. A line back at the
  // bullet's own edge is the next paragraph ("• net 10 - SUA" / "For additional information, ...").
  // Numbered items don't get this rule: Bonfire wraps "1.2.2 If your company ..." back to the number.
  const hang = bulletHang(cur);
  if (hang !== null && l.x0 < hang - 0.5 * l.size) return false;
  return true;
}

/** Where the words after a typed bullet start on an item's first line, or null when it isn't a bullet item. */
function bulletHang(b: Block): number | null {
  if (b.detached || !b.labelled) return null;
  const first = b.lines[0];
  const found = leadingLabel(lineText(first));
  if (!found?.bullet) return null;
  const run = first.runs.find((r) => !ws(r.str));
  if (!run) return null;
  // The bullet and its words in one run: place the words by the share of the run's width before them.
  const lead = run.str.length - run.str.trimStart().length;
  const at = run.str.trim().length > 1 ? run.x + (run.w * (lead + found.end)) / run.str.length : first.runs.find((r) => r !== run && !ws(r.str))?.x;
  return at ?? null;
}

/** A passage that ran off the bottom of a page and carries on at the top of the next. */
function carryOver(a: Block, b: Block): boolean {
  if (a.shape !== "paragraph" && a.shape !== "list_item") return false;
  if (b.shape !== "paragraph" || b.labelled || b.detached) return false;
  if (Math.abs(a.size - b.size) > 0.6) return false;
  const lastLine = a.lines[a.lines.length - 1];
  if (Math.abs(b.x0 - a.x0) > 1.5 * b.size && Math.abs(b.x0 - lastLine.x0) > 1.5 * b.size) return false;
  const aText = blockText(a);
  const bText = blockText(b);
  return !CLOSED.test(aText) || /^[a-z]/.test(bText);
}

/** Cuts a PDF's pages into passages, in reading order. */
export function passagesFromPdfRuns(pages: PdfPageRuns[]): Passage[] {
  const withLines = pages.map((page) => ({ page, lines: attachMarkers(buildLines(page)) }));
  markFurniture(withLines);
  const perPage = withLines.map(({ lines }) => pageBlocks(lines));

  // Join a passage carried over a page break into the one it started in. A page with no text
  // (a scan, a blank) breaks the chain; one whose only passage carries on keeps it.
  const lastBody = (bs: Block[]) => [...bs].reverse().find((b) => b.shape !== "furniture");
  const firstBody = (bs: Block[]) => bs.find((b) => b.shape !== "furniture");
  let tail = lastBody(perPage[0] ?? []);
  for (let k = 1; k < perPage.length; k++) {
    const b = firstBody(perPage[k]);
    let end = tail;
    while (end?.carried) end = end.carried;
    if (end && b && end.page === pages[k].page - 1 && carryOver(end, b)) {
      end.carried = b;
      perPage[k] = perPage[k].filter((x) => x !== b);
      tail = lastBody(perPage[k]) ?? tail;
    } else tail = lastBody(perPage[k]);
  }
  return perPage.flat().map(toPassage);
}

/**
 * Runs with text that are in no passage, or in more than one. Zero is the promise; the reader
 * refuses a read that breaks it rather than store passages that lost or repeated words.
 */
export function misplacedRuns(pages: PdfPageRuns[], passages: Passage[]): number {
  const seen = new Map<string, number>();
  for (const p of passages)
    for (const span of p.anchor) {
      if (!("runs" in span)) continue;
      for (const [from, to] of span.runs) for (let i = from; i <= to; i++) seen.set(`${span.page}:${i}`, (seen.get(`${span.page}:${i}`) ?? 0) + 1);
    }
  let bad = 0;
  for (const pg of pages)
    for (const r of pg.runs) {
      const n = seen.get(`${pg.page}:${r.i}`) ?? 0;
      if (r.str.trim() ? n !== 1 : n > 1) bad++;
    }
  return bad;
}
