import type { PortalChecklistInput } from "./portal-checklist";

/** The nine portal checks, in the order a person works through the portal. */
export const PORTAL_CHECK_LABELS = [
  ["downloadable_files_checked", "Downloadable files reviewed"],
  ["questionnaire_sections_checked", "Questionnaire sections reviewed"],
  ["upload_sections_checked", "Upload sections reviewed"],
  ["q_and_a_checked", "Q&A reviewed"],
  ["addenda_checked", "Addenda reviewed"],
  ["submission_instructions_checked", "Submission instructions reviewed"],
  ["non_downloadable_content_captured", "Non-downloadable content captured"],
  ["hidden_tabs_or_sections_checked", "Hidden tabs or sections checked"],
  ["character_limits_checked", "Character limits checked"],
] as const satisfies readonly (readonly [keyof PortalChecklistInput, string])[];

export interface ParsedChecklistForm {
  input: PortalChecklistInput;
  attested_by: string;
  /** Null when the form is submittable. BR-008: an attestation names a person. */
  error: string | null;
}

const checked = (formData: FormData, name: string): boolean => formData.get(name) !== null;

const lines = (value: FormDataEntryValue | null): string[] =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const trimmed = (value: FormDataEntryValue | null): string => String(value ?? "").trim();

/** Pure form -> `attestPackage` arguments, so the server action stays a wrapper. */
export function parseChecklistForm(formData: FormData): ParsedChecklistForm {
  const attested_by = trimmed(formData.get("attested_by"));
  return {
    attested_by,
    error: attested_by ? null : "Say who is attesting this package.",
    input: {
      portal_name: trimmed(formData.get("portal_name")) || null,
      portal_url: trimmed(formData.get("portal_url")) || null,
      downloadable_files_checked: checked(formData, "downloadable_files_checked"),
      questionnaire_sections_checked: checked(formData, "questionnaire_sections_checked"),
      upload_sections_checked: checked(formData, "upload_sections_checked"),
      q_and_a_checked: checked(formData, "q_and_a_checked"),
      addenda_checked: checked(formData, "addenda_checked"),
      submission_instructions_checked: checked(formData, "submission_instructions_checked"),
      non_downloadable_content_captured: checked(formData, "non_downloadable_content_captured"),
      hidden_tabs_or_sections_checked: checked(formData, "hidden_tabs_or_sections_checked"),
      character_limits_checked: checked(formData, "character_limits_checked"),
      package_complete: checked(formData, "package_complete"),
      known_gaps: lines(formData.get("known_gaps")),
      access_blockers: lines(formData.get("access_blockers")),
    },
  };
}
