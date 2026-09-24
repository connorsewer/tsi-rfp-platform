/**
 * The import writes a Word table as one "a | b | c" line per row (library-doc.ts). Two or more
 * such lines with the same number of cells show as a table again; the first row is its header.
 */
export function withTables(text: string): Array<string | string[][]> {
  const lines = text.split("\n");
  // A row whose last cell is empty ends in " |" once the answer is trimmed.
  const cells = (l: string) => (l.includes(" | ") ? (l.endsWith(" |") ? `${l} ` : l).split(" | ").map((c) => c.trim()) : null);
  const out: Array<string | string[][]> = [];
  let prose: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const first = cells(lines[i]);
    let j = i + 1;
    while (first && j < lines.length && cells(lines[j])?.length === first.length) j++;
    if (first && j - i >= 2) {
      if (prose.length) out.push(prose.join("\n"));
      prose = [];
      out.push(lines.slice(i, j).map((l) => cells(l)!));
      i = j;
    } else {
      prose.push(lines[i]);
      i++;
    }
  }
  if (prose.join("").trim()) out.push(prose.join("\n"));
  return out;
}
