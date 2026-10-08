/**
 * How a section is named in a sentence (client-safe): its number as the RFP prints it, with
 * "section" before a bare one ("3.3", "section 4"), else its title in quotes.
 */
export function sectionName(s: { label: string | null; title: string | null }): string {
  if (s.label) return s.label.includes(".") ? s.label : `section ${s.label}`;
  const t = s.title ?? "";
  return `“${t.length > 48 ? `${t.slice(0, 47).trimEnd()}…` : t}”`;
}
