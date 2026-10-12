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
