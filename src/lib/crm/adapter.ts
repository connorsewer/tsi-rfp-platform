import type { ZohoRow } from "@/lib/rfp/zoho-import";

/**
 * D-136 phase 1. The one place the app talks to the CRM. The app says "CRM" everywhere a person
 * reads it (D-135); an adapter is where the vendor lives. Zoho is the first. A Salesforce one
 * returns the same rows, so the import's plan and apply rules stay as they are.
 *
 * D-139: it writes back only the fields the app owns, through `updateRfps` (AGENTS.md rule 8).
 */

/** The actor the five-minute sync writes as, in the app and in the CRM's own history. */
export const CRM_SYNC_ACTOR = "crm.sync";

/** One CRM record's fields to set, by the CRM's field api names. */
export interface CrmUpdate {
  id: string;
  /** D-249: a user lookup (Proposal Lead, RFP Analyst) goes as its id. */
  fields: Record<string, string | { id: string }>;
}

export interface CrmUpdateAnswer {
  id: string;
  ok: boolean;
  /** Why the CRM turned it down, in a sentence. */
  message?: string;
  /** The CRM's own code for a refusal, such as RECORD_IN_BLUEPRINT. */
  code?: string;
  /** The field the CRM named in its refusal, by api name. */
  field?: string;
}

export interface CrmAdapter {
  /** The vendor, for logs. People see "the CRM". */
  name: "zoho";
  /** The connection's keys are set on the server. */
  configured(): boolean;
  /** Signs in and says who the connection acts as. Reads no records. */
  check(): Promise<CrmCheck>;
  /**
   * Every record of the CRM's RFP module, as rows in the same shape the Excel export reads to
   * (column label -> text). `headers` are the labels in field order.
   */
  readRfps(): Promise<{ rows: ZohoRow[]; headers: string[] }>;
  /** D-348. True only when the CRM answers that this RFP record does not exist; throws when it can't be asked. */
  rfpRecordGone?(record_id: string): Promise<boolean>;
  /** D-139. Sets fields on existing RFP records. One answer per record; a refused record doesn't stop the rest. */
  updateRfps(updates: readonly CrmUpdate[]): Promise<CrmUpdateAnswer[]>;
  /** D-180. Accounts whose name or fields carry these words, best first. */
  findAccounts?(words: string): Promise<CrmPick[]>;
  /** D-180. */
  accountContacts?(account_id: string): Promise<CrmPick[]>;
  /** D-180. Contacts with this email, on any account. */
  findContacts?(email: string): Promise<CrmPick[]>;
  /** D-180. The CRM's active users, for an owner or a proposal lead. */
  users?(): Promise<CrmUser[]>;
  /** D-180. RFP records named exactly this; `detail` is the record's account id. */
  findRfps?(name: string): Promise<CrmPick[]>;
  /** D-180. Adds one record to a module (Accounts, Contacts, or the RFP module). */
  create?(module: CrmModule, fields: Record<string, unknown>): Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  /**
   * D-179. Adds a note to one existing record (the RFP module's, or its deal). A note holds
   * nothing and overwrites nothing; only a person's press after a preview adds one.
   */
  addNote?(module: CrmNoteModule, record_id: string, note: { title: string; body: string }): Promise<{ ok: true; id: string } | { ok: false; message: string }>;
}

export type CrmNoteModule = "RFPS_Details" | "Deals";

export type CrmModule = "Accounts" | "Contacts" | "RFPS_Details";

/** One CRM record offered as a choice: its id and what a person reads. */
export interface CrmPick {
  id: string;
  name: string;
  /** "jane@buyer.gov", or the account a contact belongs to. */
  detail?: string | null;
}

export interface CrmUser {
  id: string;
  name: string;
  email: string | null;
}

export interface CrmCheck {
  org: string;
  user: string | null;
}
