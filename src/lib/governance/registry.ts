import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { facts_registry, requirements, response_items } from "@/lib/domain/schema";
import { APP_SOURCE } from "@/lib/facts/terms";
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
  source: row.source === APP_SOURCE ? "added in the app" : sourceLabel(row),
  governance: row.governance,
  // Audit W-16: rows loaded before the wording changed still say "for the demo".
  note: row.note?.replace(/\s*for the demo/gi, "") ?? null,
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

// ------------------------------------------------------ Write › Facts registry (WO-UI-25)

export type ProofKind = "verified" | "external_safe" | "needs_verification" | "pending" | "other";

export interface Proof {
  kind: ProofKind;
  label: string;
  /** Who must sign off a pending row, read from its governance text ("pending Budish sign-off"). */
  approver: string | null;
}

/** The registry's Proof status column (and the overlay's pending text) in the words the page uses. */
export function proofOf(row: Pick<RegistryViewRow, "governance" | "pending_sign_off">): Proof {
  const g = row.governance.trim().toLowerCase();
  if (row.pending_sign_off) {
    const who = /pending\s+([A-Z][\w'-]+)\s+sign-?off/.exec(row.governance)?.[1] ?? null;
    return { kind: "pending", label: who ? `Pending approval: ${who}` : "Pending approval", approver: who };
  }
  if (g === "verified" || g === "approved") return { kind: "verified", label: "Verified", approver: null };
  if (g === "external-safe" || g === "external_safe") return { kind: "external_safe", label: "External-safe", approver: null };
  if (/needs[-_ ]verification/.test(g)) return { kind: "needs_verification", label: "Needs verification", approver: null };
  return { kind: "other", label: row.governance ? row.governance[0].toUpperCase() + row.governance.slice(1).replace(/[-_]/g, " ") : "No proof status", approver: null };
}

export interface FactUse {
  requirement_id: string;
  label: string;
  /** The worst number-check verdict this answer got against the fact. */
  verdict: "green" | "amber" | "red" | "blocked";
}

const RANK = { green: 0, amber: 1, red: 2, blocked: 3 } as const;

/** Facts the RFP's current answers' number checks resolved to, with the answers that cite each. */
export function factUsage(db: Db, rfp_id: string): Map<string, FactUse[]> {
  const all = db
    .select({ requirement_id: response_items.requirement_id, version: response_items.version, flags: response_items.governance_flags, label: requirements.source_label, ordinal: requirements.ordinal })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(eq(response_items.rfp_id, rfp_id))
    .all();
  const current = new Map<string, (typeof all)[number]>();
  for (const r of all) if ((current.get(r.requirement_id)?.version ?? 0) < r.version) current.set(r.requirement_id, r);

  const out = new Map<string, FactUse[]>();
  for (const a of current.values()) {
    const worst = new Map<string, FactUse["verdict"]>();
    for (const f of a.flags) {
      if (f.kind !== "number_check" || !f.fact_id) continue;
      const was = worst.get(f.fact_id);
      if (!was || RANK[f.verdict] > RANK[was]) worst.set(f.fact_id, f.verdict);
    }
    for (const [fact_id, verdict] of worst) {
      const list = out.get(fact_id) ?? out.set(fact_id, []).get(fact_id)!;
      list.push({ requirement_id: a.requirement_id, label: a.label ?? `Requirement ${a.ordinal + 1}`, verdict });
    }
  }
  for (const list of out.values()) list.sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true }));
  return out;
}
