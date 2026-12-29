/**
 * D-463 merged cells in D-278 lines: a cell exactly `<` joins its left neighbour, `^` the cell above;
 * a writer's lone `<` or `^` is stored `\<` or `\^`. A merge is a rectangle that never joins the
 * header row to the body. `readSpans` is the only reader; covered cells read empty, so readers that
 * ignore `merges` see the table as before. Readers that draw a table take `rowSlots`.
 */

/** A merged cell: its first row and column, and how many columns and rows it covers. */
export interface Merge {
  row: number;
  col: number;
  across: number;
  down: number;
}

const LEFT = "<";
const UP = "^";

/** A raw cell's words with its mark read: a mark is empty, an escaped mark is the character. */
export function cellWords(raw: string): string {
  return raw === LEFT || raw === UP ? "" : raw === `\\${LEFT}` || raw === `\\${UP}` ? raw.slice(1) : raw;
}

/** Stored cells (marks and all, rows padded) as words and merges; `header` keeps row 1 apart. */
export function readSpans(raw: readonly (readonly string[])[], header: boolean): { rows: string[][]; merges: Merge[] } {
  const width = Math.max(1, ...raw.map((r) => r.length));
  const grid = raw.map((r) => Array.from({ length: width }, (_, c) => r[c] ?? ""));
  const owner: Array<Array<[number, number] | null>> = grid.map((r) => r.map(() => null));
  grid.forEach((r, i) =>
    r.forEach((cell, c) => {
      const from = cell === LEFT && c > 0 ? owner[i][c - 1] : cell === UP && i > 0 && !(header && i === 1) ? owner[i - 1][c] : null;
      owner[i][c] = from ?? (cell === LEFT || cell === UP ? null : [i, c]);
    }),
  );
  const groups = new Map<string, Array<[number, number]>>();
  owner.forEach((r, i) =>
    r.forEach((o, c) => {
      if (!o) return;
      const key = `${o[0]},${o[1]}`;
      groups.set(key, [...(groups.get(key) ?? []), [i, c]]);
    }),
  );
  const merges: Merge[] = [];
  for (const places of groups.values()) {
    if (places.length < 2) continue;
    const [row, col] = places[0];
    const across = Math.max(...places.map(([, c]) => c)) - col + 1;
    const down = Math.max(...places.map(([i]) => i)) - row + 1;
    const square = across * down === places.length && places.every(([i, c]) => i >= row && c >= col);
    if (square) merges.push({ row, col, across, down });
  }
  return { rows: grid.map((r) => r.map(cellWords)), merges };
}

/** The cells as stored: words with a lone `<` or `^` escaped, and each merge's covered places marked. */
export function writeSpans(rows: readonly (readonly string[])[], merges: readonly Merge[]): string[][] {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const out = rows.map((r) => Array.from({ length: width }, (_, c) => {
    const words = r[c] ?? "";
    return words === LEFT || words === UP ? `\\${words}` : words;
  }));
  for (const m of merges)
    for (let i = m.row; i < m.row + m.down && i < out.length; i++)
      for (let c = m.col; c < m.col + m.across && c < width; c++) if (i !== m.row || c !== m.col) out[i][c] = i === m.row ? LEFT : UP;
  return out;
}

/** A drawn place: a cell and its reach, or a cell from above that this row continues (Word vMerge). */
export type Slot = { kind: "cell"; col: number; text: string; across: number; down: number } | { kind: "below"; col: number; across: number };

/** A table's rows as drawn, left to right: the cells that start in each row, and the cells reaching down into it. */
export function rowSlots(t: { rows: readonly (readonly string[])[]; merges: readonly Merge[] }): Slot[][] {
  const width = Math.max(1, ...t.rows.map((r) => r.length));
  const at = (i: number, c: number) => t.merges.find((m) => i >= m.row && i < m.row + m.down && c >= m.col && c < m.col + m.across);
  return t.rows.map((r, i) => {
    const slots: Slot[] = [];
    for (let c = 0; c < width; ) {
      const m = at(i, c);
      if (!m) slots.push({ kind: "cell", col: c, text: r[c] ?? "", across: 1, down: 1 });
      else if (m.row === i) slots.push({ kind: "cell", col: c, text: r[c] ?? "", across: m.across, down: m.down });
      else slots.push({ kind: "below", col: c, across: m.across });
      c += m ? m.across : 1;
    }
    return slots;
  });
}

/** Cells with colspan and rowspan, placed in each row's first free column, as stored cells with marks. */
export function placeCells(rows: ReadonlyArray<ReadonlyArray<{ text: string; across: number; down: number }>>): string[][] {
  const grid: Array<Array<string | undefined>> = rows.map(() => []);
  rows.forEach((r, i) => {
    let c = 0;
    for (const cell of r) {
      while (grid[i][c] !== undefined) c++;
      for (let dr = 0; dr < cell.down && i + dr < grid.length; dr++)
        for (let dc = 0; dc < cell.across; dc++) grid[i + dr][c + dc] = dr === 0 && dc === 0 ? (cell.text === LEFT || cell.text === UP ? `\\${cell.text}` : cell.text) : dr === 0 ? LEFT : UP;
      c += cell.across;
    }
  });
  const width = Math.max(1, ...grid.map((r) => r.length));
  return grid.map((r) => Array.from({ length: width }, (_, c) => r[c] ?? ""));
}

/** Rows as Word writes them (gridSpan, vMerge) as words and merges. */
export function fromRuns(rows: ReadonlyArray<ReadonlyArray<{ text: string; across: number; joinsAbove: boolean }>>, header: boolean): { rows: string[][]; merges: Merge[] } {
  const escaped = (text: string) => (text === LEFT || text === UP ? `\\${text}` : text);
  const marked = rows.map((r) => r.flatMap((cell) => (cell.joinsAbove ? Array.from({ length: cell.across }, () => UP) : [escaped(cell.text), ...Array.from({ length: cell.across - 1 }, () => LEFT)])));
  return readSpans(marked, header);
}
