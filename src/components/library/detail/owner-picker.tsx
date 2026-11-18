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
import { useKeys } from "@/components/shell/keymap";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Avatar } from "@/components/tsi/avatar";
import { cn } from "@/lib/utils";
import { rfpLead, subjectWords, suggestionReason, UNDO_REASON, type SuggestionBasis } from "@/lib/library/owner-reason";

type Result = { ok: boolean; message: string };

/**
 * Names the person who owns this answer. Nothing is preselected: the picker opens on
 * "Choose a person", and the change goes on the record with the reason.
 */
export function OwnerPicker({
  ownerName,
  ownerId,
  people,
  assign,
  suggestion,
  openKey,
  noun = "owner",
  everyone = false,
}: {
  ownerName: string | null;
  /** D-206: the owner's id, so their disc keeps the hue it has everywhere else. */
  ownerId?: string | null;
  people: Array<{ id: string; name: string; department: string | null }>;
  assign: (input: { owner_id: string | null; reason?: string }) => Promise<Result>;
  /** D-042: the expert the subject-area map names for this entry's topic, when it has no owner; for an entry taken from an RFP, who answered or approved it there (D-226). */
  suggestion?: ({ person_id: string; name: string; backup: string | null } & SuggestionBasis) | null;
  /** A key that opens the picker while it is closed ("o" on Triage's Requirements). Save is then outline: the pane holds its own primary. */
  openKey?: string;
  /** What the person is called here: an entry's "expert" or "writer", a question's "writer". */
  noun?: string;
  /** D-554: a Library item's writer and expert are anyone's to change who is signed in, viewers included. */
  everyone?: boolean;
}) {
  const canWrite = useCanWrite() || everyone;
  const Noun = noun[0].toUpperCase() + noun.slice(1);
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
  const submit = (ownerId: string | null, why = reason, suggested?: string) => {
    setClearing(ownerId === null);
    start(async () => {
      const r = await assign({ owner_id: ownerId, reason: why });
      if (!r.ok) return setError(r.message);
      // The suggestion took one click, so one click takes it back: the entry has no owner again.
      if (suggested) toast(`${suggested} is now the ${noun}.`, { action: { label: "Undo", onClick: () => void unOwn(suggested) } });
      else toast(r.message);
      setOpen(false);
      setOwner("");
      setReason("");
      setError(null);
      router.refresh();
    });
  };

  const unOwn = async (name: string) => {
    const r = await assign({ owner_id: null, reason: UNDO_REASON });
    if (r.ok) toast(`${name} is no longer the ${noun}.`);
    else toast.error(r.message);
    router.refresh();
  };

  useKeys(openKey ? [{ keys: openKey, label: `Assign the ${noun}`, enabled: canWrite && !open, run: () => setOpen(true) }] : [], { group: Noun });

  // D-206: the owner as a person, their disc beside the name; the name is printed, so the disc stays quiet.
  const shown = ownerName ? (
    <span className="inline-flex items-center gap-1.5 self-center">
      <Avatar name={ownerName} id={ownerId} size="xs" decorative />
      {ownerName}
    </span>
  ) : (
    <span className="text-muted-foreground">No {noun} yet</span>
  );

  // A viewer reads who owns it; changing it is a writer's act.
  if (!canWrite) return shown;

  if (!open) {
    return (
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          {shown}
          <button type="button" onClick={() => setOpen(true)} className={cn(LINK_INLINE, "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']")}>
            {ownerName ? "Change" : suggestion ? "Someone else" : "Assign"}
          </button>
        </p>
        {!ownerName && suggestion && (
          <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
            <span>
              Suggested: {suggestion.name}
              {rfpLead(suggestion) ? `, ${rfpLead(suggestion)}` : suggestion.backup ? `, backup ${suggestion.backup}` : ""} ({subjectWords(suggestion.subject)})
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() => submit(suggestion.person_id, suggestionReason(suggestion), suggestion.name)}
              className={cn(LINK_INLINE, "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] disabled:opacity-60")}
            >
              Make {suggestion.name} {noun}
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
        {Noun}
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
        <SubmitButton missing={owner ? null : "Choose a person to save."} pending={pending && !clearing} keys={null} primary={false} variant={openKey ? "outline" : undefined} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save {noun}
        </SubmitButton>
        {ownerName && (
          <Button type="button" size="sm" variant="ghost" disabled={pending && !clearing} pending={pending && clearing} onClick={() => submit(null)}>
            Clear {noun}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
