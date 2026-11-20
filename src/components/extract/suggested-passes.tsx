"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import { ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useUndo } from "@/components/shell/undo";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";

export type GateRow = RequirementView & { gate: NonNullable<RequirementView["gate"]> };

type Said = { ok: boolean; message: string; batch?: string };
/** Upload-to-draft P2b-2: marking the gates Signet suggested as met (gate_record_suggested), and that press's Undo. */
export interface SuggestedActs {
  record: (rfp_id: string, gate_ids?: string[], notes?: string) => Promise<Said>;
  unrecord: (rfp_id: string, batch: string) => Promise<Said>;
}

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
        className={cn(LINK_ALONE, "flex w-fit items-center gap-1 text-table select-none")}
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
 * The suggested passes, settled together (Today's gates act and the Gates filter). Nothing is checked until the person
 * checks it. Each is recorded as its own pass under their name, with their words if they write any (D-545: optional), and
 * the press has one Undo, gate by gate (gate_record_suggested, as Start's gates card).
 */
function SuggestedPasses({
  rfpId,
  actorName,
  passes,
  acts,
  onRecorded,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  passes: GateRow[];
  acts: SuggestedActs;
  /** Called with the gate ids just recorded; the default refreshes the page. */
  onRecorded?: (gate_ids: string[]) => void;
}) {
  const ids = useId();
  const router = useRouter();
  const { offer } = useUndo();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const picked = passes.filter((g) => checked.has(g.gate.gate_id));
  const missing = picked.length === 0 ? "Check the gates to record." : null;

  return (
    <form
      aria-label={`Record the ${passes.length} likely passes together`}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const gate_ids = picked.map((g) => g.gate.gate_id);
        setError(null);
        start(async () => {
          const r = await acts.record(rfpId, gate_ids, notes.trim() || undefined);
          if (!r.ok) {
            setError(r.message);
            router.refresh();
            return;
          }
          const batch = r.batch;
          const said = `${r.message.replace(/\.$/, "")} as ${actorName}.`;
          if (batch) offer({ message: said, undo: async () => { const u = await acts.unrecord(rfpId, batch); router.refresh(); return u; } });
          else toast(said);
          const done = gate_ids;
          setChecked(new Set());
          setNotes("");
          if (onRecorded) onRecorded(done);
          else router.refresh();
        });
      }}
    >
      <p className="text-meta text-pretty text-muted-foreground">Check the ones you have read. Each is recorded as its own pass under your name.</p>
      <div className="flex items-center gap-3 text-table">
        <button type="button" className={LINK_ALONE} onClick={() => setChecked(new Set(passes.map((g) => g.gate.gate_id)))}>
          Check all {passes.length}
        </button>
        {checked.size > 0 && (
          <button type="button" className={LINK_ALONE} onClick={() => setChecked(new Set())}>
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
          Notes (optional)
        </label>
        <Textarea id={`${ids}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-14" rows={2} placeholder="Signet suggested it is met." />
      </div>
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} variant="outline">
          Record {picked.length || ""} as pass
        </SubmitButton>
        <RecordsAs actorName={actorName} className="text-meta" />
      </div>
    </form>
  );
}
