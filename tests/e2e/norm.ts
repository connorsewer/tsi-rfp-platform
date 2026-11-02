import type { Page } from "@playwright/test";

/**
 * The backstop for plan PR 7 (ruling C16): a table says its column's usual value once. The Table primitive does the
 * work at runtime (`TableHead norm`, `TableNorm`, `columnNorm` in components/ui/table.tsx); this only catches a table
 * that forgot to. It runs on the fixture, so it sees what the fixture holds, no more.
 *
 * D-357 (X-25): a column of 3 or more rows on screen where one value fills all but one or two of them (and more than half)
 * is a repeat, unless its header
 * says the norm (`data-norm`), its cells mark it (`data-slot="table-norm"`; one marked cell exempts the whole column), or
 * ALLOWED names it with a reason.
 */
const MIN_ROWS = 3;
/** How many rows may differ from the repeated value; more than this and the column is a real mix. */
const OTHERS = 2;

/** Columns that may repeat, by header word, each with why. */
export const ALLOWED: Record<string, string> = {
  Label: "Identity: each row's own label, never a value to summarise.",
  Field: "Identity: each row's own name.",
  Requirement: "Identity: the words of the row itself.",
  "Cited by": "Identity: which answer cites the entry; on a small RFP one answer can cite every row.",
};

export type Repeat = { table: string; column: string; value: string; rows: string };

export async function findRepeats(page: Page): Promise<Repeat[]> {
  const allowed = Object.keys(ALLOWED);
  return page.evaluate(
    ({ allowed, MIN_ROWS, OTHERS }) => {
      const out: { table: string; column: string; value: string; rows: string }[] = [];
      const shown = (el: Element) => getComputedStyle(el).display !== "none";
      for (const table of Array.from(document.querySelectorAll<HTMLTableElement>("#main table"))) {
        const heads = Array.from(table.tHead?.rows[0]?.cells ?? []);
        const rows = Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => shown(r) && r.cells.length === heads.length);
        heads.forEach((th, i) => {
          if (!shown(th) || th.hasAttribute("data-norm")) return;
          const column = th.innerText.trim();
          if (!column || allowed.includes(column)) return;
          const cells = rows.map((r) => r.cells[i]);
          if (cells.length < MIN_ROWS || cells.some((c) => c.querySelector('[data-slot="table-norm"]'))) return;
          const counts = new Map<string, number>();
          for (const c of cells) {
            const v = c.innerText.trim().replace(/\s+/g, " ");
            if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
          }
          const [value, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
          if (n * 2 > cells.length && cells.length - n <= OTHERS) out.push({ table: table.getAttribute("aria-label") ?? "table", column, value, rows: `${n} of ${cells.length}` });
        });
      }
      return out;
    },
    { allowed, MIN_ROWS, OTHERS }
  );
}
