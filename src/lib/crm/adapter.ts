import type { ZohoRow } from "@/lib/rfp/zoho-import";

/**
 * D-136 phase 1. The one place the app talks to the CRM. The app says "CRM" everywhere a person
 * reads it (D-135); an adapter is where the vendor lives. Zoho is the first. A Salesforce one
 * returns the same rows, so the import's plan and apply rules stay as they are.
 *
 * Read only. Nothing here writes to the CRM (AGENTS.md rule 8).
 */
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
}

export interface CrmCheck {
  /** The CRM organization's name. */
  org: string;
  /** The user the connection acts as. */
  user: string | null;
}
