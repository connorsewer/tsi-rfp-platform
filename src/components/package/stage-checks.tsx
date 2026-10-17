"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChecklistCard } from "@/components/today/checklist-card";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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
  ask_method,
  confirm,
  setMethod,
  quiet = false,
}: {
  rfpId: string;
  stage: "draft" | "review" | "submit";
  title: string;
  note: string;
  checks: StageCheckView[];
  /** The files never said how it's submitted: one question first, so the portal checks can go. */
  ask_method?: boolean;
  confirm: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
  setMethod: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;
  /** The card sits in a section card of its own that carries the title; each Done is a quiet link (rule 7). */
  quiet?: boolean;
}) {
  const method = ask_method ? [{ key: "submission_method", label: "How is this submitted?", done: false, detail: "The portal checks only apply to a portal.", act: <MethodPick rfpId={rfpId} setMethod={setMethod} /> }] : [];
  // Change 16: the card sits inside a Section or a queue row, so it brings no rule and no inset of its own;
  // spacing, not rules, separates nested blocks.
  return (
    <div className="@container [&>section]:border-b-0 [&>section]:px-0 [&>section]:py-0">
      <ChecklistCard
        title={title}
        bare={quiet}
        note={note}
        steps={[...method, ...checks.map((c) => ({
          key: c.key,
          label: c.label,
          done: c.done || c.not_applicable,
          detail: c.not_applicable ? "Not applicable: no portal" : c.done ? [c.who, c.note].filter(Boolean).join(" · ") || undefined : undefined,
          act: <CheckDone rfpId={rfpId} stage={stage} check={c} confirm={confirm} quiet={quiet} />,
        }))]}
      />
    </div>
  );
}

function CheckDone({ rfpId, stage, check, confirm, quiet }: { rfpId: string; stage: string; check: StageCheckView; confirm: (rfp_id: string, formData: FormData) => Promise<PackageActionResult>; quiet: boolean }) {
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
      {quiet ? (
        <button type="submit" disabled={pending} className={cn(LINK_ALONE, "shrink-0 disabled:opacity-60")}>
          Done
        </button>
      ) : (
        <Button type="submit" size="sm" variant="outline" pending={pending}>
          Done
        </Button>
      )}
    </form>
  );
}

const METHODS = [
  { value: "portal", label: "Portal" },
  { value: "email", label: "Email" },
  { value: "hard_copy", label: "Hard copy" },
] as const;

function MethodPick({ rfpId, setMethod }: { rfpId: string; setMethod: (rfp_id: string, formData: FormData) => Promise<PackageActionResult> }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const pick = (method: string) => {
    const fd = new FormData();
    fd.set("method", method);
    setPicked(method);
    start(async () => {
      const r = await setMethod(rfpId, fd);
      toast(r.message);
      if (r.ok) router.refresh();
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="How is this submitted?">
      {METHODS.map((m) => (
        <Button key={m.value} type="button" size="sm" variant="outline" pending={pending && picked === m.value} onClick={() => !pending && pick(m.value)}>
          {m.label}
        </Button>
      ))}
    </div>
  );
}
