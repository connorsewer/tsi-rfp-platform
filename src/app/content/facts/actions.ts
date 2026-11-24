"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { randomUUID } from "node:crypto";
import type { Principal } from "@/lib/actions/principal";
import { deleteFact, undoFactDelete } from "@/lib/facts/delete";
import { setCompanyValue, undoCompanyValue } from "@/lib/facts/company-value";
import { undoFactValue } from "@/lib/facts/registry-undo";
import { addFact } from "@/lib/facts/stewardship";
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

/**
 * D-539. Library › Facts: "Delete fact" in a fact's panel, with Undo on its toast (`batch`). A page act only
 * for now (parity `ASK_EXCLUDED`): Ask gets it with the next replay re-record. `lib/facts/delete.ts` says what goes and what stops it.
 */
export async function deleteFactAction(fact_id: string): Promise<Result & { batch?: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = deleteFact(getDb(), at(gate.me, "fact_delete"), { fact_id });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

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

/** D-574. Undo on the toast after "Change value" in a fact's panel (`batch` from the change). */
export async function undoFactValueAction(batch: string): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = undoFactValue(getDb(), at(gate.me, "fact_change_value_undo"), { batch });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
