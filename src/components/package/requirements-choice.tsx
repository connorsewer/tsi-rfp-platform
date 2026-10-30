"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { pickedKey } from "@/lib/ingest/picked-files";
import { readForRequirementsByDefault, REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";

/**
 * Add files: "List requirements" on each picked file's row (D-283). Signet reads every file; requirements are listed only from the ticked ones, and the rest stay with the RFP.
 *
 * The ticks are kept by `pickedKey`, so a file keeps its box through more picks and removes, and a
 * file that isn't in the map shows its default. Each row sends one hidden value from inside the
 * picker's list, which is in the order the files are sent, so the server pairs them up.
 */
export type Ticks = Record<string, boolean>;

export const isTicked = (ticks: Ticks, file: File, hasRequirements: boolean): boolean => ticks[pickedKey(file)] ?? readForRequirementsByDefault(file.name, hasRequirements);

export function RequirementsTick({ file, ticked, onChange }: { file: File; ticked: boolean; onChange: (ticked: boolean) => void }) {
  return (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-meta text-muted-foreground">
      <Checkbox checked={ticked} onCheckedChange={(on) => onChange(on === true)} aria-label={`List requirements from ${file.name}`} />
      List requirements
      <input type="hidden" name={REQUIREMENTS_FIELD} value={ticked ? "1" : "0"} />
    </label>
  );
}

/** The line under the picker: what the ticks mean, or that none is ticked on an RFP with nothing read yet. */
export function requirementsHelp(files: File[], ticks: Ticks, hasRequirements: boolean): string | null {
  if (files.length === 0) return null;
  const ticked = files.filter((f) => isTicked(ticks, f, hasRequirements)).length;
  if (!hasRequirements && ticked === 0) return "No file is ticked, so no requirements will be listed. Tick List requirements on the RFP.";
  if (hasRequirements && ticked > 0) return "Signet reads every file so Ask and drafting know what is in it. Requirements are already listed, so a ticked file is listed the next time you press Read the RFP again.";
  return "Signet reads every file so Ask and drafting know what is in it. Requirements are listed only from the ticked files. Both can be changed later on Files.";
}
