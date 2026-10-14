/**
 * The CRM's "Disposition (Won / Lost)" values (Zoho's RFP module), minus the stray "In Guatemala":
 * what the outcome form on Debrief offers for the CRM's side, and what the outcome's always-human card offers (WO-ask step 3).
 * Client-safe.
 */
export const CRM_DISPOSITIONS = ["Won", "Lost", "Cancelled", "Pass", "Awaiting Response from Client/Prospect"] as const;
