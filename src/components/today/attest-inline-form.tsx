"use client";

import { useRef } from "react";
import { CHECKBOX, useMoveOn } from "@/components/tsi/human-act";
import { fillForm, formEntries, SubmitButton } from "@/components/tsi/submit-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import type { AttestDefaults } from "@/lib/today/detail";
import { ActBar, DetailScroll } from "./act-parts";
import { Recorder } from "@/components/shell/signed-in";

const LABEL = "text-table";

/**
 * attest_package inline (WO-UI-06). The Package page's AttestForm carries its own
 * submit row, so Today lays the same fields out above the shared action bar and
 * posts them, under the same names, to the same `attest` action. The actor is
 * the attester (BR-008), named before the button.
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
  defaults: AttestDefaults | null;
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
        moveOn.record(() => submit(rfpId, formData), { what: "Package attested", data: formEntries(formData) });
      }}
    >
      <input type="hidden" name="attested_by" value={actorId} />
      <DetailScroll>
        {head}
        <div className="mt-5 grid gap-5">
          <div className="grid gap-4 @xl:grid-cols-3">
            <div className="grid gap-1.5">
              <label htmlFor="today_portal_name" className={LABEL}>
                Portal name
              </label>
              <Input id="today_portal_name" name="portal_name" defaultValue={defaults?.portal_name ?? ""} autoComplete="off" />
            </div>
            <div className="grid gap-1.5 @xl:col-span-2">
              <label htmlFor="today_portal_url" className={LABEL}>
                Portal link
              </label>
              <Input id="today_portal_url" name="portal_url" type="url" defaultValue={defaults?.portal_url ?? ""} autoComplete="off" />
            </div>
          </div>

          <fieldset className="grid gap-2">
            <legend className={`${LABEL} mb-2`}>What you checked in the portal</legend>
            <div className="grid gap-2 @xl:grid-cols-2">
              {PORTAL_CHECK_LABELS.map(([name, text]) => (
                <label key={name} className="flex items-center gap-2 text-table">
                  <input type="checkbox" name={name} defaultChecked={defaults?.checks[name] ?? false} className={CHECKBOX} />
                  {text}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex items-start gap-2 text-table">
            <input type="checkbox" name="package_complete" defaultChecked={defaults?.package_complete ?? false} className={`${CHECKBOX} mt-1`} />
            <span className="text-pretty">
              Package complete: every file the response needs is here
              <span className="block text-meta font-normal text-muted-foreground">Counts only when all nine checks are ticked and nothing blocks access.</span>
            </span>
          </label>

          <div className="grid gap-4 @xl:grid-cols-2">
            <div className="grid gap-1.5">
              <label htmlFor="today_known_gaps" className={LABEL}>
                Known gaps, one per line
              </label>
              <Textarea id="today_known_gaps" name="known_gaps" rows={3} defaultValue={(defaults?.known_gaps ?? []).join("\n")} placeholder="Leave empty if nothing is missing" />
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="today_access_blockers" className={LABEL}>
                Access blockers, one per line
              </label>
              <Textarea id="today_access_blockers" name="access_blockers" rows={3} defaultValue={(defaults?.access_blockers ?? []).join("\n")} placeholder="Leave empty if the portal let you in everywhere" />
            </div>
          </div>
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
        <SubmitButton missing={null}>Attest package</SubmitButton>
      </ActBar>
    </form>
  );
}
