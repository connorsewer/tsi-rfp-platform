"use client";

import { Optional } from "@/components/tsi/form-field";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { useCanWrite } from "@/components/shell/who-can";

type Result = { ok: boolean; message: string };

/**
 * Names the person who owns this answer. Nothing is preselected: the picker opens on
 * "Choose a person", and the change goes on the record with the reason.
 */
export function OwnerPicker({
  ownerName,
  people,
  assign,
  suggestion,
}: {
  ownerName: string | null;
  people: Array<{ id: string; name: string; department: string | null }>;
  assign: (input: { owner_id: string | null; reason?: string }) => Promise<Result>;
  /** D-042: the expert the subject-area map names for this entry's topic, when it has no owner. */
  suggestion?: { person_id: string; name: string; backup: string | null; subject: string } | null;
}) {
  const canWrite = useCanWrite();
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const sid = useId();
  const rid = useId();

  // Clearing and saving share the form, so only the pressed button shows the Spinner.
  const [clearing, setClearing] = useState(false);
  const submit = (ownerId: string | null, why = reason) => {
    setClearing(ownerId === null);
    start(async () => {
      const r = await assign({ owner_id: ownerId, reason: why });
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setOwner("");
      setReason("");
      setError(null);
      router.refresh();
    });
  };

  // Design C1: a viewer reads who owns it; changing it is a writer's act.
  if (!canWrite) return <span>{ownerName ?? "No owner yet"}</span>;

  if (!open) {
    return (
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span>{ownerName ?? "No owner yet"}</span>
          <button type="button" onClick={() => setOpen(true)} className="relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] text-link underline-offset-2 hover:underline outline-none focus-visible:focus-ring">
            {ownerName ? "Change" : suggestion ? "Someone else" : "Assign"}
          </button>
        </p>
        {!ownerName && suggestion && (
          <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
            <span>
              Suggested: {suggestion.name}
              {suggestion.backup ? `, backup ${suggestion.backup}` : ""} ({suggestion.subject})
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() => submit(suggestion.person_id, `Suggested from the expert map: ${suggestion.subject}`)}
              className="relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] text-link underline-offset-2 hover:underline outline-none focus-visible:focus-ring disabled:opacity-60"
            >
              Make owner
            </button>
          </p>
        )}
        {error && (
          <FormError className="text-meta">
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
        if (owner && !pending) submit(owner);
      }}
    >
      <label htmlFor={sid} className="sr-only">
        Owner
      </label>
      <ChoiceSelect
        id={sid}
        value={owner}
        onValueChange={setOwner}
        placeholder="Choose a person"
        options={people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }))}
        className="w-auto"
      />
      <label htmlFor={rid} className="text-meta text-muted-foreground">
        Why them <Optional />
      </label>
      <input
        id={rid}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-table outline-none focus-visible:focus-ring"
      />
      {error && (
        <FormError className="text-meta">
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={owner ? null : "Choose a person to save."} pending={pending && !clearing} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save owner
        </SubmitButton>
        {ownerName && (
          <Button type="button" size="sm" variant="ghost" disabled={pending && !clearing} pending={pending && clearing} onClick={() => submit(null)}>
            Clear owner
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
