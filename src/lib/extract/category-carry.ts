import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { REQUIREMENT_CATEGORIES } from "./details";
import { REMOVED_STATUS } from "./outline";

/**
 * D-578. Before D-578 a person could pick a gate's own category, apart from its row's. The row's category is now the
 * one category a gate shows and routes by, so each pick a person made carries over to the row once (Nikki, 11-24: her
 * UT El Paso picks must show in the export). A pick carries when:
 * - a person (not Signet) made it, as the gate's category when making the gate or by changing it after;
 * - it is one of the categories on the list and the gate still has it;
 * - the row still has a different category, nobody changed the row's category after the pick, and the row is kept.
 * Running it again finds nothing to do.
 */
export interface CategoryCarry {
  rfp_id: string;
  requirement_id: string;
  label: string | null;
  from: string;
  to: string;
  picked_by: string;
}

const LISTED = new Set<string>(REQUIREMENT_CATEGORIES);

export function planCategoryCarry(db: Db): CategoryCarry[] {
  const picks = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_type, "user"), inArray(workflow_events.event_type, ["requirement_gate.added", "requirement_gate.category_changed"])))
    .orderBy(workflow_events.sequence)
    .all();
  // The last pick a person made on each gate.
  const last = new Map<string, { category: string; by: string; sequence: number }>();
  for (const e of picks) {
    const m = (e.metadata ?? {}) as Record<string, unknown>;
    const category = e.event_type === "requirement_gate.added" ? m.gate_category : m.after;
    if (!e.related_object_id || typeof category !== "string") continue;
    last.set(e.related_object_id, { category, by: e.actor_id, sequence: e.sequence });
  }
  if (!last.size) return [];
  const gates = db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, [...last.keys()])).all();
  const rows = new Map(
    db
      .select()
      .from(requirements)
      .where(inArray(requirements.requirement_id, gates.map((g) => g.requirement_id)))
      .all()
      .map((r) => [r.requirement_id, r] as const),
  );
  // A person who set the row's category after the pick decided it there.
  const rowEdits = db
    .select({ id: workflow_events.related_object_id, sequence: workflow_events.sequence, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement.edited"), inArray(workflow_events.related_object_id, [...rows.keys()])))
    .all()
    .filter((e) => ((e.metadata as { changed?: unknown })?.changed as unknown[] | undefined)?.includes?.("category"));
  const out: Array<CategoryCarry & { ordinal: number }> = [];
  for (const g of gates) {
    const pick = last.get(g.gate_id)!;
    const r = rows.get(g.requirement_id);
    if (!r || r.status === REMOVED_STATUS || !LISTED.has(pick.category) || g.gate_category !== pick.category || r.category === pick.category) continue;
    if (rowEdits.some((e) => e.id === r.requirement_id && e.sequence > pick.sequence)) continue;
    out.push({ rfp_id: r.rfp_id, requirement_id: r.requirement_id, label: r.source_label, from: r.category, to: pick.category, picked_by: pick.by, ordinal: r.ordinal });
  }
  // Each RFP's rows in document order, so the dry run reads like the Requirements page.
  return out.sort((a, b) => a.rfp_id.localeCompare(b.rfp_id) || a.ordinal - b.ordinal).map(({ ordinal: _, ...c }) => c);
}

/** Writes the plan: each row's category, with a `requirement.edited` event naming D-578, so Activity says why. */
export function applyCategoryCarry(db: Db, plan: CategoryCarry[], actor: { actor_type: "user" | "system"; actor_id: string }): { written: number; skipped: number } {
  const correlation_id = randomUUID();
  let written = 0;
  let skipped = 0;
  db.transaction((tx) => {
    for (const c of plan) {
      const r = tx.select().from(requirements).where(eq(requirements.requirement_id, c.requirement_id)).get();
      if (!r || r.category !== c.from) {
        skipped++;
        continue;
      }
      tx.update(requirements).set({ category: c.to }).where(eq(requirements.requirement_id, c.requirement_id)).run();
      recordEvent(tx, {
        rfp_id: c.rfp_id,
        event_type: "requirement.edited",
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        correlation_id,
        reason: "D-578: the gate category a person chose now sits on the row, where the gates export reads it.",
        related_object_type: "requirement",
        related_object_id: c.requirement_id,
        metadata: { changed: ["category"], before: { category: c.from }, after: { category: c.to }, picked_by: c.picked_by },
      });
      written++;
    }
  });
  return { written, skipped };
}
