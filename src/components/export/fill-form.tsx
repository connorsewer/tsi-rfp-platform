"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { ExportActionResult } from "@/app/rfps/[rfp_id]/export/actions";

const FIELD = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** Pick the client's workbook, then fill it. One questionnaire, one new file. */
export function FillForm({
  rfpId,
  items,
  submit,
  hint,
}: {
  rfpId: string;
  items: Array<{ package_item_id: string; name: string }>;
  submit: (rfp_id: string, formData: FormData) => Promise<ExportActionResult>;
  hint?: string;
}) {
  const [result, setResult] = useState<ExportActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <div className="grid gap-1">
        <label htmlFor="package_item_id" className="text-xs font-semibold text-muted-foreground">
          Questionnaire
        </label>
        <select id="package_item_id" name="package_item_id" className={FIELD} defaultValue={items[0]?.package_item_id}>
          {items.map((item) => (
            <option key={item.package_item_id} value={item.package_item_id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
          {pending ? "Filling…" : "Fill the questionnaire"}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : hint}
        </p>
      </div>
    </form>
  );
}
