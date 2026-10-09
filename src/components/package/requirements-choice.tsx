"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { pickedKey } from "@/lib/ingest/picked-files";
import { readForRequirementsByDefault, REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";

/**
 * Add files: "Read for requirements" on each picked file's row (Nikki, 9 Oct: FAU's Q&A file was read
 * as its questions). Requirements are read only from the ticked files; the rest stay with the RFP.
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
      <Checkbox checked={ticked} onCheckedChange={(on) => onChange(on === true)} aria-label={`Read ${file.name} for requirements`} />
      Read for requirements
      <input type="hidden" name={REQUIREMENTS_FIELD} value={ticked ? "1" : "0"} />
    </label>
  );
}

/** The line under the picker: what the ticks mean, or that none is ticked on an RFP with nothing read yet. */
export function requirementsHelp(files: File[], ticks: Ticks, hasRequirements: boolean): string | null {
  if (files.length === 0) return null;
  const ticked = files.filter((f) => isTicked(ticks, f, hasRequirements)).length;
  if (!hasRequirements && ticked === 0) return "No file is ticked, so no requirements will be read. Tick the RFP.";
  if (hasRequirements && ticked > 0) return "Requirements are already read, so a ticked file is read the next time you press Read the RFP again.";
  return "Requirements are read only from the files you tick. The rest stay with the RFP, and you can change this later on Files.";
}
