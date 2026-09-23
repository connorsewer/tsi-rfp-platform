"use client";

import { LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import { FIELD_LABEL, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";

const SELECT = "h-8 w-full max-w-md rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

/** submit.md "Fill the questionnaire": pick the client's workbook, then fill it. One questionnaire, one new file. */
export function FillForm({
  rfpId,
  items,
  submit,
  hint,
}: {
  rfpId: string;
  items: Array<{ package_item_id: string; name: string }>;
  submit: (rfp_id: string, formData: FormData) => Promise<ActResult>;
  hint?: string;
}) {
  const ids = useId();
  const [item, setItem] = useState(items[0]?.package_item_id ?? "");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!item || pending) return;
        const fd = new FormData();
        fd.set("package_item_id", item);
        run(fd, setError);
      }}
    >
      <label htmlFor={`${ids}-q`} className={FIELD_LABEL}>
        Questionnaire
      </label>
      <select id={`${ids}-q`} value={item} onChange={(e) => setItem(e.target.value)} className={SELECT}>
        {items.map((i) => (
          <option key={i.package_item_id} value={i.package_item_id}>
            {i.name}
          </option>
        ))}
      </select>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending || !item} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          {pending ? "Filling the questionnaire" : "Fill the questionnaire"}
        </Button>
        {error ? (
          <span role="alert" className="text-[13px] text-pretty text-gov-contradicts">
            The export didn&rsquo;t run: {error}
          </span>
        ) : (
          hint && <span className="text-[13px] text-muted-foreground">{hint}</span>
        )}
      </div>
    </form>
  );
}
