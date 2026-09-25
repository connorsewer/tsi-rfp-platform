"use client";

import { Recorder } from "@/components/shell/signed-in";
import { RADIO } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { overlayOpen } from "@/components/tsi/unsaved-guard";
import { toast } from "sonner";
import { encode } from "@/components/tsi/governance-map";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import { cn } from "@/lib/utils";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { Spinner } from "@/components/ui/spinner";

/** The dispositions a suggestion points at. A different pick asks why it differs. */
const SUGGESTED_DISPOSITION: Record<string, readonly string[]> = {
  pass_candidate: ["pass"],
  conditional_candidate: ["exception_approved", "equivalent_control_accepted"],
  unresolved: ["unresolved"],
  likely_fail_candidate: ["fail"],
};

/** Backlog M19: the two ways past an unmet gate, said under the choices once one is picked. */
const EXCEPTION_HELP: Record<string, string> = {
  exception_approved: "TSI doesn't meet it, and leadership accepts the gap.",
  equivalent_control_accepted: "TSI meets it another way, with an equivalent control.",
};

export function differsFromSuggestion(suggested: string | null | undefined, disposition: string): boolean {
  if (!suggested || !disposition) return false;
  return !(SUGGESTED_DISPOSITION[suggested] ?? []).includes(disposition);
}

/**
 * package.md gate sheet, in the HumanActForm shape (components.md): the suggestion is a
 * dashed chip and never preselected, six radios with 1 to 6, a required rationale that
 * becomes an override reason when the pick differs from the suggestion, "Records as",
 * and one act-named button. Nothing else in the app writes a disposition.
 */
export function GateForm({
  rfpId,
  gateId,
  current,
  suggested,
  actorId,
  actorName = "Nikki Parker",
  record,
  keys = false,
  onRecorded,
}: {
  rfpId: string;
  gateId: string;
  current: string;
  /** The gate's `system_classification`, when the caller has it. */
  suggested?: string | null;
  actorId: string;
  actorName?: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  /** Own 1 to 6 and ⌘↵ while this form is the open sheet. */
  keys?: boolean;
  /** Runs after the disposition is recorded, before the refresh (Today moves on from here). */
  onRecorded?: () => void;
}) {
  const [disposition, setDisposition] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const notesId = useId();
  const differs = differsFromSuggestion(suggested, disposition);

  const missing = !disposition ? "Choose a disposition." : !notes.trim() ? (differs ? "Say why this differs from the suggestion." : "Say what settled it.") : null;

  const submit = () => {
    if (missing || pending) return;
    const formData = new FormData();
    formData.set("gate_id", gateId);
    formData.set("decided_by", actorId);
    formData.set("final_disposition", disposition);
    formData.set("notes", notes.trim());
    setError(null);
    start(async () => {
      const r = await record(rfpId, formData);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      setDisposition("");
      setNotes("");
      onRecorded?.();
      router.refresh();
    });
  };

  useEffect(() => {
    if (!keys) return;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || overlayOpen()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submit();
        return;
      }
      const t = e.target as HTMLElement | null;
      if (t && (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[1-6]$/.test(e.key)) {
        e.preventDefault();
        setDisposition(GATE_FINAL_DISPOSITION[Number(e.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {current !== "unresolved" && (
        <p className="text-table text-muted-foreground">
          Recorded now: <span className="font-semibold text-foreground">{encode("gate_disposition", current).label.toLowerCase()}</span>. A new disposition goes on the record beside it.
        </p>
      )}
      <fieldset>
        <legend className="mb-1.5 text-table">Disposition</legend>
        <div className="grid grid-cols-2 gap-1.5 @xl:grid-cols-3">
          {GATE_FINAL_DISPOSITION.map((d, i) => {
            const e = encode("gate_disposition", d);
            return (
              <label
                key={d}
                className={cn(
                  "flex h-(--control-h) cursor-pointer items-center gap-2 rounded-sm border px-2 text-table",
                  disposition === d ? "border-activity bg-selection" : "border-border hover:bg-surface-hover",
                )}
              >
                <input type="radio" name="final_disposition" value={d} checked={disposition === d} onChange={() => setDisposition(d)} className={RADIO} />
                <span className="flex-1 truncate">{e.label}</span>
                {keys && <kbd aria-hidden className="kbd">{i + 1}</kbd>}
              </label>
            );
          })}
        </div>
        {EXCEPTION_HELP[disposition] && <p className="mt-1.5 text-meta text-muted-foreground">{EXCEPTION_HELP[disposition]}</p>}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={notesId} className="text-table">
          {differs ? "Why this differs from the suggestion" : "Rationale"}
        </label>
        <Textarea id={notesId} value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-16" placeholder="What settled it: a document, a person, a policy" />
      </div>
      {error && (
        <p role="alert" className="text-table text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" data-primary-act disabled={!!missing || pending} aria-busy={pending}>
          {pending && <Spinner />}
          Record gate disposition
          {keys && <KbdHint onDark>⌘↵</KbdHint>}
        </Button>
        <span className="text-meta text-muted-foreground">
          Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
          {missing ? ` · ${missing}` : ""}
        </span>
      </div>
    </form>
  );
}
