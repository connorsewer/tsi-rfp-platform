"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { randomUUID } from "node:crypto";
import type { Principal } from "@/lib/actions/principal";
import { undoFactDelete } from "@/lib/facts/delete";
import { serverAction } from "@/lib/actions/server";
import { setCompanyValue, undoCompanyValue } from "@/lib/facts/company-value";
import { undoFactValue } from "@/lib/facts/registry-undo";
import { addFact } from "@/lib/facts/stewardship";
import { setCertification, setCompanyCertification } from "@/lib/facts/certification-acts";
import { keepsOwnCertifications } from "@/lib/facts/resolve";
import type { CertificationFields } from "@/lib/facts/certification-text";
import { writer } from "@/lib/shell/me";

type Result = { ok: boolean; message: string; admin?: true };

/**
 * D-303. Library › Facts: "Add a fact" for a fact the library doesn't state as a figure yet (a
 * founding year, a report's date). A person's word on TSI's record, under their name; anyone who edits
 * adds one (D-536). Ask has no act for it (parity `ASK_EXCLUDED`). Every draft's number check reads it from now on; library answers link
 * to it when the facts check next reads them.
 */
export async function addFactAction(input: { label: string; value_text: string; unit: string; where: string; owner_id: string | null }): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = addFact(getDb(), { label: input.label, value_text: input.value_text, unit: input.unit.trim() || null, where: input.where, owner_id: input.owner_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.ok ? `${r.message} Every draft's number check reads it from now on.` : r.message };
}

/** The person at the button, as the record names them. */
const at = (me: { personId: string; actorId: string; role: Principal["role"] }, name: string): Principal => ({
  person_id: me.personId,
  actor_id: me.actorId,
  role: me.role,
  via: "button",
  correlation_id: `${name}-${randomUUID()}`,
});

/** D-539, D-580. Library › Facts: "Delete fact" in a fact's panel, the same act Ask runs; Undo on its toast reads `batch`. */
export const deleteFactAction = serverAction("fact_delete", (fact_id: string) => ({ fact_id }));

/** D-539. Undo on the delete's toast: the fact, who keeps it, its RFP values and its open requests come back. */
export async function undoFactDeleteAction(batch: string): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = undoFactDelete(getDb(), at(gate.me, "fact_delete_undo"), { batch });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/**
 * D-547. A fact's panel: "Add a value for a company", "Change" and "Remove" on a company's row, with Undo on the
 * toast (`batch`). A null value takes the company's own value back, so it reads TSI's again. A page act for now
 * (parity `ASK_EXCLUDED`): Ask gets it with the next replay re-record. `lib/facts/company-value.ts` says what it reads again.
 */
export async function setCompanyValueAction(input: { fact_id: string; company: string; value_text: string | null; where: string }): Promise<Result & { batch?: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = setCompanyValue(getDb(), at(gate.me, "fact_company_value"), input);
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** D-547. Undo on the company value's toast: the value it replaced comes back, while nobody has changed it since. */
export async function undoCompanyValueAction(batch: string): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = undoCompanyValue(getDb(), at(gate.me, "fact_company_value_undo"), { batch });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/**
 * D-553. Library › Facts: a certification's status, version, last day and note, from its panel or the
 * Certifications group's "Add a certification". The note is also where the change comes from, so the
 * form has one text box (Design MUST 3). Undo is on the toast and stays on the panel (`undoFactValueAction`, D-574).
 * D-602: with `company` (TSI Canada) it sets that company's own position; its Undo is `undoCompanyValueAction`.
 */
export async function setCertificationAction(input: CertificationFields & { standard: string; note: string; company?: string | null }): Promise<Result & { fact_id?: string; batch?: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const { company, ...fields } = input;
  if (company) {
    if (!keepsOwnCertifications(company)) return { ok: false, message: "Only TSI Canada keeps its own certifications." };
    const c = setCompanyCertification(getDb(), at(gate.me, "fact_company_value"), { ...fields, company, where: fields.note.trim() });
    if (c.ok) revalidatePath("/", "layout");
    return c;
  }
  const r = setCertification(getDb(), { ...fields, where: fields.note.trim(), actor_id: gate.me.actorId });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  // A change carries its batch, for Undo on the toast (`undoFactValueAction`); a first add's Undo is the delete (`fact_id`).
  return { ok: true, message: r.message, fact_id: r.fact_id, batch: r.batch };
}

/** D-574. Undo on the toast after "Change value" in a fact's panel (`batch` from the change). */
export async function undoFactValueAction(batch: string): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = undoFactValue(getDb(), at(gate.me, "fact_change_value_undo"), { batch });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** D-637. Library › Facts's sections: New section, a section's menu (Rename, Move up, Move down, Remove), Move facts, and a fact panel's Section picker; Undo on each toast. */
export const addFactSectionAction = serverAction("fact_section_add", (name: string) => ({ name }));
export const renameFactSectionAction = serverAction("fact_section_rename", (section: string, name: string) => ({ section, name }));
export const reorderFactSectionAction = serverAction("fact_section_reorder", (section: string, position: number) => ({ section, position }));
export const removeFactSectionAction = serverAction("fact_section_remove", (section: string) => ({ section }));
export const placeFactsAction = serverAction("fact_section_place", (fact_ids: string[], section: string | null) => ({ fact_ids, section }));
export const undoFactSectionAction = serverAction("fact_section_undo", (batch: string) => ({ batch }));
