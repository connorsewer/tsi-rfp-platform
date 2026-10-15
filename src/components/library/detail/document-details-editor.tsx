"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DatePicker } from "@/components/tsi/date-picker";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };
type Entity = "TSI" | "TSI Canada";

/**
 * D-213. A library document's date, entity and person, corrected in place. The importer reads all
 * three from the file's name; a wrong one marks a good file expired or files it under the wrong
 * entity, and the forms an RFP needs are matched by entity and date.
 */
export function DocumentDetailsEditor({
  validThrough,
  entity,
  person,
  saveFields,
  saveDate,
}: {
  /** `YYYY-MM-DD`, else empty. */
  validThrough: string;
  entity: Entity;
  person: string;
  saveFields: (input: { entity?: Entity; person?: string | null }) => Promise<Result>;
  /** A person's own press: a new date can make an expired file read as current (D-213). */
  saveDate: (valid_through: string | null) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(validThrough);
  const [who, setWho] = useState<Entity>(entity);
  const [name, setName] = useState(person);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const did = useId();
  const eid = useId();
  const pid = useId();

  const close = () => {
    setOpen(false);
    setDate(validThrough);
    setWho(entity);
    setName(person);
    setError(null);
  };

  if (!open) {
    return (
      <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3">
        <button type="button" onClick={() => setOpen(true)} className={cn(LINK_ALONE, "relative col-start-2 justify-self-start text-meta after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']")}>
          Correct details
        </button>
      </div>
    );
  }

  const fields = {
    ...(who !== entity ? { entity: who } : {}),
    ...(name.trim() !== person ? { person: name.trim() || null } : {}),
  };
  const dateChanged = date !== validThrough;
  const changed = dateChanged || Object.keys(fields).length > 0;
  return (
    <form
      data-editing
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const said: string[] = [];
          for (const step of [Object.keys(fields).length ? () => saveFields(fields) : null, dateChanged ? () => saveDate(date || null) : null]) {
            if (!step) continue;
            const r = await step();
            if (!r.ok) {
              router.refresh();
              return setError(r.message);
            }
            said.push(r.message);
          }
          toast(said.join(" "));
          setOpen(false);
          setError(null);
          router.refresh();
        });
      }}
    >
      <div className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        <label htmlFor={did} className="text-meta text-muted-foreground">
          Valid through
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <DatePicker id={did} value={date} onChange={setDate} placeholder="No expiry" className="w-auto" />
          {date && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setDate("")}>
              No expiry
            </Button>
          )}
        </div>
        <label htmlFor={eid} className="text-meta text-muted-foreground">
          For
        </label>
        <ChoiceSelect
          id={eid}
          value={who}
          onValueChange={(v) => setWho(v as Entity)}
          options={[
            { value: "TSI", label: "TSI" },
            { value: "TSI Canada", label: "TSI Canada" },
          ]}
          className="w-auto justify-self-start"
        />
        <label htmlFor={pid} className="text-meta text-muted-foreground">
          Person
        </label>
        <Input id={pid} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nobody in particular" className="h-8 sm:max-w-64" />
      </div>
      {error && <FormError className="text-meta">{error}</FormError>}
      <div className="flex flex-wrap items-center gap-2 sm:pl-[124px]">
        <SubmitButton missing={changed ? null : "Change something to save."} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
      <p className="text-meta text-tertiary sm:pl-[124px]">These came from the file name. A re-import keeps what you set here.</p>
    </form>
  );
}
