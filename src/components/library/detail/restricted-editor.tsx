"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };

/**
 * D-141. Mark a library entry restricted, or lift the mark, in place. Drafts can still cite a
 * restricted entry; every draft that does says so, so the reviewer sees it.
 */
export function RestrictedEditor({
  restricted,
  reasons,
  options,
  save,
}: {
  restricted: boolean;
  /** The reasons on the entry now. */
  reasons: string[];
  options: Array<{ value: string; label: string }>;
  save: (input: { restricted: boolean; reasons?: string[] }) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set(reasons.length ? reasons : [options[0]?.value].filter(Boolean)));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const run = (input: { restricted: boolean; reasons?: string[] }) =>
    start(async () => {
      const r = await save(input);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setError(null);
      router.refresh();
    });

  const link = cn(LINK_ALONE, "relative self-start text-meta after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']");
  if (!open) {
    return (
      <div className="flex flex-wrap gap-x-3">
        <button type="button" onClick={() => setOpen(true)} className={link}>
          {restricted ? "Change why" : "Mark restricted"}
        </button>
        {restricted && (
          <button type="button" disabled={pending} onClick={() => run({ restricted: false })} className={link}>
            Lift restriction
          </button>
        )}
        {error && (
          <FormError className="basis-full text-meta">
            {error}
          </FormError>
        )}
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run({ restricted: true, reasons: [...picked] });
      }}
    >
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-meta text-muted-foreground">What it holds</legend>
        {options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-start gap-2 text-table">
            <Checkbox
              className="mt-0.5"
              checked={picked.has(o.value)}
              onCheckedChange={() =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (next.has(o.value)) next.delete(o.value);
                  else next.add(o.value);
                  return next;
                })
              }
            />
            <span className="text-pretty">{o.label}</span>
          </label>
        ))}
      </fieldset>
      {error && (
        <FormError className="text-meta">
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={picked.size ? null : "Pick what it holds."} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          {restricted ? "Save" : "Mark restricted"}
        </SubmitButton>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setError(null);
            setPicked(new Set(reasons.length ? reasons : [options[0]?.value].filter(Boolean)));
          }}
        >
          Cancel
        </Button>
      </div>
      <p className="text-meta text-tertiary">Drafts can still use it. Every draft that cites it says so for the reviewer.</p>
    </form>
  );
}
