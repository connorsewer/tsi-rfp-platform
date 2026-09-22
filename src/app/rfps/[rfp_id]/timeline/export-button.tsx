"use client";

import { Button } from "@/components/ui/button";

export interface ExportRow {
  sequence: number;
  event_at: string;
  event_type: string;
  actor_type: string;
  actor_id: string;
  previous_state: string | null;
  new_state: string | null;
  reason: string | null;
  correlation_id: string;
  related_object_type: string | null;
  related_object_id: string | null;
  provider: string | null;
  model_id: string | null;
  tokens: number | null;
  cost_usd: number | null;
}

const BASE_COLUMNS = [
  "sequence",
  "event_at",
  "event_type",
  "actor_type",
  "actor_id",
  "previous_state",
  "new_state",
  "reason",
  "correlation_id",
  "related_object_type",
  "related_object_id",
] as const satisfies readonly (keyof ExportRow)[];

const RUN_COLUMNS = ["provider", "model_id", "tokens", "cost_usd"] as const satisfies readonly (keyof ExportRow)[];

/** A leading = + - @ makes a spreadsheet treat the cell as a formula, so quote and prefix it. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /["\n,]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Exports exactly the rows on screen, filters included — no second query, no surprise. */
export function TimelineExport({ rows, rfpId, withAiRuns }: { rows: readonly ExportRow[]; rfpId: string; withAiRuns: boolean }) {
  function download() {
    const columns = withAiRuns ? [...BASE_COLUMNS, ...RUN_COLUMNS] : BASE_COLUMNS;
    const csv = [columns.join(","), ...rows.map((row) => columns.map((column) => cell(row[column])).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `timeline-${rfpId.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={download} disabled={rows.length === 0}>
      Export CSV
      <span className="sr-only"> of the {rows.length} events shown</span>
    </Button>
  );
}
