"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import { Recorder } from "@/components/shell/signed-in";
import type { TriageDefaults } from "@/lib/ingest/stage-checks";
import { TriageFields } from "./triage-fields";
import { FormError } from "@/components/tsi/form-error";

/**
 * The Triage attestation (BR-008: it names a person). Submitting writes a new `portal_checklists`
 * row — the history is kept, nothing is edited. D-151: it asks only for the portal and the
 * downloadable files, then goes where the bid decision is.
 */
export function AttestForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  defaults,
  gap,
  submit,
  onDone,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  defaults: TriageDefaults;
  /** A suspected-missing item being noted as a known gap. */
  gap?: string | null;
  submit: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
  /** After a recorded attestation, e.g. to close the sheet it sits in. */
  onDone?: () => void;
}) {
  const [result, setResult] = useState<PackageActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="@container grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) {
            toast(next.message);
            onDone?.();
            if (next.nextHref) router.push(next.nextHref);
            else router.refresh();
          }
        });
      }}
    >
      <TriageFields idPrefix="attest" defaults={defaults} gap={gap} />

      {/* The actor line replaces the old free-text "attested by" field (package.md). */}
      <input type="hidden" name="attested_by" value={actorId} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending}>
          Record Triage checks
        </Button>
        <span className="text-meta text-muted-foreground">
          Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
        </span>
        {result && !result.ok && (
          <FormError className="basis-full">
            {result.message}
          </FormError>
        )}
      </div>
    </form>
  );
}
