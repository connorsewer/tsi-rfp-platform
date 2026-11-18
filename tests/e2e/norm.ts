import type { Page } from "@playwright/test";

/**
 * The backstop for plan PR 7 (ruling C16): a table says its column's usual value once. The Table primitive does the
 * work at runtime (`TableHead norm`, `TableNorm`, `columnNorm` in components/ui/table.tsx); this only catches a table
 * that forgot to. It runs on the fixture, so it sees what the fixture holds, no more.
 *
 * A column of 8 or more rows on screen where one value fills more than 80% of them is a repeat, unless its header
 * says the norm (`data-norm`), its cells mark it (`data-slot="table-norm"`; one marked cell exempts the whole column), or
 * ALLOWED names it with a reason. An editable cell counts by what it holds (D-394): a picker by the words on its button, a
 * text box by its value, a native select by its chosen option.
 */
const MIN_ROWS = 8;
const SHARE = 0.8;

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
    ({ allowed, MIN_ROWS, SHARE }) => {
      const out: { table: string; column: string; value: string; rows: string }[] = [];
      const shown = (el: Element) => getComputedStyle(el).display !== "none";
      // D-394 (E-35): an editable cell says its value too: a text box's words, a native select's chosen option, beside the
      // words a picker's button shows (innerText). A typed value is a repeat like any other.
      const said = (c: HTMLTableCellElement) => {
        const boxes = Array.from(c.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select")).filter(shown);
        // A native select's innerText is every option; only the chosen one is what the cell says.
        const words = boxes.reduce((t, el) => (el instanceof HTMLSelectElement ? t.replace(el.innerText, "") : t), c.innerText);
        const typed = boxes.map((el) => (el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.text ?? "") : el.value));
        return [words, ...typed].join(" ").trim().replace(/\s+/g, " ");
      };
      for (const table of Array.from(document.querySelectorAll<HTMLTableElement>("#main table"))) {
        const heads = Array.from(table.tHead?.rows[0]?.cells ?? []);
        const rows = Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => shown(r) && r.cells.length === heads.length);
        heads.forEach((th, i) => {
          // A column a person changes in place (data-picker, tables.md › Picker cells, D-449) shows its value on every row.
          if (!shown(th) || th.hasAttribute("data-norm") || th.hasAttribute("data-picker")) return;
          const column = th.innerText.trim();
          if (!column || allowed.includes(column)) return;
          const cells = rows.map((r) => r.cells[i]);
          if (cells.length < MIN_ROWS || cells.some((c) => c.querySelector('[data-slot="table-norm"]'))) return;
          const counts = new Map<string, number>();
          for (const c of cells) {
            const v = said(c);
            if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
          }
          const [value, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
          if (n / cells.length > SHARE) out.push({ table: table.getAttribute("aria-label") ?? "table", column, value, rows: `${n} of ${cells.length}` });
        });
      }
      return out;
    },
    { allowed, MIN_ROWS, SHARE }
  );
}
