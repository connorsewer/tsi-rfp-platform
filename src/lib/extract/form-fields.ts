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
const wordCount = (t: string) => t.split(/\s+/).filter(Boolean).length;
/** The question the cells before the last hold must be a sentence or more, and longer than the field. */
const QUESTION_WORDS = 8;

/**
 * A row shaped as one field of a form question: the cells before the last hold the question (a sentence
 * or more), and the last cell is short beside it, the field. A category column ("Security ⇥ Describe…")
 * or an empty first cell is not this shape: there the last cell is the question itself.
 */
function fieldShape(text: string): { question: string; field: string } | null {
  const cells = cellsOf(text);
  if (cells.length < 2) return null;
  const field = cells[cells.length - 1];
  const question = cells.slice(0, -1).filter(Boolean).join(" ");
  const q = wordCount(question);
  if (!field || q < QUESTION_WORDS || wordCount(field) >= q) return null;
  return { question: cells.slice(0, -1).join("\t"), field };
}

/** Two rows of one form question that ask for different fields: the same question, a different field. */
export function otherFieldsOfOneQuestion(a: string, b: string): boolean {
  const [x, y] = [fieldShape(a), fieldShape(b)];
  return !!x && !!y && x.question === y.question && x.field !== y.field;
}

export function formFields(rows: ReadonlyArray<{ id: string; text: string }>): Map<string, FormField> {
  const byQuestion = new Map<string, Array<{ id: string; field: string }>>();
  for (const r of rows) {
    const shape = fieldShape(r.text);
    if (shape) byQuestion.set(shape.question, [...(byQuestion.get(shape.question) ?? []), { id: r.id, field: shape.field }]);
  }
  const out = new Map<string, FormField>();
  for (const [question, group] of byQuestion) {
    if (new Set(group.map((g) => g.field)).size < 2) continue;
    const words = question.split("\t").filter(Boolean).join(" ");
    for (const g of group) out.set(g.id, { field: g.field, question: words });
  }
  return out;
}
