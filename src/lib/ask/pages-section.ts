/**
 * D-184. The heading of the manual's page list, which is compiled from the views. A stored replay
 * is keyed on the manual without the list and keeps the list's hash beside it (`eval/replay.ts`),
 * so adding a page to the list no longer moves every stored step.
 */
export const PAGES_HEADING = "# Other pages";

/** D-184. A manual's text with its page list taken out (`⟨pages⟩` in its place), and the list. Null for text with no page list. */
export function splitPages(text: string): { core: string; pages: string } | null {
  const at = text.indexOf(`\n${PAGES_HEADING}\n`);
  if (at < 0) return null;
  const from = at + PAGES_HEADING.length + 2;
  const next = text.indexOf("\n\n# ", from);
  const to = next < 0 ? text.length : next;
  return { core: `${text.slice(0, from)}⟨pages⟩${text.slice(to)}`, pages: text.slice(from, to) };
}
