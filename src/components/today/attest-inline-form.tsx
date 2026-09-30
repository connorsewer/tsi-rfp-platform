"use client";

import { useRef } from "react";
import { useMoveOn } from "@/components/tsi/human-act";
import { fillForm, formEntries, SubmitButton } from "@/components/tsi/submit-button";
import { TriageFields } from "@/components/package/triage-fields";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import type { TriageDefaults } from "@/lib/ingest/stage-checks";
import { ActBar, DetailScroll } from "./act-parts";
import { Recorder } from "@/components/shell/signed-in";

/**
 * attest_package inline (WO-UI-06; D-151 the Triage checks). The Files page's AttestForm carries
 * its own submit row, so Today lays the same fields out above the shared action bar and posts
 * them, under the same names, to the same `attest` action. The actor is the attester (BR-008),
 * named before the button.
 */
export function AttestInlineForm({
  rfpId,
  actorId,
  actorName,
  defaults,
  head,
  submit,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  defaults: TriageDefaults;
  nextHref: string;
  head: React.ReactNode;
  submit: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const moveOn = useMoveOn<Array<[string, string]>>((entries) => fillForm(form.current, entries));

  return (
    <form
      ref={form}
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        // D-100: the queue moves on now; a refusal comes back as a toast with Open, which puts these entries back.
        moveOn.record(() => submit(rfpId, formData), { what: "Triage checks recorded", data: formEntries(formData) });
      }}
    >
      <input type="hidden" name="attested_by" value={actorId} />
      <DetailScroll>
        {head}
        <div className="mt-5">
          <TriageFields idPrefix="today" defaults={defaults} wide />
        </div>
      </DetailScroll>
      <ActBar
        actor={actorName}
        note={
          <>
            Records as <span className="text-foreground"><Recorder fallback={actorName} /></span>, with today&rsquo;s date
          </>
        }
      >
        <SubmitButton missing={null}>Record Triage checks</SubmitButton>
      </ActBar>
    </form>
  );
}
