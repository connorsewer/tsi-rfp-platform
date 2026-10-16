/**
 * The letter's two typed clauses finish sentences the template starts: "The pages that follow lay
 * out how TSI will …" and "[Client] is working to …". What a person types often reads as its own
 * sentence ("Keep revenue moving … delays."), which the template's own full stop then doubles. As a
 * clause it drops its closing stop and lowers a capital that only starts the sentence; a name or an
 * acronym at the start ("TSI", "PULSE", "DebtNext") keeps its capitals. Shared by the fill and the
 * page's preview, so both read the same.
 */
export function asClause(typed: string): string {
  const t = typed.trim().replace(/[\s.!;:,]+$/, "");
  return /^[A-Z][a-z]+(?![A-Za-z])/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
}
