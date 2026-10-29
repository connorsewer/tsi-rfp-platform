/** D-249. The CRM's "Reason for Pass" picklist (Zoho's RFP module), exactly as the CRM stores it. */
export const PASS_REASONS = ["Financially Inviable", "Services Not Offered", "RFP Requirement - TSI Can't Meet"] as const;
export type PassReason = (typeof PASS_REASONS)[number];

/** D-305: what a page shows for a reason. The stored value stays the CRM's own text; any other reason shows as written. */
const LABEL: Record<PassReason, string> = {
  "Financially Inviable": "Financially Inviable",
  "Services Not Offered": "Services Not Offered",
  "RFP Requirement - TSI Can't Meet": "RFP Requirement - TSI Cannot Meet",
};

export const passReasonLabel = (reason: string): string => LABEL[reason as PassReason] ?? reason;
