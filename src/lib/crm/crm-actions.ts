import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { rfp_opportunities } from "@/lib/domain/schema";
import { ALREADY_RELEASED, deletedCrmRecord, deletedCrmRecordsNamed, releaseDeletedCrmRecord, releasedCrmRecordIds } from "@/lib/rfp/delete";
import { createCrmRecord, crmCreateBlocked, crmRecordName, rfpsToAddToCrm, type CrmCreateInput } from "./create";
import { previewCrmSync, runCrmSync, summary } from "./sync";
import { crm } from "./zoho";

/**
 * The CRM's acts, defined once. Adding an RFP's record to the CRM
 * (D-180) and syncing from the CRM now (D-136) each change what the CRM or the app holds for
 * everyone, so both go on a card a person presses. The CRM write switch still stops a
 * create, and a card is never made while it is off. Importing an .xlsx export stays on the page.
 * Letting a CRM record whose RFP was deleted here come in again (D-346) changes what the next sync adds.
 */
type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);

/** A CRM id, as the CRM gives them: digits. */
const CRM_ID = /^\d{5,25}$/;
const crmId = (what: string) => z.string().nullish().describe(`The ${what}'s CRM id, from the CRM preview, or null for a new one.`);
const isId = (v: string | null | undefined) => !v || CRM_ID.test(v);

const CreateInput = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  crm_account_id: crmId("account"),
  new_account: z.string().nullish().describe("A new account's name, when the CRM has none for the buyer, or null to use crm_account_id."),
  crm_contact_id: crmId("contact"),
  contact_first_name: z.string().nullish().describe("A new contact's first name, or null for none."),
  contact_last_name: z.string().nullish().describe("A new contact's last name, or null to use crm_contact_id."),
  contact_email: z.string().nullish().describe("A new contact's email address, or null for none."),
  crm_owner_id: crmId("record owner, a CRM user"),
  crm_lead_id: crmId("RFP lead, a CRM user"),
});
type CreateIn = z.output<typeof CreateInput>;

/** The record the person saw, in the shape `createCrmRecord` takes, or why it can't be made. */
function createShape(i: CreateIn): Omit<CrmCreateInput, "actor_id"> | string {
  if (!isId(i.crm_account_id) || !isId(i.crm_contact_id) || !isId(i.crm_owner_id) || !isId(i.crm_lead_id)) return "That is not a CRM record.";
  const account = i.crm_account_id ? { id: i.crm_account_id } : i.new_account?.trim() ? { new: i.new_account.trim() } : null;
  if (!account) return "Choose the CRM account, or name a new one.";
  const contact = i.crm_contact_id
    ? { id: i.crm_contact_id }
    : i.contact_last_name?.trim()
      ? { new: { first_name: i.contact_first_name?.trim() || null, last_name: i.contact_last_name.trim(), email: i.contact_email?.trim() || null } }
      : null;
  if (!contact) return "Choose the contact, or give a new one a last name.";
  return { rfp_id: i.rfp_id, account, contact, owner_id: i.crm_owner_id ?? null, lead_id: i.crm_lead_id ?? null };
}

const ReleaseInput = z.object({
  crm_record_id: z.string().nullish().describe("The CRM record id of the deleted RFP, from the CRM sync preview, or null to name the deleted RFP instead."),
  deleted_rfp_name: z.string().nullish().describe("Words from the deleted RFP's name, as the person says it, or null when crm_record_id is given."),
});

/** The one CRM record the input names, or why it names none. */
function releaseTarget(db: Parameters<typeof deletedCrmRecord>[0], i: z.output<typeof ReleaseInput>): string | { ok: false; message: string } {
  if (i.crm_record_id) return i.crm_record_id;
  const found = deletedCrmRecordsNamed(db, i.deleted_rfp_name ?? "");
  if (found.length === 1) return found[0].crm_record_id;
  if (!found.length) return { ok: false, message: "No deleted RFP with a CRM record has that name." };
  return { ok: false, message: `Several deleted RFPs have that name: ${found.slice(0, 5).map((f) => quoted(f.name)).join(", ")}. Use more of the name.` };
}

export const CRM_ACTIONS = {
  /** D-180. Creates the record the person saw. Any writer: whoever converted the item knows its buyer. */
  crm_create_record: defineAction({
    name: "crm_create_record",
    title: "Add an RFP to the CRM",
    describe: "Adds an RFP converted from Intake to the CRM as a new record, on the account and contact named, and ties the two.",
    class: "do",
    who: "writer",
    undo: "none",
    input: CreateInput,
    rfp: (i) => i.rfp_id,
    refresh: () => ["/"],
    preview: (i, { db }): Preview => {
      // While writing to the CRM is off, no card is made at all.
      const blocked = crmCreateBlocked(db);
      if (blocked) return nope(blocked);
      if (!crm().configured()) return nope("The CRM connection is not set up.");
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
      if (!rfp) return refusal("act_rfp_missing");
      if (!rfpsToAddToCrm(db).some((r) => r.rfp.rfp_id === rfp.rfp_id)) return nope("This RFP already has a CRM record, or is not one converted from Intake.");
      const shape = createShape(i);
      if (typeof shape === "string") return nope(shape);
      const account = "new" in shape.account ? `a new account ${quoted(shape.account.new)}` : "the CRM account picked";
      const contact = "new" in shape.contact ? `a new contact, ${[shape.contact.new.first_name, shape.contact.new.last_name].filter(Boolean).join(" ")}` : "the contact picked";
      return {
        says: `Add ${quoted(crmRecordName(rfp))} to the CRM on ${account}, with ${contact}`,
        shows: shape,
        versions: { [`crm_rfp:${rfp.rfp_id}`]: digest(rfp.zoho_rfp_record_id, rfp.issuer_name, rfp.rfp_name) },
      };
    },
    lasting: "The record is added in the CRM for everyone who uses it, and the RFP stays tied to it.",
    run: async (i, { db, principal }) => {
      const shape = createShape(i);
      if (typeof shape === "string") return { ok: false as const, message: shape };
      const r = await createCrmRecord(db, crm(), { ...shape, actor_id: principal.actor_id });
      if (!r.ok) return r;
      const value = { record_id: r.value.record_id, made: r.value.made, existing: r.value.existing };
      return { ok: true as const, message: value.existing ? "The CRM already had this record, so the RFP is tied to it." : "Added to the CRM.", value };
    },
  }),

  /** D-136. Reads every RFP record from the CRM and writes it in one go, as the five-minute sync does. */
  crm_sync: defineAction({
    name: "crm_sync",
    title: "Sync from the CRM",
    describe: "Reads every RFP record in the CRM now and adds or updates the app's RFPs from it, as the five-minute sync does.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: () => ["/"],
    preview: async (_i, { db }): Promise<Preview> => {
      if (!crm().configured()) return nope("The CRM connection is not set up.");
      try {
        const plan = await previewCrmSync(db, crm());
        const { new: added, update } = plan.counts;
        if (!added && !update) return nope("The CRM has nothing new for the app.");
        const parts = [added && `add ${added === 1 ? "1 RFP" : `${added} RFPs`}`, update && `update ${update === 1 ? "1 RFP" : `${update} RFPs`}`].filter(Boolean);
        return { says: `Sync from the CRM now: ${parts.join(" and ")}`, versions: { crm_sync: digest(plan.rows.map((r) => [r.record_id, r.action])) } };
      } catch (error) {
        return nope(plainError(error, "The CRM"));
      }
    },
    lasting: "RFPs the CRM holds are added or updated here for everyone, as the five-minute sync would.",
    run: async (_i, { db, principal }) => {
      try {
        return { ok: true, message: summary(await runCrmSync(db, crm(), principal.actor_id)) };
      } catch (error) {
        return { ok: false, message: plainError(error, "The CRM") };
      }
    },
  }),

  /** D-346. A CRM record whose RFP a person deleted here comes in again, as a new RFP, with the next sync. */
  crm_record_release: defineAction({
    name: "crm_record_release",
    title: "Add a deleted RFP again from the CRM",
    describe: "Lets a CRM record whose RFP was deleted in the app come back as a new RFP with the next sync; the deleted RFP's work stays gone.",
    class: "do",
    who: "writer",
    undo: "none",
    input: ReleaseInput,
    refresh: () => ["/settings/crm"],
    preview: (i, { db }): Preview => {
      const id = releaseTarget(db, i);
      if (typeof id !== "string" || !CRM_ID.test(id)) return nope(typeof id === "string" ? "That is not a CRM record." : id.message);
      const deleted = deletedCrmRecord(db, id);
      if (!deleted) return nope("No RFP was deleted here for that CRM record.");
      if (releasedCrmRecordIds(db).has(id)) return nope(ALREADY_RELEASED);
      return {
        says: `Add ${quoted(deleted.name || id)} again from the CRM, as a new RFP`,
        shows: { crm_record_id: id },
        // Keyed by what the card was asked for: a later delete, or a name that now finds another record, makes it stale.
        versions: { [`crm_release:${i.crm_record_id ?? `name:${i.deleted_rfp_name ?? ""}`}`]: digest(id, deleted.sequence) },
      };
    },
    lasting: "The next sync adds the RFP again from the CRM for everyone, and deleting it again keeps it out again.",
    run: (i, { db, principal }) => {
      const id = releaseTarget(db, i);
      if (typeof id !== "string") return id;
      return releaseDeletedCrmRecord(db, { crm_record_id: id, actor_id: principal.actor_id });
    },
  }),
};
