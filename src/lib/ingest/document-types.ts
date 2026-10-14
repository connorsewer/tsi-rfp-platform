import { BACKGROUND_KINDS, RFP_FILE_TYPES } from "./file-roles";

/**
 * The package file types a person can pick when correcting the inventory: AI-TASK-002's
 * list, TSI's own prior response (demo-load), the background kinds (file-roles.ts) and "unknown". Pure, so the client can read it.
 */
export const DOCUMENT_TYPES = [...RFP_FILE_TYPES.filter((t) => t !== "unknown"), "reference", "tsi_prior_response", ...BACKGROUND_KINDS, "unknown"] as const;
