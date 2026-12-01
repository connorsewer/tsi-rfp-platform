import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_certifications, facts_registry, requirements, response_items } from "@/lib/domain/schema";
import { CERTIFICATIONS_LABEL } from "./certifications-fact";
import { APP_SOURCE } from "@/lib/facts/terms";
import { hasNoSource } from "@/lib/facts/source";
import { sourceLabel } from "./numbers";
import { effectiveFacts, type FactRow } from "@/lib/facts/resolve";
import { rowNamer } from "@/lib/extract/row-name";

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
  /** D-579: the value was set in the app with nothing said on where it comes from (`hasNoSource`). */
  no_source: boolean;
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
  // Rows loaded before the wording changed still say "for the demo".
  note: row.note?.replace(/\s*for the demo/gi, "") ?? null,
  pending_sign_off: /pending/i.test(row.governance),
  no_source: hasNoSource(row),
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


/**
 * D-511. The facts people work with: one row per fact, the one in force. A registry row an overlay
 * replaced stays in the table, so the import and older links still find it, but no list shows it.
 */
export function factsInForce(db: Db): RegistryViewRow[] {
  // D-553: once there is one fact per certification, the old one-line list (the overlay's and the KB's) is retired the same way.
  const listRetired = !!db.select({ id: fact_certifications.fact_id }).from(fact_certifications).get();
  return registryOverlayView(db).filter((r) => !r.superseded_by && !(listRetired && r.label === CERTIFICATIONS_LABEL));
}

export type ProofKind = "verified" | "external_safe" | "needs_verification" | "pending" | "other";

export interface Proof {
  kind: ProofKind;
  label: string;
  /** Who must sign off a pending row, read from its governance text ("pending Budish sign-off"). */
  approver: string | null;
}

const FIGURE_RED = /^("[^"]*" is not what the registry says for ([^:]+): registry says .+?)( \([^()]*\))?\.((?: It supersedes the registry row, which says [^.]+\.)?)$/;

/**
 * Cohesion pick D2 (10-26): one proof word per fact. A figure check stores the fact's proof as it
 * stood when the answer was checked ("D1 overlay, pending sign-off"), so a fact signed off since kept
 * reading "waiting for sign-off" on From RFPs and the expert page while Facts said Verified. This
 * puts the registry's word now in its place: "pending sign-off" or "needs verification" while Facts
 * says so, nothing once it is settled. A source that isn't the registry ("kept for this RFP") stays.
 */
export function withCurrentProof(db: Db): <F extends { kind: string; verdict: string; detail: string }>(flags: F[]) => F[] {
  let byLabel: Map<string, RegistryViewRow> | null = null;
  return (flags) =>
    flags.map((f) => {
      const m = f.kind === "number_check" && f.verdict === "red" ? FIGURE_RED.exec(f.detail) : null;
      if (!m || (m[3] && !/registry|overlay/i.test(m[3]))) return f;
      byLabel ??= new Map(registryOverlayView(db).filter((r) => !r.superseded_by).map((r) => [r.label, r] as const));
      const row = byLabel.get(m[2]);
      if (!row) return f;
      const kind = proofOf(row).kind;
      const word = kind === "pending" ? " (pending sign-off)" : kind === "needs_verification" ? " (needs verification)" : "";
      return { ...f, detail: `${m[1]}${word}.${m[4]}` };
    });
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
    .select({ requirement_id: response_items.requirement_id, version: response_items.version, flags: response_items.governance_flags })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(eq(response_items.rfp_id, rfp_id))
    .all();
  const current = new Map<string, (typeof all)[number]>();
  for (const r of all) if ((current.get(r.requirement_id)?.version ?? 0) < r.version) current.set(r.requirement_id, r);

  const out = new Map<string, FactUse[]>();
  const named = rowNamer(db, rfp_id);
  for (const a of current.values()) {
    const worst = new Map<string, FactUse["verdict"]>();
    for (const f of a.flags) {
      if (f.kind !== "number_check" || !f.fact_id) continue;
      const was = worst.get(f.fact_id);
      if (!was || RANK[f.verdict] > RANK[was]) worst.set(f.fact_id, f.verdict);
    }
    for (const [fact_id, verdict] of worst) {
      const list = out.get(fact_id) ?? out.set(fact_id, []).get(fact_id)!;
      list.push({ requirement_id: a.requirement_id, label: named(a.requirement_id), verdict });
    }
  }
  for (const list of out.values()) list.sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true }));
  return out;
}
