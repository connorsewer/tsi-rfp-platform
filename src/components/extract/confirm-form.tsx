"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";

/**
 * The human gate on one extracted field (WO-extract item 3). The actor is shown
 * and submitted, so the recorded event names a person.
 */
export function ConfirmForm({
  rfpId,
  fieldId,
  fieldName,
  suggested,
  actorId,
  confirm,
}: {
  rfpId: string;
  fieldId: string;
  fieldName: string;
  suggested: string;
  actorId: string;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
}) {
  const [result, setResult] = useState<ExtractActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const inputId = `human_value_${fieldId}`;

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await confirm(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <input type="hidden" name="extracted_field_id" value={fieldId} />
      <input type="hidden" name="confirmed_by" value={actorId} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          Confirmed value for {fieldName}
        </label>
        <Input id={inputId} name="human_value" defaultValue={suggested} className="h-8 w-56" autoComplete="off" />
        <Button type="submit" variant="outline" size="sm" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Confirm"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {result ? result.message : `Confirms as ${actorId}.`}
      </p>
    </form>
  );
}
