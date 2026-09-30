"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChecklistCard } from "@/components/today/checklist-card";
import { Button } from "@/components/ui/button";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";

/** One check as the page reads it: plain data, names and dates already in words. */
export interface StageCheckView {
  key: string;
  label: string;
  done: boolean;
  not_applicable: boolean;
  /** "Nikki Parker, Sep 30" when done. */
  who: string | null;
  note: string | null;
}

/**
 * D-151. A stage's portal checks where that stage's work happens (Draft and Review on Final QA,
 * Submit under Readiness, and in Today's act). Each check is its own Done, with an optional note
 * on what was found: no box to tick all at once. The card goes away once every check is on the record.
 */
export function StageChecks({
  rfpId,
  stage,
  title,
  note,
  checks,
  confirm,
}: {
  rfpId: string;
  stage: "draft" | "review" | "submit";
  title: string;
  note: string;
  checks: StageCheckView[];
  confirm: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
}) {
  return (
    <div className="-mx-4 @container">
      <ChecklistCard
        title={title}
        note={note}
        steps={checks.map((c) => ({
          key: c.key,
          label: c.label,
          done: c.done || c.not_applicable,
          detail: c.not_applicable ? "Not applicable: no portal" : c.done ? [c.who, c.note].filter(Boolean).join(" · ") || undefined : undefined,
          act: <CheckDone rfpId={rfpId} stage={stage} check={c} confirm={confirm} />,
        }))}
      />
    </div>
  );
}

function CheckDone({ rfpId, stage, check, confirm }: { rfpId: string; stage: string; check: StageCheckView; confirm: (rfp_id: string, formData: FormData) => Promise<PackageActionResult> }) {
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("stage", stage);
        fd.set("key", check.key);
        fd.set("note", note.trim());
        start(async () => {
          const r = await confirm(rfpId, fd);
          toast(r.message);
          if (r.ok) {
            setNote("");
            router.refresh();
          }
        });
      }}
    >
      <input
        aria-label={`What you found: ${check.label} (optional)`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={300}
        placeholder="What you found (optional)"
        className="h-control w-full min-w-0 rounded-sm border border-border-strong bg-surface px-2 text-table text-foreground placeholder:text-tertiary focus-visible:focus-ring @md:w-56"
      />
      <Button type="submit" size="sm" variant="outline" pending={pending}>
        Done
      </Button>
    </form>
  );
}
