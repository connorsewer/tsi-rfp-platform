/**
 * D-433. The name a person or an expert reads for a row. A row with the buyer's number shows it
 * ("1.10", restored). A row without one is named after the nearest numbered row above it, in
 * document order, with a letter for its kind and a count of that letter since the number:
 * "3.2 · Q1" is the first unnumbered question after 3.2. With nothing numbered above, the name is
 * the letter and count alone ("Q1"). A heading with no number has no name, is not counted, and is
 * not an anchor.
 *
 * Names are worked out when a page reads: never stored, never sorted on, and never printed in
 * anything the buyer receives (src/lib/export/ may not import this file or row-name-db.ts;
 * export/buyer-names.test.ts checks the output too). Names are not unique (sections that restart at 1 give two "1 · Q1"),
 * so every picker and act keys on the row id.
 */

/** Letters that never read as 1 in a mono face (Design, 8 Nov): no I, no L. */
export const ROW_LETTER = { question: "Q", instruction: "N", lead_in: "P", boilerplate: "B" } as const;

/** What a Signet name looks like inside any text; buyer outputs must never match it. */
export const SIGNET_NAME = / · [QNPB]\d+\b/;

export interface NamedRow {
  requirement_id: string;
  kind: string;
  source_label: string | null;
}

/** A heading the reader stored as "H2" carries a level, not a number. */
const ownNumber = (r: NamedRow, fix: (l: string | null) => string | null): string | null => {
  const l = fix(r.source_label?.trim() || null);
  if (!l) return null;
  return r.kind === "heading" && /^H\d$/.test(l) ? null : l;
};

/** The parts of a name, so a cell can mute Signet's part. `own` null means Signet named it. */
export interface RowNameParts {
  anchor: string | null;
  own: string | null;
  /** "Q1"; null on a numbered row and on an unnumbered heading. */
  counted: string | null;
}

export const joinName = (p: RowNameParts): string | null => p.own ?? (p.counted ? (p.anchor ? `${p.anchor} · ${p.counted}` : p.counted) : null);

/** Every row's name parts, for rows given in document order (removed rows left out by the caller). */
export function rowNameParts(rows: readonly NamedRow[], fix: (l: string | null) => string | null = (l) => l): Map<string, RowNameParts> {
  const out = new Map<string, RowNameParts>();
  let anchor: string | null = null;
  let counts: Record<string, number> = {};
  for (const r of rows) {
    const own = ownNumber(r, fix);
    if (own) {
      anchor = own;
      counts = {};
      out.set(r.requirement_id, { anchor: null, own, counted: null });
      continue;
    }
    const letter = ROW_LETTER[r.kind as keyof typeof ROW_LETTER];
    if (!letter) {
      out.set(r.requirement_id, { anchor: null, own: null, counted: null });
      continue;
    }
    counts[letter] = (counts[letter] ?? 0) + 1;
    out.set(r.requirement_id, { anchor, own: null, counted: `${letter}${counts[letter]}` });
  }
  return out;
}

/** Every row's name; an unnumbered heading is left out. */
export function rowNames(rows: readonly NamedRow[], fix?: (l: string | null) => string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, p] of rowNameParts(rows, fix)) {
    const n = joinName(p);
    if (n) out.set(id, n);
  }
  return out;
}

/** Find on a list: "3.2 Q1" finds "3.2 · Q1" (the dot is not typed). */
export const nameForFind = (name: string) => name.replace(/ · /g, " ").toLowerCase();

/** A picker's line for a row: its name and its first words, so two "1 · Q1" rows can be told apart (Design, 8 Nov). */
export function pickerLabel(name: string, text: string, max = 60): string {
  const words = text.replace(/\s+/g, " ").trim();
  return `${name}: ${words.length > max ? `${words.slice(0, max).replace(/\s+\S*$/, "")}…` : words}`;
}
