export function departmentsMeta(rows: { members: unknown[] }[]): string | undefined {
  if (!rows.length) return undefined;
  const all = rows.length === 1 ? "1 department" : `${rows.length} departments`;
  const empty = rows.filter((r) => r.members.length === 0).length;
  if (!empty) return all;
  if (empty === rows.length) return rows.length === 1 ? "1 department, no members yet" : `${all}, none has members yet`;
  return `${empty} of ${all} ${empty === 1 ? "has" : "have"} no members`;
}
