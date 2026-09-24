"use client";

import { LoaderCircle } from "lucide-react";
import { CHECKBOX } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";

const LABEL = "text-table font-medium";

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
  actorName = "Nikki Parker",
  defaults,
  submit,
  onDone,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  defaults: ChecklistDefaults | null;
  submit: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
  /** After a recorded attestation, e.g. to close the sheet it sits in. */
  onDone?: () => void;
}) {
  const [result, setResult] = useState<PackageActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) {
            toast(next.message);
            onDone?.();
            router.refresh();
          }
        });
      }}
    >
      <div className="grid gap-3">
        <div className="grid gap-1">
          <label htmlFor="portal_name" className={LABEL}>
            Portal name
          </label>
          <Input id="portal_name" name="portal_name" defaultValue={defaults?.portal_name ?? ""} className="h-9" autoComplete="off" />
        </div>
        <div className="grid gap-1">
          <label htmlFor="portal_url" className={LABEL}>
            Portal link
          </label>
          <Input id="portal_url" name="portal_url" type="url" defaultValue={defaults?.portal_url ?? ""} className="h-9" autoComplete="off" />
        </div>
      </div>

      <fieldset className="grid gap-2">
        <legend className={`${LABEL} mb-1`}>What was checked in the portal</legend>
        <div className="grid gap-1.5">
          {PORTAL_CHECK_LABELS.map(([name, text]) => (
            <label key={name} htmlFor={name} className="flex items-start gap-2 text-table">
              <input type="checkbox" id={name} name={name} defaultChecked={defaults?.checks[name] ?? false} className={`${CHECKBOX} mt-px`} />
              <span className="text-pretty">{text}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label htmlFor="package_complete" className="flex items-start gap-2 text-table font-medium">
        <input
          type="checkbox"
          id="package_complete"
          name="package_complete"
          defaultChecked={defaults?.package_complete ?? false}
          className={`${CHECKBOX} mt-1`}
        />
        <span className="text-pretty">
          Package complete: every file the response needs is here
          <span className="block text-xs font-normal text-muted-foreground">Counts only when all nine checks are ticked and nothing blocks access.</span>
        </span>
      </label>

      <div className="grid gap-3">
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

      {/* The actor line replaces the old free-text "attested by" field (package.md). */}
      <input type="hidden" name="attested_by" value={actorId} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Attest package
        </Button>
        <span className="text-xs text-muted-foreground">
          Records as <b className="font-medium text-foreground">{actorName}</b>
        </span>
        {result && !result.ok && (
          <p role="alert" className="basis-full text-table text-gov-contradicts">
            {result.message}
          </p>
        )}
      </div>
    </form>
  );
}
