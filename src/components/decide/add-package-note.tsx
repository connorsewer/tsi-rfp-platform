"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ActFooter, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/**
 * D-194 "Add a note for the package": a link standing alone that opens one box.
 * The one-form rule: the person's name above the button, and the button names the act. The legend
 * sits under the box, where it is read while writing, not above the notes.
 */
export function AddPackageNote({
  rfpId,
  actorName,
  max,
  add,
}: {
  rfpId: string;
  actorName: string;
  max: number;
  add: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, add, () => {
    setNote("");
    setOpen(false);
  });
  const missing = !note.trim() ? "Write the note first." : note.trim().length > max ? `Keep the note under ${max.toLocaleString("en-US")} characters.` : null;

  if (!open)
    return (
      <Button type="button" variant="link" size="xs" className="w-fit px-0" onClick={() => setOpen(true)}>
        Add a note for the package
      </Button>
    );

  return (
    <form
      className="flex max-w-[68ch] flex-col gap-3"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        run(new FormData(e.currentTarget), setError);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-note`} className="text-table font-semibold">
          Note for the package
        </label>
        <Textarea
          id={`${id}-note`}
          name="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className="min-h-20"
          placeholder="What you know about this bid that the RFP does not say"
          autoFocus
        />
        <p className={HELP}>The package reads the team&rsquo;s notes and says where it disagrees. Nothing here is treated as fact.</p>
      </div>
      <ActFooter
        act="Add note"
        actorName={actorName}
        pending={pending}
        missing={missing}
        error={error}
        cancel={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setOpen(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
        }
      />
    </form>
  );
}
