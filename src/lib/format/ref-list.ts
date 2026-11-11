/** "2. Key dates (4), 4.1, 4.2, ..." A section that holds several open rows is named once, with its count. */
export function refList(refs: string[], shown = 5): string {
  const counts = new Map<string, number>();
  for (const r of refs) counts.set(r, (counts.get(r) ?? 0) + 1);
  const names = [...counts].map(([r, n]) => (n > 1 ? `${r} (${n})` : r));
  // "1.01, 1.02 and 3 more", never a trailing "..." that doubles up with the sentence's full stop.
  const more = names.length - shown;
  return more > 0 ? `${names.slice(0, shown).join(", ")} and ${more} more` : names.join(", ");
}
