import type { Db } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { effectiveFacts, sourceLabel, type FactRow } from "./numbers";

/**
 * WO-governance item 6. The facts table as the number check reads it: overlay
 * rows marked pending sign-off, next to the registry row each one supersedes.
 */

export interface RegistryViewRow {
  fact_id: string;
  label: string;
  value_text: string;
  unit: string | null;
  /** "registry" or e.g. "D1 overlay, pending sign-off". */
  source: string;
  governance: string;
  note: string | null;
  pending_sign_off: boolean;
  /** Set on an overlay row: the registry row it replaced. */
  supersedes: { fact_id: string; value_text: string } | null;
  /** Set on a registry row an overlay replaced. */
  superseded_by: { fact_id: string; value_text: string } | null;
}

const view = (row: FactRow): RegistryViewRow => ({
  fact_id: row.fact_id,
  label: row.label,
  value_text: row.value_text,
  unit: row.unit,
  source: sourceLabel(row),
  governance: row.governance,
  note: row.note,
  pending_sign_off: /pending/i.test(row.governance),
  supersedes: null,
  superseded_by: null,
});

export function registryOverlayView(db: Db): RegistryViewRow[] {
  const rows = db.select().from(facts_registry).all();
  const byId = new Map(rows.map((r) => [r.fact_id, view(r)] as const));
  for (const { fact, superseded } of effectiveFacts(rows)) {
    if (!superseded) continue;
    byId.get(fact.fact_id)!.supersedes = { fact_id: superseded.fact_id, value_text: superseded.value_text };
    byId.get(superseded.fact_id)!.superseded_by = { fact_id: fact.fact_id, value_text: fact.value_text };
  }
  // Overlay rows first: they are the ones waiting on a person.
  return [...byId.values()].sort((a, b) => Number(b.pending_sign_off) - Number(a.pending_sign_off) || a.label.localeCompare(b.label));
}
