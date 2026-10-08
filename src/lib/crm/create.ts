import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isLive } from "@/lib/rfp/lifecycle";
import { recordCrmLink } from "@/lib/rfp/zoho-import";
import { notPractice } from "@/lib/tour/practice-scope";
import type { CrmAdapter, CrmPick, CrmUser } from "./adapter";
import { matchDecisions, openMatchSuggestions } from "./match";
import { RFP_MODULE } from "./zoho";
import { crmDates, crmStatusOf } from "./write-back";
import { crmWriteSwitch } from "./write-switch";

/**
 * D-180. An RFP converted from Intake gets its CRM record from the app, so nobody types it in
 * twice and nothing converted goes missing from the CRM (Connor, 8 Oct: "on convert").
 *
 * A person always sees the record first and presses Create: the account and contact it hangs
 * on, every field it gets, and who owns it. Nothing is created on a timer. The CRM's RFP layout
 * needs an account and a contact, so the person picks one of each the CRM already has, or has
 * the app add them from what Intake knows (the buyer's name, the sender of the notice).
 *
 * Once created, the RFP is tied to the record the same way the import ties one (D-148), so the
 * five-minute sync reads it and write-back keeps its status and dates current.
 */

export const CRM_CREATE_EVENT = "crm.record_created" as const;
const STARTING_STATUS = "Determining Whether to Respond";

/** Why nothing may be created right now, or null. The CRM write switch (A5-23) stops creating as it stops write-back. */
export function crmCreateBlocked(db: Db, env: Record<string, string | undefined> = process.env): string | null {
  const sw = crmWriteSwitch(db, env);
  if (sw.env_off) return "Writing to the CRM is off on this server (CRM_WRITE=off), so nothing is added to it.";
  if (sw.off) return "Writing to the CRM is off in Settings › CRM, so nothing is added to it.";
  return null;
}

/** RFPs a Create is running for in this process, so a second press can't make a second record. */
const creating = new Set<string>();

type Rfp = typeof rfp_opportunities.$inferSelect;

export interface CrmCreateField {
  api: string;
  label: string;
  /** What the CRM is sent. */
  value: unknown;
  /** What a person reads. */
  shown: string;
}

const ENTITY: Record<string, string> = { TSI: "TSI", TSI_CANADA: "TSI Canada", DEBTNEXT: "DebtNext", UAS: "UAS", VETVANTAGE: "VetVantage" };
const SEGMENT: Record<string, string> = { ARM: "ARM", HCRCM: "Healthcare", CXBPO: "BPO", DEBTNEXT: "Debt Next", LOAN_SERVICING: "UAS" };
const RFX: Record<string, string> = { rfp: "RFP", rfi: "RFI", rfq: "RFQ", ifb: "IFB", itb: "ITB", itn: "ITN", sources_sought: "Sources Sought", other: "Other" };
const ACCOUNT: Record<string, string> = { new_logo: "New", existing_client: "Existing", renewal: "Existing", expansion: "Existing", mixed: "New/Existing" };
const COMPLEXITY: Record<string, string> = { low: "Low", moderate: "Medium", high: "High", exceptional: "High" };
/** The CRM's Submission Method picklist, keyed by the app's methods in a fixed order. */
const METHOD: Record<string, string> = {
  email: "Email",
  portal: "Portal",
  hard_copy: "Hard Copy",
  "email+portal": "Email + Portal",
  "email+hard_copy": "Hard Copy + Email",
  "hard_copy+usb": "Hard Copy + USB",
  "hard_copy+portal": "Portal + Hard Copy",
};

function method(methods: readonly string[]): string | null {
  const key = [...new Set(methods)].filter((m) => m !== "mixed").sort().join("+");
  return METHOD[key] ?? null;
}

/** The CRM's Time Zone picklist names US zones only; a zone that isn't one of them stays out. */
export function crmTimeZone(zone: string | null): string | null {
  if (!zone) return null;
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "long" })
      .formatToParts(new Date("2026-01-15T12:00:00Z"))
      .find((p) => p.type === "timeZoneName")?.value;
    const first = name?.split(" ")[0];
    return first && ["Eastern", "Central", "Mountain", "Pacific"].includes(first) ? first : null;
  } catch {
    return null;
  }
}

/** "Client - RFP name", the CRM's naming, unless the name already says who the client is. */
export function crmRecordName(rfp: Pick<Rfp, "rfp_name" | "issuer_name">): string {
  const name = rfp.rfp_name.trim();
  const issuer = rfp.issuer_name.trim();
  if (!issuer || name.toLowerCase().includes(issuer.toLowerCase())) return name;
  return `${issuer} - ${name}`;
}

/** Every field the new record gets from the RFP, in the CRM layout's order. Lookups (account, contact, people) are added at create. */
export function crmCreateFields(rfp: Rfp): CrmCreateField[] {
  const out: CrmCreateField[] = [];
  const text = (api: string, label: string, v: string | null | undefined) => {
    if (v) out.push({ api, label, value: v, shown: v });
  };
  text("RFP_Name", "RFP Name", crmRecordName(rfp));
  text("RFP_Number_Client_ID", "RFP Number (Client ID)", rfp.solicitation_number);
  text("Subsidiary", "Entity", rfp.entity ? ENTITY[rfp.entity] : null);
  text("Account_Type_New_Existing", "Account Type (New / Existing)", ACCOUNT[rfp.account_type] ?? null);
  text("BU_Segment", "BU/Segment", SEGMENT[rfp.line_of_business] ?? null);
  text("RFP_Type", "RFP Type", rfp.rfx_type ? RFX[rfp.rfx_type] : null);
  text("Complexity_Level_of_Effort", "Complexity", COMPLEXITY[rfp.complexity_candidate] ?? null);
  text("Submission_Method", "Submission Method", method(rfp.submission_method));
  text("Time_Zone", "Time Zone", crmTimeZone(rfp.submission_timezone));
  for (const d of crmDates(rfp)) out.push({ api: d.api, label: d.label, value: d.value, shown: d.shown });
  text("Status_Determining_In_Progress", "Status", crmStatusOf(rfp.lifecycle_state) ?? STARTING_STATUS);
  return out;
}

/** RFPs converted from Intake that have no CRM record yet: live, not practice, not waiting on a "same RFP?" answer. */
export function rfpsToAddToCrm(db: Db): Array<{ rfp: Rfp; converted_by: string | null; converted_at: string | null }> {
  const rows = db
    .select({ rfp: rfp_opportunities, converted_by: intake_events.reviewed_by, converted_at: intake_events.updated_at })
    .from(rfp_opportunities)
    .innerJoin(intake_events, eq(intake_events.converted_rfp_id, rfp_opportunities.rfp_id))
    .where(and(isNull(rfp_opportunities.zoho_rfp_record_id), notPractice(rfp_opportunities.rfp_id)))
    .all()
    .filter((r) => isLive(r.rfp.lifecycle_state));
  if (!rows.length) return [];
  const asking = new Set(openMatchSuggestions(db).map((s) => s.rfp_id));
  const tied = new Set([...matchDecisions(db).values()].filter((d) => d.same).map((d) => d.rfp_id));
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (asking.has(r.rfp.rfp_id) || tied.has(r.rfp.rfp_id) || seen.has(r.rfp.rfp_id)) return false;
    seen.add(r.rfp.rfp_id);
    return true;
  });
}

export function canAddToCrm(db: Db, rfp_id: string): boolean {
  return !crmCreateBlocked(db) && rfpsToAddToCrm(db).some((r) => r.rfp.rfp_id === rfp_id);
}

export interface CrmCreatePreview {
  rfp_id: string;
  name: string;
  fields: CrmCreateField[];
  /** Accounts the CRM has that may be the buyer, best first. */
  accounts: CrmPick[];
  /** Searched for, to say what the app looked for. */
  account_words: string;
  /** The buyer's name, for a new account. */
  new_account: string;
  /** Who sent the notice, for a new contact. */
  sender: { name: string | null; email: string | null };
  /** Contacts that already have the sender's email. */
  sender_contacts: CrmPick[];
  /** The record's owner: the person creating it, when they're a CRM user. */
  owner: CrmUser | null;
  /** The RFP's lead, when they're a CRM user. */
  lead: CrmUser | null;
  /** The RFP's lead by name when they aren't a CRM user, so the preview can say so. */
  lead_not_in_crm: string | null;
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

function sentence(err: unknown): string {
  return err instanceof Error ? err.message : "The CRM didn't answer.";
}

function senderOf(db: Db, rfp: Rfp): { name: string | null; email: string | null } {
  const row = db
    .select({ name: intake_events.sender_name, email: intake_events.sender_email })
    .from(intake_events)
    .where(eq(intake_events.converted_rfp_id, rfp.rfp_id))
    .get();
  return { name: row?.name?.trim() || null, email: row?.email?.trim().toLowerCase() || null };
}

/** Accounts for a buyer: the whole name first, then its most distinctive word. */
async function accountsFor(adapter: CrmAdapter, issuer: string): Promise<{ accounts: CrmPick[]; words: string }> {
  if (!adapter.findAccounts) return { accounts: [], words: issuer };
  const whole = await adapter.findAccounts(issuer);
  if (whole.length) return { accounts: whole, words: issuer };
  const word = issuer
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !/^(the|of|and|for|department|county|city|state|university|college|services|inc|llc)$/i.test(w))
    .sort((a, b) => b.length - a.length)[0];
  if (!word) return { accounts: [], words: issuer };
  return { accounts: await adapter.findAccounts(word), words: word };
}

/** What Create would make: the fields, and the account, contact and people to hang it on. Reads the CRM; writes nothing. */
export async function previewCrmCreate(db: Db, adapter: CrmAdapter, input: { rfp_id: string; me_email: string | null }): Promise<Result<CrmCreatePreview>> {
  if (!adapter.configured()) return { ok: false, message: "The CRM connection isn't set up." };
  const blocked = crmCreateBlocked(db);
  if (blocked) return { ok: false, message: blocked };
  const target = rfpsToAddToCrm(db).find((r) => r.rfp.rfp_id === input.rfp_id);
  if (!target) return { ok: false, message: "This RFP already has a CRM record, or isn't one converted from Intake." };
  const rfp = target.rfp;
  const sender = senderOf(db, rfp);
  try {
    const [{ accounts, words }, users, sender_contacts] = await Promise.all([
      accountsFor(adapter, rfp.issuer_name),
      // People and the sender's contact only help; a token that can't read them still creates.
      adapter.users ? adapter.users().catch(() => [] as CrmUser[]) : Promise.resolve([] as CrmUser[]),
      sender.email && adapter.findContacts ? adapter.findContacts(sender.email).catch(() => [] as CrmPick[]) : Promise.resolve([] as CrmPick[]),
    ]);
    const byEmail = (email: string | null | undefined) => (email ? (users.find((u) => u.email === email.toLowerCase()) ?? null) : null);
    const leadPerson = rfp.rfp_lead_id ? db.select({ name: people.name, email: people.email }).from(people).where(eq(people.person_id, rfp.rfp_lead_id)).get() : undefined;
    const lead = byEmail(leadPerson?.email);
    return {
      ok: true,
      value: {
        rfp_id: rfp.rfp_id,
        name: crmRecordName(rfp),
        fields: crmCreateFields(rfp),
        accounts,
        account_words: words,
        new_account: rfp.issuer_name.trim(),
        sender,
        sender_contacts,
        owner: byEmail(input.me_email),
        lead,
        lead_not_in_crm: leadPerson && !lead ? leadPerson.name : null,
      },
    };
  } catch (err) {
    return { ok: false, message: sentence(err) };
  }
}

/** The contacts on an account, for the person to pick from. */
export async function crmAccountContacts(adapter: CrmAdapter, account_id: string): Promise<Result<CrmPick[]>> {
  if (!adapter.accountContacts) return { ok: true, value: [] };
  try {
    return { ok: true, value: await adapter.accountContacts(account_id) };
  } catch (err) {
    return { ok: false, message: sentence(err) };
  }
}

export interface CrmCreateInput {
  rfp_id: string;
  /** An account the CRM has, or "new" to add one named for the buyer. */
  account: { id: string } | { new: string };
  /** A contact the CRM has, or a new one on the account. */
  contact: { id: string } | { new: { first_name: string | null; last_name: string; email: string | null } };
  owner_id: string | null;
  lead_id: string | null;
  actor_id: string;
}

export interface CrmCreated {
  record_id: string;
  account_id: string;
  contact_id: string;
  made: string[];
  /** The CRM already had this RFP's record on that account (an earlier Create that timed out), so it was tied instead. */
  existing: boolean;
}

/**
 * Creates the record a person just saw, and ties the RFP to it. An account or contact added on
 * the way is named in the result, so a failure after it is never silent: the person sees what
 * the CRM has now and picks it next time.
 */
export async function createCrmRecord(db: Db, adapter: CrmAdapter, input: CrmCreateInput): Promise<Result<CrmCreated>> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to create this." };
  if (!adapter.configured() || !adapter.create) return { ok: false, message: "The CRM connection isn't set up." };
  const blocked = crmCreateBlocked(db);
  if (blocked) return { ok: false, message: blocked };
  if (creating.has(input.rfp_id)) return { ok: false, message: "This RFP's CRM record is being added right now. Wait a moment and reload." };
  const target = rfpsToAddToCrm(db).find((r) => r.rfp.rfp_id === input.rfp_id);
  if (!target) return { ok: false, message: "This RFP already has a CRM record, or isn't one converted from Intake." };
  creating.add(input.rfp_id);
  try {
    return await createFor(db, adapter, input, target.rfp);
  } finally {
    creating.delete(input.rfp_id);
  }
}

async function createFor(db: Db, adapter: CrmAdapter, input: CrmCreateInput, rfp: Rfp): Promise<Result<CrmCreated>> {
  const create = adapter.create!;
  const made: string[] = [];
  const failed = (what: string, message: string) => ({
    ok: false as const,
    message: `The CRM didn't add the ${what} (${message}).${made.length ? ` It did add ${made.join(" and ")}, so pick ${made.length > 1 ? "them" : "it"} next time.` : ""}`,
  });
  try {
    let account_id: string;
    if ("id" in input.account) account_id = input.account.id;
    else {
      const name = input.account.new.trim();
      if (!name) return { ok: false, message: "Name the new account." };
      const a = await create("Accounts", { Account_Name: name });
      if (!a.ok) return failed("account", a.message);
      account_id = a.id;
      made.push(`the account "${name}"`);
    }
    let contact_id: string;
    if ("id" in input.contact) contact_id = input.contact.id;
    else {
      const c = input.contact.new;
      if (!c.last_name.trim()) return { ok: false, message: "Give the new contact a last name." };
      const r = await create("Contacts", {
        Last_Name: c.last_name.trim(),
        ...(c.first_name?.trim() ? { First_Name: c.first_name.trim() } : {}),
        ...(c.email?.trim() ? { Email: c.email.trim() } : {}),
        Account_Name: { id: account_id },
      });
      if (!r.ok) return failed("contact", r.message);
      contact_id = r.id;
      made.push(`the contact "${[c.first_name, c.last_name].filter(Boolean).join(" ")}"`);
    }
    const fields: Record<string, unknown> = Object.fromEntries(crmCreateFields(rfp).map((f) => [f.api, f.value]));
    fields.Client_Prospect_Name = { id: account_id };
    fields.RFP_Contact = { id: contact_id };
    if (input.owner_id) fields.Owner = { id: input.owner_id };
    if (input.lead_id) fields.Proposal_Lead = { id: input.lead_id };
    // An earlier Create can land in the CRM and still time out here: the record it made is on the
    // same account under the same name. Tie that one rather than add a second.
    const name = String(fields.RFP_Name);
    const already = "id" in input.account && adapter.findRfps ? (await adapter.findRfps(name)).find((x) => x.detail === account_id && x.name === name) : undefined;
    const r = already ? { ok: true as const, id: already.id } : await create(RFP_MODULE, fields);
    if (!r.ok) return failed("RFP record", r.message);

    // Tie it here before anything else can read the CRM, so the sync updates this RFP instead of adding a copy.
    // Only while it has no record: a second request that got this far finds it taken.
    const now = new Date().toISOString();
    const tied = db
      .update(rfp_opportunities)
      .set({ zoho_rfp_record_id: r.id, updated_at: now })
      .where(and(eq(rfp_opportunities.rfp_id, rfp.rfp_id), isNull(rfp_opportunities.zoho_rfp_record_id)))
      .run();
    if (tied.changes === 0) {
      return { ok: false, message: `This RFP was tied to another CRM record meanwhile. The CRM now also has record ${r.id}; delete one of the two in the CRM.` };
    }
    recordCrmLink(db, rfp, r.id, {}, input.actor_id, "user");
    db.insert(workflow_events)
      .values({
        correlation_id: rfp.rfp_id,
        rfp_id: rfp.rfp_id,
        event_type: CRM_CREATE_EVENT,
        actor_type: "user",
        actor_id: input.actor_id,
        reason: already ? `Tied to "${name}", already in the CRM` : `Added to the CRM as "${name}"`,
        metadata: { zoho_record_id: r.id, account_id, contact_id, made, existing: Boolean(already), fields: Object.keys(fields) },
      })
      .run();
    return { ok: true, value: { record_id: r.id, account_id, contact_id, made, existing: Boolean(already) } };
  } catch (err) {
    const msg = sentence(err);
    return { ok: false, message: made.length ? `${msg} It did add ${made.join(" and ")}, so pick ${made.length > 1 ? "them" : "it"} next time.` : msg };
  }
}
