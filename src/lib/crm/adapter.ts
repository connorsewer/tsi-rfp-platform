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
  fields: Record<string, string>;
}

/** The CRM's answer for one record of an update. */
export interface CrmUpdateAnswer {
  id: string;
  ok: boolean;
  /** Why the CRM turned it down, in a sentence. */
  message?: string;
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
  /** D-139. Sets fields on existing RFP records. One answer per record; a refused record doesn't stop the rest. */
  updateRfps(updates: readonly CrmUpdate[]): Promise<CrmUpdateAnswer[]>;
}

export interface CrmCheck {
  /** The CRM organization's name. */
  org: string;
  /** The user the connection acts as. */
  user: string | null;
}
