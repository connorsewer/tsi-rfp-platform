"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";

const LABEL = "text-xs font-semibold text-muted-foreground";
const CHECKBOX = "size-4 shrink-0 accent-accent outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

export interface ChecklistDefaults {
  portal_name: string | null;
  portal_url: string | null;
  checks: Record<string, boolean>;
  package_complete: boolean;
  known_gaps: string[];
  access_blockers: string[];
}

/**
 * The portal completeness attestation (BR-008: it names a person). Submitting
 * writes a new `portal_checklists` row — the history is kept, nothing is edited.
 */
export function AttestForm({
  rfpId,
  actorId,
  defaults,
  submit,
}: {
  rfpId: string;
  actorId: string;
  defaults: ChecklistDefaults | null;
  submit: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
}) {
  const [result, setResult] = useState<PackageActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-4 p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid gap-1">
          <label htmlFor="portal_name" className={LABEL}>
            Portal name
          </label>
          <Input id="portal_name" name="portal_name" defaultValue={defaults?.portal_name ?? ""} className="h-9" autoComplete="off" />
        </div>
        <div className="grid gap-1 sm:col-span-2">
          <label htmlFor="portal_url" className={LABEL}>
            Portal URL
          </label>
          <Input id="portal_url" name="portal_url" type="url" defaultValue={defaults?.portal_url ?? ""} className="h-9" autoComplete="off" />
        </div>
      </div>

      <fieldset className="grid gap-2">
        <legend className={`${LABEL} mb-1`}>What was checked in the portal</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PORTAL_CHECK_LABELS.map(([name, text]) => (
            <label key={name} htmlFor={name} className="flex items-start gap-2 text-[15px]">
              <input type="checkbox" id={name} name={name} defaultChecked={defaults?.checks[name] ?? false} className={`${CHECKBOX} mt-1`} />
              <span className="text-pretty">{text}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label htmlFor="package_complete" className="flex items-start gap-2 text-[15px] font-semibold">
        <input
          type="checkbox"
          id="package_complete"
          name="package_complete"
          defaultChecked={defaults?.package_complete ?? false}
          className={`${CHECKBOX} mt-1`}
        />
        <span className="text-pretty">Package complete — every file the response needs is here</span>
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <label htmlFor="known_gaps" className={LABEL}>
            Known gaps, one per line
          </label>
          <Textarea id="known_gaps" name="known_gaps" rows={3} defaultValue={(defaults?.known_gaps ?? []).join("\n")} placeholder="What you know is missing. Leave empty if nothing." />
        </div>
        <div className="grid gap-1">
          <label htmlFor="access_blockers" className={LABEL}>
            Access blockers, one per line
          </label>
          <Textarea
            id="access_blockers"
            name="access_blockers"
            rows={3}
            defaultValue={(defaults?.access_blockers ?? []).join("\n")}
            placeholder="What the portal would not let you reach. Leave empty if nothing."
          />
        </div>
      </div>

      <div className="grid gap-1 sm:max-w-xs">
        <label htmlFor="attested_by" className={LABEL}>
          Attested by (required)
        </label>
        <Input id="attested_by" name="attested_by" defaultValue={actorId} className="h-9" autoComplete="off" required aria-describedby="attest_result" />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Recording…" : "Attest this package"}
        </Button>
        <p
          id="attest_result"
          role={result && !result.ok ? "alert" : "status"}
          className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}
        >
          {result ? result.message : "The attestation is what unlocks extraction. It is kept with your name and the date."}
        </p>
      </div>
    </form>
  );
}
