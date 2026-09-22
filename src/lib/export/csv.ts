/** One CSV cell. A leading = + - @ (or tab, CR) makes a spreadsheet run the cell as a formula, so prefix a quote (A20). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /["\r\n,]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
