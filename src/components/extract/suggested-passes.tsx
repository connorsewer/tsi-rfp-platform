"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";

export type GateRow = RequirementView & { gate: NonNullable<RequirementView["gate"]> };

const CHECKBOX = "size-4 shrink-0 accent-primary outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

/**
 * The suggested passes, settled together (Today's gates act and the Gates filter, audit D-09).
 * Nothing is checked until the person checks it, and the one rationale they write is recorded
 * on every gate, each as its own decision under their name.
 */
export function SuggestedPasses({
  rfpId,
  actorId,
  actorName,
  passes,
  recordPasses,
  onRecorded,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  passes: GateRow[];
  recordPasses: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  /** Called with the gate ids just recorded; the default refreshes the page. */
  onRecorded?: (gate_ids: string[]) => void;
}) {
  const ids = useId();
  const router = useRouter();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const picked = passes.filter((g) => checked.has(g.gate.gate_id));
  const missing = picked.length === 0 ? "Check the gates to record" : !notes.trim() ? "Say what settled them" : null;

  return (
    <section aria-label={`Record the ${passes.length} likely passes together`} className="flex flex-col gap-3">
      <p className="text-xs text-pretty text-muted-foreground">Check the ones you&rsquo;ve read. Each is recorded as its own pass under your name, with the rationale below.</p>
      <div className="flex items-center gap-3 text-[13px]">
        <button type="button" className="text-link underline-offset-2 hover:underline" onClick={() => setChecked(new Set(passes.map((g) => g.gate.gate_id)))}>
          Check all {passes.length}
        </button>
        {checked.size > 0 && (
          <button type="button" className="text-link underline-offset-2 hover:underline" onClick={() => setChecked(new Set())}>
            Clear
          </button>
        )}
      </div>
      <ul className="flex max-h-72 flex-col overflow-y-auto rounded-sm border border-border">
        {passes.map((g) => {
          const on = checked.has(g.gate.gate_id);
          return (
            <li key={g.gate.gate_id} className="border-b border-border last:border-b-0">
              <label className={cn("flex cursor-pointer items-start gap-2.5 px-3 py-2 text-[13px]", on ? "bg-selection" : "hover:bg-surface-hover")}>
                <input
                  type="checkbox"
                  className={cn(CHECKBOX, "mt-0.5")}
                  checked={on}
                  onChange={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(g.gate.gate_id)) next.delete(g.gate.gate_id);
                      else next.add(g.gate.gate_id);
                      return next;
                    })
                  }
                />
                <span className="w-12 shrink-0 font-medium tabular-nums">{g.label}</span>
                <span className="min-w-0 flex-1 text-pretty">
                  {g.text}
                  <span className="mt-0.5 block text-xs text-muted-foreground">{g.gate.rationale}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-notes`} className="text-[13px] font-medium">
          Rationale for the checked gates
        </label>
        <Textarea id={`${ids}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-14" rows={2} placeholder="What you checked them against" />
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={!!missing || pending}
          aria-busy={pending}
          onClick={() => {
            const fd = new FormData();
            for (const g of picked) fd.append("gate_id", g.gate.gate_id);
            fd.set("decided_by", actorId);
            fd.set("notes", notes.trim());
            setError(null);
            start(async () => {
              const r = await recordPasses(rfpId, fd);
              if (!r.ok) {
                setError(r.message);
                router.refresh();
                return;
              }
              toast(`${r.message.replace(/\.$/, "")} as ${actorName}`);
              const done = picked.map((g) => g.gate.gate_id);
              setChecked(new Set());
              setNotes("");
              if (onRecorded) onRecorded(done);
              else router.refresh();
            });
          }}
        >
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          Record {picked.length || ""} as pass
        </Button>
        <span className="text-xs text-muted-foreground">
          Records as <b className="font-medium text-foreground">{actorName}</b>
          {missing ? ` · ${missing}` : ""}
        </span>
      </div>
    </section>
  );
}
