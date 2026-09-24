"use client";

import { LoaderCircle } from "lucide-react";
import { CHECKBOX, markRecorded } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import type { AttestDefaults } from "@/lib/today/detail";
import { ActBar, DetailScroll } from "./act-parts";

const LABEL = "text-table font-medium";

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
  nextHref,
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
  const [result, setResult] = useState<PackageActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (!next.ok) return;
          toast(`Attested the package as ${actorName}`, { description: next.message });
          markRecorded();
          router.replace(nextHref, { scroll: false });
        });
      }}
    >
      <input type="hidden" name="attested_by" value={actorId} />
      <DetailScroll>
        {head}
        <div className="mt-5 grid gap-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <label htmlFor="today_portal_name" className={LABEL}>
                Portal name
              </label>
              <Input id="today_portal_name" name="portal_name" defaultValue={defaults?.portal_name ?? ""} autoComplete="off" />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <label htmlFor="today_portal_url" className={LABEL}>
                Portal link
              </label>
              <Input id="today_portal_url" name="portal_url" type="url" defaultValue={defaults?.portal_url ?? ""} autoComplete="off" />
            </div>
          </div>

          <fieldset className="grid gap-2">
            <legend className={`${LABEL} mb-2`}>What you checked in the portal</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {PORTAL_CHECK_LABELS.map(([name, text]) => (
                <label key={name} className="flex items-center gap-2 text-table">
                  <input type="checkbox" name={name} defaultChecked={defaults?.checks[name] ?? false} className={CHECKBOX} />
                  {text}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex items-start gap-2 text-table font-medium">
            <input type="checkbox" name="package_complete" defaultChecked={defaults?.package_complete ?? false} className={`${CHECKBOX} mt-1`} />
            <span className="text-pretty">
              Package complete: every file the response needs is here
              <span className="block text-meta font-normal text-muted-foreground">Counts only when all nine checks are ticked and nothing blocks access.</span>
            </span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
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
          {result && !result.ok && (
            <p role="alert" className="text-table text-gov-contradicts">
              {result.message}
            </p>
          )}
        </div>
      </DetailScroll>
      <ActBar
        actor={actorName}
        note={
          <>
            Records as <span className="text-foreground">{actorName}</span>, with today&rsquo;s date
          </>
        }
      >
        <Button type="submit" data-primary-act disabled={pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Attest package
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </ActBar>
    </form>
  );
}
