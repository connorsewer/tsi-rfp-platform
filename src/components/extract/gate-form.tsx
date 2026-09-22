"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { label } from "@/components/rfp/labels";
import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";

const SELECT =
  "h-9 rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** Records a gate disposition. Nothing else in the app writes one. */
export function GateForm({
  rfpId,
  gateId,
  current,
  actorId,
  record,
}: {
  rfpId: string;
  gateId: string;
  current: string;
  actorId: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
}) {
  const [result, setResult] = useState<GateActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await record(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <input type="hidden" name="gate_id" value={gateId} />
      <input type="hidden" name="decided_by" value={actorId} />
      <div className="grid gap-1">
        <label htmlFor={`disposition_${gateId}`} className="text-xs font-semibold text-muted-foreground">
          Disposition
        </label>
        <select id={`disposition_${gateId}`} name="final_disposition" defaultValue={current} className={SELECT}>
          {GATE_FINAL_DISPOSITION.map((d) => (
            <option key={d} value={d}>
              {label(d)}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <label htmlFor={`notes_${gateId}`} className="text-xs font-semibold text-muted-foreground">
          Rationale
        </label>
        <Input id={`notes_${gateId}`} name="notes" className="h-9 w-64" placeholder="What settled it" autoComplete="off" />
      </div>
      <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
        {pending ? "Recording…" : "Record"}
      </Button>
      <p className="text-xs text-muted-foreground">{result ? result.message : `Records as ${actorId}.`}</p>
    </form>
  );
}
