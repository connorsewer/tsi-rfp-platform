"use client";

import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { readForRequirementsByDefault, REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";

/**
 * Add files: one row per picked file with "Read for requirements" (Nikki, 9 Oct: FAU's Q&A file was
 * read as its questions). Requirements are read only from the ticked files; the rest stay with the RFP.
 * Each row sends one hidden value, in the order the files are sent, so the server pairs them up.
 */
export function RequirementsChoice({ files, hasRequirements }: { files: File[]; hasRequirements: boolean }) {
  if (files.length === 0) return null;
  // A new pick starts from the defaults again.
  return <Choices key={`${hasRequirements}|${files.map((f) => `${f.name}:${f.size}`).join("|")}`} files={files} hasRequirements={hasRequirements} />;
}

function Choices({ files, hasRequirements }: { files: File[]; hasRequirements: boolean }) {
  const [ticked, setTicked] = useState<boolean[]>(() => files.map((f) => readForRequirementsByDefault(f.name, hasRequirements)));
  const none = !hasRequirements && ticked.every((t) => !t);
  return (
    <fieldset className="grid gap-1.5" aria-describedby="requirements-choice-help">
      <legend className="mb-1.5 text-body font-semibold">Requirements</legend>
      <ul className="grid divide-y divide-border rounded-sm border border-border">
        {files.map((f, i) => (
          <li key={`${f.name}-${i}`}>
            <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-table hover:bg-surface-hover">
              <Checkbox
                className="mt-0.5"
                checked={ticked[i] ?? false}
                onCheckedChange={(on) => setTicked((prev) => prev.map((t, j) => (j === i ? on === true : t)))}
              />
              <span className="grid min-w-0 gap-0.5">
                <span className="break-all">
                  <span className="font-semibold">{f.name}</span> <span className="text-muted-foreground">{formatBytes(f.size)}</span>
                </span>
                <span className="text-meta text-muted-foreground">
                  {ticked[i] ? (hasRequirements ? "Read for requirements the next time you press Read the RFP again" : "Read for requirements") : "Kept with the RFP, not read for requirements"}
                </span>
              </span>
            </label>
            <input type="hidden" name={REQUIREMENTS_FIELD} value={ticked[i] ? "1" : "0"} />
          </li>
        ))}
      </ul>
      <p id="requirements-choice-help" className="text-meta text-pretty text-muted-foreground">
        {none ? "No file is ticked, so no requirements will be read. Tick the RFP." : "Requirements are read only from the files you tick; the rest stay with the RFP and can be changed on Files."}
      </p>
    </fieldset>
  );
}
