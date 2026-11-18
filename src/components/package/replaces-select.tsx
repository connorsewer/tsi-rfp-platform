"use client";

import { ChoiceSelect } from "@/components/tsi/choice-select";
import { mayReplace } from "@/lib/ingest/replaces-names";

/** An earlier file a new one may replace: this RFP's files that no later file replaces yet. */
export interface ReplaceCandidate {
  id: string;
  name: string;
  /** Background, not part of the RFP: a background file replaces only another background file (`mayReplace`). */
  background: boolean;
}

/** The earlier files a file of this kind may replace, leaving out the file itself. */
export function replaceable(candidates: readonly ReplaceCandidate[], background: boolean, self?: string): ReplaceCandidate[] {
  return candidates.filter((c) => c.id !== self && mayReplace(background, c.background));
}

/** The menu's value for "No earlier file" (a select item can't be empty). */
export const NO_EARLIER = "none";

/**
 * D-524: "Replaces" for one file. The earlier files it may replace, after "No earlier file".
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
  const options = [{ value: NO_EARLIER, label: "No earlier file" }, ...replaceable(candidates, background, self).map((c) => ({ value: c.id, label: c.name }))];
  return <ChoiceSelect id={id} value={value} onValueChange={onChange} options={options} aria-label={ariaLabel} aria-describedby={describedBy} />;
}
