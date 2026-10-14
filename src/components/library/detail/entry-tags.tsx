"use client";

import { CHECKBOX } from "@/components/tsi/human-act";
import { IdentityTag } from "@/components/tsi/identity-tag";
import { entityHue } from "@/lib/design/identity";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useCanWrite } from "@/components/shell/who-can";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };
type Option = { value: string; label: string };
type Field = "topic" | "lob" | "type";

const LINK = cn(LINK_ALONE, "disabled:opacity-60");

/**
 * An entry's topics, line of business and type, corrected in place. Each change is
 * recorded as an event and leaves the entry where it is in review: an approval covers the words.
 */
export function EntryTags({
  topics,
  lobs,
  type,
  options,
  suggestion,
  setTags,
  setType,
  accept,
}: {
  topics: string[];
  lobs: string[];
  type: string;
  options: { topic: Option[]; lob: Option[]; type: Option[] | null };
  /** What the tagging pass suggested that the entry doesn't carry yet, in words. */
  suggestion: string | null;
  setTags: (input: { field: "topic" | "lob"; values: string[] }) => Promise<Result>;
  setType: (content_type: string) => Promise<Result>;
  accept: () => Promise<Result>;
}) {
  // A viewer reads the tags; Change and the suggestion's Add are a writer's.
  const canWrite = useCanWrite();
  const [editing, setEditing] = useState<Field | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (act: () => Promise<Result>, then?: () => void) =>
    start(async () => {
      const r = await act();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      then?.();
      router.refresh();
    });
  const names = (values: string[], opts: Option[], none: string) => (values.length ? values.map((v) => opts.find((o) => o.value === v)?.label ?? v).join(", ") : <span className="text-tertiary">{none}</span>);
  const rows: Array<{ field: Field; k: string; shown: React.ReactNode }> = [
    { field: "topic", k: "Topic", shown: names(topics, options.topic, "No topic") },
    {
      field: "lob",
      k: "Line of business",
      // D-206: each line of business but Other is its identity tag, in the hue the RFP header and the table give it.
      shown: lobs.length ? (
        <span className="inline-flex flex-wrap gap-1">
          {lobs.map((v) =>
            v === "OTHER" ? (
              <span key={v}>{options.lob.find((o) => o.value === v)?.label ?? v}</span>
            ) : (
              <IdentityTag key={v} hue={entityHue(v)}>
                {options.lob.find((o) => o.value === v)?.label ?? v}
              </IdentityTag>
            ),
          )}
        </span>
      ) : (
        names(lobs, options.lob, "Any")
      ),
    },
    { field: "type", k: "Type", shown: options.type?.find((o) => o.value === type)?.label ?? names([type], [], "") },
  ];

  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {rows.map((r) => (
          <div key={r.field} className="contents">
            <dt className="text-muted-foreground">{r.k}</dt>
            <dd className="min-w-0 break-words">
              {editing === r.field ? (
                r.field === "type" ? (
                  <TypeForm value={type} options={options.type ?? []} pending={pending} onCancel={() => setEditing(null)} onSave={(v) => run(() => setType(v), () => setEditing(null))} />
                ) : (
                  <ChecksForm
                    label={r.k}
                    values={r.field === "topic" ? topics : lobs}
                    options={options[r.field]}
                    pending={pending}
                    onCancel={() => setEditing(null)}
                    onSave={(values) => run(() => setTags({ field: r.field as "topic" | "lob", values }), () => setEditing(null))}
                  />
                )
              ) : (
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span>{r.shown}</span>
                  {canWrite && (r.field !== "type" || options.type) && (
                    <button type="button" onClick={() => setEditing(r.field)} className={LINK} aria-label={`Change ${r.k.toLowerCase()}`}>
                      Change
                    </button>
                  )}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {suggestion && canWrite && !editing && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
          <span>Suggested by the tagging pass: {suggestion}</span>
          <button type="button" disabled={pending} onClick={() => run(accept)} className={LINK}>
            Add
          </button>
        </p>
      )}
    </div>
  );
}

function ChecksForm({ label, values, options, pending, onSave, onCancel }: { label: string; values: string[]; options: Option[]; pending: boolean; onSave: (v: string[]) => void; onCancel: () => void }) {
  const [picked, setPicked] = useState(new Set(values));
  const id = useId();
  const changed = picked.size !== values.length || values.some((v) => !picked.has(v));
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) onSave(options.map((o) => o.value).filter((v) => picked.has(v)));
      }}
    >
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{label}</legend>
        {options.map((o) => (
          <label key={o.value} htmlFor={`${id}-${o.value}`} className="flex items-center gap-2">
            <input
              id={`${id}-${o.value}`}
              type="checkbox"
              checked={picked.has(o.value)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(o.value);
                else next.delete(o.value);
                setPicked(next);
              }}
              className={CHECKBOX}
            />
            {o.label}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!changed} pending={pending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TypeForm({ value, options, pending, onSave, onCancel }: { value: string; options: Option[]; pending: boolean; onSave: (v: string) => void; onCancel: () => void }) {
  const [picked, setPicked] = useState(value);
  const id = useId();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (picked !== value) onSave(picked);
      }}
    >
      <label htmlFor={id} className="sr-only">
        Type
      </label>
      <ChoiceSelect id={id} value={picked} onValueChange={setPicked} options={options} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={picked === value} pending={pending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
