/**
 * Rows of one form question: a buyer's workbook asks one long question and lists its fields beside it,
 * one row each ("1 ⇥ Please identify one individual… ⇥ Position Title-Contact Information"). Cut to two
 * lines, every such row reads the same, because the field comes last. For each row that shares its
 * question with another row but names a different field, this gives the field and the question apart,
 * so the list can show the field first.
 */
export interface FormField {
  /** The field this row asks for: the last cell. */
  field: string;
  /** The question the rows share: the cells before it. */
  question: string;
}

const cellsOf = (text: string) => text.split("\t").map((c) => c.trim());

/** Two rows of one form question that ask for different fields: every cell but the last the same, the last different. */
export function otherFieldsOfOneQuestion(a: string, b: string): boolean {
  const [x, y] = [cellsOf(a), cellsOf(b)];
  return x.length >= 2 && x.length === y.length && x.slice(0, -1).join("\t") === y.slice(0, -1).join("\t") && x[x.length - 1] !== y[y.length - 1];
}

export function formFields(rows: ReadonlyArray<{ id: string; text: string }>): Map<string, FormField> {
  const byQuestion = new Map<string, Array<{ id: string; cells: string[] }>>();
  for (const r of rows) {
    const cells = cellsOf(r.text);
    if (cells.length < 2 || !cells[cells.length - 1]) continue;
    const key = cells.slice(0, -1).join("\t");
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), { id: r.id, cells }]);
  }
  const out = new Map<string, FormField>();
  for (const group of byQuestion.values()) {
    if (new Set(group.map((g) => g.cells[g.cells.length - 1])).size < 2) continue;
    for (const g of group) out.set(g.id, { field: g.cells[g.cells.length - 1], question: g.cells.slice(0, -1).filter(Boolean).join(" ") });
  }
  return out;
}
