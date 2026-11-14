"use client";

import { ChoiceSelect } from "@/components/tsi/choice-select";

/** An earlier file a new one may replace: this RFP's files that no later file replaces yet. */
export interface ReplaceCandidate {
  id: string;
  name: string;
  /** Background, not part of the RFP: a background file replaces only another background file. */
  background: boolean;
}

/** The menu's value for "No earlier file" (a select item can't be empty). */
export const NO_EARLIER = "none";

/**
 * D-524: "Replaces" for one file. The earlier files of the same kind, after "No earlier file".
 * On touch each choice is 44 px, as every ChoiceSelect is.
 */
export function ReplacesSelect({
  id,
  value,
  onChange,
  candidates,
  background,
  self,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
}: {
  id?: string;
  /** The earlier file's id, or NO_EARLIER. */
  value: string;
  onChange: (value: string) => void;
  candidates: ReplaceCandidate[];
  background: boolean;
  /** The file itself, never offered. */
  self?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const options = [{ value: NO_EARLIER, label: "No earlier file" }, ...candidates.filter((c) => c.background === background && c.id !== self).map((c) => ({ value: c.id, label: c.name }))];
  return <ChoiceSelect id={id} value={value} onValueChange={onChange} options={options} aria-label={ariaLabel} aria-describedby={describedBy} />;
}
