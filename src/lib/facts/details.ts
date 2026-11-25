import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { CERTIFICATIONS_LABEL } from "@/lib/governance/certifications-fact";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";

/**
 * D-213. A registry fact's name and unit, corrected by a super admin. The number check reads a
 * figure against a fact only when their units agree, so a wrong unit makes it misfire; the name is
 * what every page and flag calls the fact. The value changes by its own act (`changeFactValue`).
 * The KB import keeps a name, unit or value set in the app (`facts_registry.set_in_app`).
 *
 * Some names stay as they are: the certifications row, which the certification check finds by name,
 * and any name an overlay row replaces by (the overlay's own names, and a name two rows share), so a
 * rename never leaves a KB row the overlay no longer finds.
 */


export type FactMarks = Record<string, { by: string; at: string }>;

export interface FactSide {
  label: string;
  unit: string | null;
  set_in_app: FactMarks | null;
}

export type FactDetailsPlan = { ok: true; fact: typeof facts_registry.$inferSelect; before: FactSide; after: FactSide; changed: Array<"label" | "unit"> } | { ok: false; message: string };

const clean = (s: string) => s.trim().replace(/\s+/g, " ");

/** What a save would change, without writing anything. `unit`: null clears it, undefined keeps it. */
export function planFactDetails(db: Db, input: { fact_id: string; label?: string; unit?: string | null; actor_id?: string }): FactDetailsPlan {
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, input.fact_id)).get();
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  const label = input.label === undefined ? undefined : clean(input.label);
  if (label === "") return { ok: false, message: "A fact needs a name." };
  const unit = input.unit === undefined ? undefined : input.unit === null ? null : clean(input.unit) || null;
  const changed: Array<"label" | "unit"> = [];
  if (label !== undefined && label !== fact.label) changed.push("label");
  if (unit !== undefined && unit !== (fact.unit ?? null)) changed.push("unit");
  if (!changed.length) return { ok: false, message: "Nothing changed." };
  if (changed.includes("label")) {
    const rows = db.select({ fact_id: facts_registry.fact_id, label: facts_registry.label }).from(facts_registry).all();
    if (fact.label === CERTIFICATIONS_LABEL || label!.toLowerCase() === CERTIFICATIONS_LABEL.toLowerCase()) return { ok: false, message: "The certification check finds the certifications fact by its name, so that name stays." };
    const overlaid = new Set(demoOverlayRows().map((r) => r.label));
    if (overlaid.has(fact.label) || overlaid.has(label!)) return { ok: false, message: "The overlay replaces this fact by its name, so that name stays." };
    if (rows.some((r) => r.fact_id !== fact.fact_id && r.label === fact.label)) return { ok: false, message: "Another row shares this name and replaces it by name, so the name stays." };
    const clash = rows.find((r) => r.fact_id !== fact.fact_id && r.label.toLowerCase() === label!.toLowerCase());
    if (clash) return { ok: false, message: `The registry already has "${clash.label}". Pick another name.` };
  }
  const before: FactSide = { label: fact.label, unit: fact.unit ?? null, set_in_app: fact.set_in_app ?? null };
  const mark = { by: input.actor_id ?? "", at: new Date().toISOString() };
  const marks: FactMarks = { ...(fact.set_in_app ?? {}) };
  for (const f of changed) marks[f] = mark;
  const after: FactSide = { label: label ?? fact.label, unit: unit === undefined ? (fact.unit ?? null) : unit, set_in_app: marks };
  return { ok: true, fact, before, after, changed };
}

export type FactDetailsResult = { ok: true; message: string } | { ok: false; message: string };

export function setFactDetails(db: Db, input: { fact_id: string; label?: string; unit?: string | null; actor_id: string }): FactDetailsResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person changes a fact." };
  const plan = planFactDetails(db, input);
  if (!plan.ok) return plan;
  const { fact, before, after, changed } = plan;
  db.transaction((tx) => {
    tx.update(facts_registry).set({ label: after.label, unit: after.unit, set_in_app: after.set_in_app }).where(eq(facts_registry.fact_id, fact.fact_id)).run();
    recordEvent(tx, {
      correlation_id: randomUUID(),
      event_type: "fact.details_set",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "fact",
      related_object_id: fact.fact_id,
      metadata: { label: after.label, changed, before, after },
    });
  });
  const said = changed.map((f) => (f === "label" ? `Renamed to ${after.label}.` : after.unit ? `Unit set to ${after.unit}.` : "Unit cleared."));
  return { ok: true, message: `${said.join(" ")}${changed.includes("unit") && after.unit ? " The number check reads figures against it in that unit from now on." : ""}` };
}

/** The fields of a fact's value, which a value set in the app (`set_in_app.value`) keeps together. */
type ValueFields = { value_text: string; value_number: number | null; as_of: string | null; note: string | null };

/**
 * The row a KB import writes, with what a person set in the app kept as it is: the name, the unit, and
 * (D-574) the value with its date and where it comes from, and (D-579) a source set on its own. What a person set in the app wins over the file.
 */
export function keptFactFields<T extends { label: string; unit: string | null } & ValueFields>(incoming: T, current: ({ label: string; unit: string | null; set_in_app: FactMarks | null } & ValueFields) | undefined): T {
  const marks = current?.set_in_app;
  if (!current || !marks) return incoming;
  return {
    ...incoming,
    ...(marks.label ? { label: current.label } : {}),
    ...(marks.unit ? { unit: current.unit } : {}),
    ...(marks.value ? { value_text: current.value_text, value_number: current.value_number, as_of: current.as_of, note: current.note } : {}),
    // D-579: a source added or corrected in the app, on a value the file still gives.
    ...(marks.note ? { note: current.note } : {}),
  };
}
