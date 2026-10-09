"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

type Said = { ok: boolean; message: string };

/**
 * D-179. The exact note the CRM would get, read before anything goes. Nothing is sent until
 * "Add note to the CRM" is pressed; the deal gets it too only when the box is ticked. A note is
 * added beside earlier ones and changes no CRM field.
 */
export function CrmNote({ title, body, before, hasDeal, sequence, add }: { title: string; body: string; before: string | null; hasDeal: boolean; sequence: number; add: (input: { deal: boolean; sequence: number }) => Promise<Said> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [deal, setDeal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ids = { title: useId(), text: useId(), deal: useId() };

  if (!open) {
    return (
      <Button type="button" variant="outline" className="self-start" onClick={() => setOpen(true)}>
        Preview the CRM note
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p id={ids.title} className="text-table">
        {title}
      </p>
      <pre id={ids.text} tabIndex={0} className="max-h-96 overflow-auto rounded-md border border-border bg-surface-subtle p-3 font-sans text-meta whitespace-pre-wrap outline-none focus-visible:focus-ring">
        {body}
      </pre>
      {before && <p className="text-meta text-pretty text-muted-foreground">{before}</p>}
      {hasDeal && (
        <label htmlFor={ids.deal} className="flex items-center gap-2 text-table">
          <Checkbox id={ids.deal} checked={deal} onCheckedChange={(v) => setDeal(v === true)} />
          Add it to the deal too
        </label>
      )}
      {error && !pending && (
        <FormError className="text-pretty">{error}</FormError>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="default"
          pending={pending}
          aria-describedby={ids.title}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await add({ deal, sequence });
              if (r.ok) {
                toast(r.message);
                setOpen(false);
              } else setError(r.message);
              router.refresh();
            })
          }
        >
          Add note to the CRM
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
