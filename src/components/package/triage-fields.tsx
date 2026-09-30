"use client";

import { useState } from "react";
import { label } from "@/components/rfp/labels";
import { CHECKBOX } from "@/components/tsi/human-act";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SUBMISSION_METHOD } from "@/lib/domain/enums";
import type { TriageDefaults } from "@/lib/ingest/stage-checks";
import { cn } from "@/lib/utils";

const LABEL = "text-table";
const words = (methods: readonly string[]) => methods.map((m) => label(m).toLowerCase()).join(" and ");

/**
 * D-151. The Triage attestation's fields, shared by Files (in a sheet) and Today (inline): the
 * portal, prefilled from what the app found, and the downloadable files. When the files say the
 * RFP isn't submitted through a portal, the portal isn't asked; the person can correct the method.
 * Field names are what `parseChecklistForm` reads.
 */
export function TriageFields({ idPrefix, defaults, gap, wide = false }: { idPrefix: string; defaults: TriageDefaults; gap?: string | null; wide?: boolean }) {
  const [method, setMethod] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const methods = method ? [method] : defaults.methods;
  // Mirrors `portalExpected`: only a method named without a portal turns the portal checks off.
  const portal = methods.length === 0 || methods.includes("portal") || methods.includes("mixed");
  const id = (k: string) => `${idPrefix}_${k}`;
  const gaps = gap && !defaults.known_gaps.includes(gap) ? [...defaults.known_gaps, gap] : defaults.known_gaps;

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <p className="text-table text-pretty">
          {methods.length === 0
            ? "The files don't say how this is submitted."
            : portal
              ? `Submitted by ${words(methods)}.`
              : `The files say this is submitted by ${words(methods)}; no portal checks.`}{" "}
          {!changing && (
            <button type="button" onClick={() => setChanging(true)} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {methods.length === 0 ? "Say how" : "Change"}
            </button>
          )}
        </p>
        {changing && (
          <div className="max-w-56">
            <ChoiceSelect
              id={id("submission_method")}
              aria-label="How it is submitted"
              name={method ? "submission_method" : undefined}
              value={method ?? ""}
              onValueChange={setMethod}
              placeholder="How it is submitted"
              options={SUBMISSION_METHOD.map((m) => ({ value: m, label: label(m) }))}
            />
          </div>
        )}
      </div>

      {portal && (
        <div className={cn("grid gap-3", wide && "@xl:grid-cols-3 @xl:gap-4")}>
          <div className="grid gap-1">
            <label htmlFor={id("portal_name")} className={LABEL}>
              Portal name
            </label>
            <Input id={id("portal_name")} name="portal_name" defaultValue={defaults.portal_name ?? ""} className="h-9" autoComplete="off" />
          </div>
          <div className={cn("grid gap-1", wide && "@xl:col-span-2")}>
            <label htmlFor={id("portal_url")} className={LABEL}>
              Portal link
            </label>
            <Input id={id("portal_url")} name="portal_url" type="url" defaultValue={defaults.portal_url ?? ""} className="h-9" autoComplete="off" />
          </div>
          {defaults.portal_found_in && <p className={cn("text-meta text-muted-foreground", wide && "@xl:col-span-3")}>Filled from {defaults.portal_found_in}. Correct it if the portal says otherwise.</p>}
        </div>
      )}

      <div className="grid gap-1.5">
        <label htmlFor={id("downloadable_files_checked")} className="flex items-start gap-2 text-table">
          <input type="checkbox" id={id("downloadable_files_checked")} name="downloadable_files_checked" defaultChecked={defaults.downloadable_files_checked} className={`${CHECKBOX} mt-px`} />
          <span className="text-pretty">
            Downloadable files reviewed
            <span className="block text-meta text-muted-foreground tabular-nums">
              {defaults.files === 0 ? "No files here yet. " : `${defaults.files} ${defaults.files === 1 ? "file" : "files"} here. `}
              {portal ? "Every file the portal offers is among them." : "Every file the buyer sent is among them."}
            </span>
          </span>
        </label>
        <Input
          name="note_downloadable_files_checked"
          aria-label="What you found (optional)"
          placeholder="What you found (optional)"
          maxLength={300}
          className="ml-6 h-9 w-auto"
          autoComplete="off"
        />
      </div>

      <div className={cn("grid gap-3", wide && "@xl:grid-cols-2 @xl:gap-4")}>
        <div className="grid gap-1">
          <label htmlFor={id("known_gaps")} className={LABEL}>
            Known gaps, one per line
          </label>
          <Textarea id={id("known_gaps")} name="known_gaps" rows={3} defaultValue={gaps.join("\n")} placeholder="What you know is missing. Leave empty if nothing." />
        </div>
        <div className="grid gap-1">
          <label htmlFor={id("access_blockers")} className={LABEL}>
            Access blockers, one per line
          </label>
          <Textarea
            id={id("access_blockers")}
            name="access_blockers"
            rows={3}
            defaultValue={defaults.access_blockers.join("\n")}
            placeholder={portal ? "What the portal would not let you reach. Leave empty if nothing." : "What you couldn't get from the buyer. Leave empty if nothing."}
          />
        </div>
      </div>
    </div>
  );
}
