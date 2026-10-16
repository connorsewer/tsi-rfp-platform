/**
 * The letter's two typed clauses finish sentences the template starts: "The pages that follow lay
 * out how TSI will …" and "[Client] is working to …". What a person types often reads as its own
 * sentence ("Keep revenue moving … delays."), which the template's own full stop then doubles. As a
 * clause it drops its closing stop, and a verb that opens it loses the capital it had only as the
 * sentence's start ("Keep" reads "keep"). Any other first word keeps its capital, since it may be a
 * name ("Medicaid members", "FAU", "DebtNext"). Shared by the fill and the page's preview, so both
 * read the same.
 */
const OPENING_VERBS = new Set(
  "achieve accelerate address bring build capture close collect consolidate cut deliver enhance ensure expand grow handle help improve increase keep lift lower maintain manage maximize meet minimize modernize move offer optimize partner prevent protect provide raise recover reduce replace resolve retain return run secure serve simplify speed strengthen streamline support take transition".split(" "),
);

export function asClause(typed: string): string {
  const t = typed.trim().replace(/[\s.!;:,]+$/, "");
  const first = /^[A-Z][a-z]+(?![A-Za-z])/.exec(t)?.[0];
  return first && OPENING_VERBS.has(first.toLowerCase()) ? t[0].toLowerCase() + t.slice(1) : t;
}
