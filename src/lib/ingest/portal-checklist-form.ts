import { SUBMISSION_METHOD } from "@/lib/domain/enums";
import type { SubmissionMethod } from "@/lib/extract/submission-method";
import type { PortalChecklistInput } from "./portal-checklist";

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

/**
 * Pure form -> `attestPackage` arguments, so the server action stays a wrapper. D-151: the Triage
 * attestation carries the portal, the downloadable files (with a note), the gaps and blockers, and
 * the submission method when the person corrects it. The later stages' checks are left out, so
 * they keep what the last row had.
 */
export function parseChecklistForm(formData: FormData): ParsedChecklistForm {
  const attested_by = trimmed(formData.get("attested_by"));
  const method = trimmed(formData.get("submission_method"));
  return {
    attested_by,
    error: attested_by ? null : "Say who is attesting this package.",
    input: {
      portal_name: trimmed(formData.get("portal_name")) || null,
      portal_url: trimmed(formData.get("portal_url")) || null,
      downloadable_files_checked: checked(formData, "downloadable_files_checked"),
      known_gaps: lines(formData.get("known_gaps")),
      access_blockers: lines(formData.get("access_blockers")),
      notes: { downloadable_files_checked: trimmed(formData.get("note_downloadable_files_checked")) },
      submission_method: (SUBMISSION_METHOD as readonly string[]).includes(method) ? [method as SubmissionMethod] : null,
    },
  };
}
