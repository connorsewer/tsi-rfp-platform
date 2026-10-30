"use server";

import { getDb } from "@/lib/domain/db";
import { crm } from "@/lib/crm/zoho";
import { crmAccountContacts, previewCrmCreate, type CrmCreateInput, type CrmCreatePreview, type Result } from "@/lib/crm/create";
import { serverAction } from "@/lib/actions/server";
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
  if (!/^\d{5,25}$/.test(account_id)) return { ok: false, message: "That is not a CRM account." };
  return crmAccountContacts(crm(), account_id);
}

/** D-180. Creates the record the person saw. Any writer: whoever converted the item knows its buyer. Defined once in `lib/crm/crm-actions.ts`. */
export const createCrmRecordAction = serverAction("crm_create_record", (input: Omit<CrmCreateInput, "actor_id">) => ({
  rfp_id: input.rfp_id,
  crm_account_id: "id" in input.account ? input.account.id : null,
  new_account: "new" in input.account ? input.account.new : null,
  crm_contact_id: "id" in input.contact ? input.contact.id : null,
  contact_first_name: "new" in input.contact ? input.contact.new.first_name : null,
  contact_last_name: "new" in input.contact ? input.contact.new.last_name : null,
  contact_email: "new" in input.contact ? input.contact.new.email : null,
  crm_owner_id: input.owner_id,
  crm_lead_id: input.lead_id,
}));
