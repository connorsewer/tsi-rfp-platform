"use client";

import { Recorder } from "@/components/shell/signed-in";
import { ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";

export type GateRow = RequirementView & { gate: NonNullable<RequirementView["gate"]> };

/** "Record the N likely passes together", opening the form below it. One disclosure for Gates and Today. */
export function SuggestedPassesDisclosure({ className, ...props }: Parameters<typeof SuggestedPasses>[0] & { className?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex w-fit items-center gap-1 rounded-xs text-table text-link underline-offset-2 outline-none select-none hover:underline focus-visible:focus-ring"
      >
        <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-(--dur-1) ease-out-ui", open && "rotate-90")} />
        Record the {props.passes.length} likely passes together
      </button>
      {open && (
        <div id={id} className="mt-3 max-w-3xl pb-2">
          <SuggestedPasses {...props} />
        </div>
      )}
    </div>
  );
}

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
      <p className="text-meta text-pretty text-muted-foreground">Check the ones you&rsquo;ve read. Each is recorded as its own pass under your name, with the rationale below.</p>
      <div className="flex items-center gap-3 text-table">
        <button type="button" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring" onClick={() => setChecked(new Set(passes.map((g) => g.gate.gate_id)))}>
          Check all {passes.length}
        </button>
        {checked.size > 0 && (
          <button type="button" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring" onClick={() => setChecked(new Set())}>
            Clear
          </button>
        )}
      </div>
      <ul className="flex max-h-72 flex-col overflow-y-auto rounded-sm border border-border">
        {passes.map((g) => {
          const on = checked.has(g.gate.gate_id);
          return (
            <li key={g.gate.gate_id} className="border-b border-border last:border-b-0">
              <label className={cn("flex cursor-pointer items-start gap-2.5 px-3 py-2 text-table", on ? "row-selected" : "hover:bg-surface-hover")}>
                <Checkbox
                  className="mt-0.5"
                  checked={on}
                  onCheckedChange={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(g.gate.gate_id)) next.delete(g.gate.gate_id);
                      else next.add(g.gate.gate_id);
                      return next;
                    })
                  }
                />
                <span className="w-12 shrink-0 tabular-nums">{g.label}</span>
                <span className="min-w-0 flex-1 text-pretty">
                  {g.text}
                  <span className="mt-0.5 block text-meta text-muted-foreground">{g.gate.rationale}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-notes`} className="text-table">
          Rationale for the checked gates
        </label>
        <Textarea id={`${ids}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-14" rows={2} placeholder="What you checked them against" />
      </div>
      {error && (
        <p role="alert" className="text-table text-gov-contradicts">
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
          {pending && <Spinner />}
          Record {picked.length || ""} as pass
        </Button>
        <span className="text-meta text-muted-foreground">
          Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
          {missing ? ` · ${missing}` : ""}
        </span>
      </div>
    </section>
  );
}
