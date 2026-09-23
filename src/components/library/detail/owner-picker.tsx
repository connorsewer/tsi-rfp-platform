"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Result = { ok: boolean; message: string };

/**
 * Names the person who owns this answer. Nothing is preselected: the picker opens on
 * "Choose a person", and the change goes on the record with the reason.
 */
export function OwnerPicker({
  ownerName,
  people,
  assign,
}: {
  ownerName: string | null;
  people: Array<{ id: string; name: string; department: string | null }>;
  assign: (input: { owner_id: string | null; reason?: string }) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const sid = useId();
  const rid = useId();

  const submit = (ownerId: string | null) =>
    start(async () => {
      const r = await assign({ owner_id: ownerId, reason });
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setOwner("");
      setReason("");
      setError(null);
      router.refresh();
    });

  if (!open) {
    return (
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span>{ownerName ?? "No owner yet"}</span>
        <button type="button" onClick={() => setOpen(true)} className="text-link underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus">
          {ownerName ? "Change" : "Assign"}
        </button>
      </p>
    );
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (owner) submit(owner);
      }}
    >
      <label htmlFor={sid} className="sr-only">
        Owner
      </label>
      <select
        id={sid}
        value={owner}
        onChange={(e) => setOwner(e.target.value)}
        className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
      >
        <option value="" disabled>
          Choose a person
        </option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.department ? `${p.name}, ${p.department}` : p.name}
          </option>
        ))}
      </select>
      <label htmlFor={rid} className="text-xs text-muted-foreground">
        Why them (optional)
      </label>
      <input
        id={rid}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
      />
      {error && (
        <p role="alert" className="text-xs text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!owner || pending} aria-busy={pending}>
          Save owner
        </Button>
        {ownerName && (
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => submit(null)}>
            Clear owner
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </Button>
      </div>
      {!owner && <p className="text-xs text-tertiary">Choose a person to save.</p>}
    </form>
  );
}
