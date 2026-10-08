"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { crm } from "@/lib/crm/zoho";
import { createCrmRecord, crmAccountContacts, previewCrmCreate, type CrmCreateInput, type CrmCreatePreview, type Result } from "@/lib/crm/create";
import type { CrmPick } from "@/lib/crm/adapter";
import { writer } from "@/lib/shell/me";

/** D-180. What Create would add to the CRM for this RFP. Reads the CRM; writes nothing. */
export async function previewCrmCreateAction(rfp_id: string): Promise<Result<CrmCreatePreview>> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  return previewCrmCreate(getDb(), crm(), { rfp_id, me_email: gate.me.email });
}

/** D-180. The contacts on the account the person picked. */
export async function crmAccountContactsAction(account_id: string): Promise<Result<CrmPick[]>> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  if (!/^\d{5,25}$/.test(account_id)) return { ok: false, message: "That isn't a CRM account." };
  return crmAccountContacts(crm(), account_id);
}

/** D-180. Creates the record the person saw. Any writer: whoever converted the item knows its buyer. */
export async function createCrmRecordAction(input: Omit<CrmCreateInput, "actor_id">): Promise<Result<{ record_id: string; made: string[]; existing: boolean }>> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const id = (v: string | null) => v === null || /^\d{5,25}$/.test(v);
  if (!id(input.owner_id) || !id(input.lead_id) || ("id" in input.account && !id(input.account.id)) || ("id" in input.contact && !id(input.contact.id))) {
    return { ok: false, message: "That isn't a CRM record." };
  }
  const r = await createCrmRecord(getDb(), crm(), { ...input, actor_id: gate.me.actorId });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, value: { record_id: r.value.record_id, made: r.value.made, existing: r.value.existing } };
}
