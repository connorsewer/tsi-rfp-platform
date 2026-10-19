"use client";

import { useState } from "react";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { TriageDefaults } from "@/lib/ingest/stage-checks";
import { AttestForm } from "./attest-form";

/**
 * Package › Files. The Triage attestation as one button that opens the form in a sheet, so the
 * page reads as its state, not as a long form. It opens on its own when a gap is being noted. The
 * button is the page's primary until the checks are attested (and again when files arrive after),
 * then the secondary "Confirm checks again" (rule 10).
 */
export function AttestSheet({
  rfpId,
  actorId,
  defaults,
  gap,
  submit,
  title,
  label = title,
  description,
  defaultOpen = false,
  primary = false,
}: {
  rfpId: string;
  actorId: string;
  defaults: TriageDefaults;
  gap?: string | null;
  submit: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
  /** The sheet's title, which names the stage: the sheet stands on its own. */
  title: string;
  /** The button's words, inside the Triage checks card: the card already names the stage. */
  label?: string;
  description: string;
  defaultOpen?: boolean;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button type="button" variant={primary ? "default" : "outline"} size="sm" />}>{label}</SheetTrigger>
      <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle id="attest-h">{title}</SheetTitle>
          <SheetDescription className="text-table">{description}</SheetDescription>
        </SheetHeader>
        <div className="px-5 py-4">
          <AttestForm rfpId={rfpId} actorId={actorId} defaults={defaults} gap={gap} submit={submit} onDone={() => setOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
