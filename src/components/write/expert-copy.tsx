"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { RecordsAs } from "@/components/tsi/human-act";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { undoExpertCopyAction, addExpertCopyAction } from "@/app/rfps/[rfp_id]/requirements/actions";

type Copy = { in_bid: { name: string; batch: string; exhibit_id: string } | null; choices: Array<{ id: string; name: string; best: boolean }> };
type Said = { ok: boolean; message: string; batch?: string };

/**
 * D-401. "Use this copy" under a file an expert sent: the writer chooses the form it fills, and one press adds
 * a copy to Exhibits, points the form at it and marks the form provided. Signet puts the closest name first;
 * the person chooses. Once in, the line says which form it went in for, with Undo.
 */
export function ExpertCopy({ rfpId, fileId, fileName, copy }: { rfpId: string; fileId: string; fileName: string; copy: Copy }) {
  const [open, setOpen] = useState(false);
  // DESIGN rule 8: the system's read is never preselected. The closest name is first in the list, marked, never the value.
  const [form, setForm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const id = useId();

  const undo = async (batch: string) => {
    const u: Said = await undoExpertCopyAction(rfpId, batch);
    router.refresh();
    return u;
  };

  if (copy.in_bid) {
    const { name, batch } = copy.in_bid;
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table text-pretty">
        <span>In the bid as {name}.</span>
        <a href={`/rfps/${rfpId}/exhibits`} className={LINK_INLINE}>
          Open in Exhibits
        </a>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          pending={pending}
          onClick={() =>
            start(async () => {
              const u = await undo(batch);
              toast(u.message);
            })
          }
        >
          Undo<span className="sr-only"> putting {fileName} in the bid</span>
        </Button>
      </p>
    );
  }

  if (!open) {
    return (
      <Button type="button" size="xs" variant="outline" className="w-fit" onClick={() => setOpen(true)}>
        Use this copy<span className="sr-only"> of {fileName}</span>
      </Button>
    );
  }

  const go = () => {
    if (!form) return setError("Choose which form this is.");
    setError(null);
    start(async () => {
      const r: Said = await addExpertCopyAction(rfpId, fileId, form);
      if (!r.ok) return setError(r.message);
      const batch = r.batch;
      if (batch) offer({ message: r.message, undo: () => undo(batch) });
      else toast(r.message);
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-3">
      {copy.choices.length ? (
        <>
          <label htmlFor={`${id}-form`} className="text-table font-semibold">
            Which form is this?
          </label>
          <ChoiceSelect
            id={`${id}-form`}
            value={form}
            onValueChange={setForm}
            options={copy.choices.map((c) => ({ value: c.id, label: c.name, ...(c.best ? { hint: "Closest match" } : {}) }))}
            placeholder="Choose a form"
            aria-describedby={`${id}-what`}
            aria-invalid={!!error}
            className="max-w-full"
          />
          <p id={`${id}-what`} className="text-meta text-muted-foreground">
            Adds a copy to Exhibits and marks the form provided.
          </p>
        </>
      ) : (
        <p className="text-table text-pretty">
          Every form on this RFP&rsquo;s list is marked provided, or the list has none.{" "}
          <a href={`/rfps/${rfpId}/requirements?filter=artifacts`} className={LINK_INLINE}>
            Open Forms and exhibits
          </a>
        </p>
      )}
      {error && (
        <p role="alert" className="text-table text-destructive text-pretty">
          {error}
        </p>
      )}
      {copy.choices.length > 0 && <RecordsAs actorName="you" className="text-meta" />}
      <div className="flex flex-wrap items-center gap-2">
        {copy.choices.length > 0 && (
          <Button type="button" size="sm" pending={pending} onClick={go}>
            Add to the bid
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
