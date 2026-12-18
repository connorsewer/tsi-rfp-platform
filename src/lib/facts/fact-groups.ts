import type { RegistryRow } from "./registry-list";

/** D-637: a section as Library › Facts draws it: its name, and its rows that the filters and find leave, in the sort asked for. */
export interface SectionGroup {
  section_id: string;
  name: string;
  rows: RegistryRow[];
  /** Every fact in it, shown or not, for the line an empty section says. */
  total: number;
}

/**
 * Library › Facts's groups, in the order the page draws them (D-553, D-637): the certification facts (TSI U.S.'s set),
 * then each section the team made, in its order, then every other fact. `rows` are already filtered and sorted;
 * each group keeps that order. A certification is never in a section. Pure, so the page and its tests read one rule.
 */
export function factGroups(rows: readonly RegistryRow[], sections: ReadonlyArray<{ section_id: string; name: string; fact_ids: readonly string[] }>) {
  const certification = (r: RegistryRow) => !!(r.certification || r.certification_list);
  const inSection = new Map(sections.flatMap((s) => s.fact_ids.map((id) => [id, s.section_id] as const)));
  const certifications = rows.filter(certification);
  const placed = (r: RegistryRow) => !certification(r) && !r.certification_elsewhere && inSection.has(r.fact_id);
  const groups: SectionGroup[] = sections.map((s) => ({ section_id: s.section_id, name: s.name, total: s.fact_ids.length, rows: rows.filter((r) => placed(r) && inSection.get(r.fact_id) === s.section_id) }));
  const others = rows.filter((r) => !certification(r) && !r.certification_elsewhere && !inSection.has(r.fact_id));
  return { certifications, sections: groups, others };
}
