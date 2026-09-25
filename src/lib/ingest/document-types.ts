/**
 * The package file types a person can pick when correcting the inventory: AI-TASK-002's
 * list, TSI's own prior response (demo-load) and "unknown". Pure, so the client can read it.
 */
export const DOCUMENT_TYPES = ["solicitation", "questionnaire", "pricing_form", "submission_form", "addendum", "terms", "attachment", "reference", "tsi_prior_response", "unknown"] as const;
