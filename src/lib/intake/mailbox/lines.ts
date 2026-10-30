import type { ImportSummary } from "./import";

/** What Import emails and Check mailbox hand back to the page: the counts and a line per email. */
export interface MailboxActResult {
  ok: boolean;
  error?: string;
  imported: number;
  duplicates: number;
  failed: number;
  lines: Array<{ name: string; status: "imported" | "duplicate" | "failed"; detail: string; intake_event_id?: string }>;
  warnings?: string[];
  /** Where Check mailbox read from, for the result line. */
  source?: string;
}

export const importedIds = (summary: ImportSummary) => summary.results.flatMap((r) => (r.status === "imported" && r.intake_event_id ? [r.intake_event_id] : []));

export function resultLines(summary: ImportSummary): MailboxActResult["lines"] {
  return summary.results.map((r) =>
    r.status === "imported"
      ? { name: r.name, status: r.status, detail: r.subject ?? "No subject", intake_event_id: r.intake_event_id }
      : r.status === "duplicate"
        ? { name: r.name, status: r.status, detail: r.subject ?? "No subject", intake_event_id: r.existing_intake_event_id }
        : { name: r.name, status: r.status, detail: r.error },
  );
}

/** One sentence for an import, as Ask's card says it (D-218): how many came in, were already there, or couldn't be read. */
export function importLine(summary: Pick<ImportSummary, "imported" | "duplicates" | "failed">): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    summary.imported ? `Imported ${n(summary.imported, "email", "emails")} into Intake` : "No email was imported",
    summary.duplicates ? `${n(summary.duplicates, "was", "were")} already there` : null,
    summary.failed ? `${n(summary.failed, "could not", "could not")} be read` : null,
  ].filter(Boolean);
  return `${parts.join(", ")}.${summary.imported ? " Each is read as it arrives." : ""}`;
}
