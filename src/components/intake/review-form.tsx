"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActFooter, submitOnModEnter, typingInField } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { IntakeDecisionItem } from "@/lib/intake/intake-view";
import { INTAKE_DECISIONS } from "@/lib/intake/outcomes";
import { addToRfp, classify, classifyWaiting, convert, review } from "@/app/intake/actions";
import { IntakeDecisionFields, useIntakeDecision } from "./intake-decision";

/**
 * AI-TASK-001 again. New mail is read on arrival (I-01), so this shows only for an item with
 * no reading: one that arrived before that, or one the provider refused. C runs it.
 */
export function ClassifyButton({ intake_event_id, retry = false }: { intake_event_id: string; retry?: boolean }) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingInField(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        document.getElementById("run-classifier")?.click();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button
        id="run-classifier"
        type="button"
        variant="outline"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            setNotice(null);
            const r = await classify(intake_event_id);
            if (!r.ok) setNotice(r.error ?? "The classifier didn't run.");
            else if (r.notice) setNotice(r.notice);
            else toast("Read. The suggestion is marked; you still pick the outcome.");
            router.refresh();
          })
        }
      >
        {pending && <LoaderCircle aria-hidden className="animate-spin" />}
        {pending ? "Reading" : retry ? "Try the classifier again" : "Read it now"}
        {!pending && <KbdHint>C</KbdHint>}
      </Button>
      {notice && (
        <span role="status" className="text-[13px] text-pretty text-muted-foreground">
          {notice}
        </span>
      )}
    </span>
  );
}

/**
 * intake.md "Record an outcome", HumanActForm shape, with the shared decision fields (I-02):
 * the same six outcomes and fields as Today. No outcome is preselected; 1 to 6 pick one.
 */
export function IntakeDecisionForm({ item, rfps, actorName = "Nikki Parker" }: { item: IntakeDecisionItem; rfps: RfpChoice[]; actorName?: string }) {
  const ids = useId();
  const d = useIntakeDecision(item);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const setOutcome = d.setOutcome;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingInField(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      const n = Number(e.key);
      if (n >= 1 && n <= INTAKE_DECISIONS.length) {
        e.preventDefault();
        setOutcome(INTAKE_DECISIONS[n - 1].value);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOutcome]);

  return (
    <form
      id="outcome-form"
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (d.missing || pending) return;
        setError(null);
        start(async () => {
          const r = await d.submit({ review, convert, addToRfp }, item.id);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          if (d.converting) {
            toast("RFP created. The files moved into its package.");
            router.push(`/rfps/${r.rfp_id}`);
            return;
          }
          toast(d.adding ? "Added. The files are in that RFP's package." : `Recorded: ${d.outcomeLabel.toLowerCase()}.`);
          d.reset(item);
          router.refresh();
        });
      }}
    >
      <IntakeDecisionFields id={ids} state={d} item={item} rfps={rfps} keys />
      <ActFooter act={d.converting ? "Create the RFP" : d.adding ? "Add to the RFP" : "Record outcome"} actorName={actorName} pending={pending} missing={d.missing ? `${d.missing}.` : null} error={error} />
    </form>
  );
}

/** I-01: the items that arrived before reading on arrival, read in the background in one go. */
export function ClassifyWaitingButton({ count }: { count: number }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      type="button"
      variant="outline"
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          const r = await classifyWaiting();
          toast(r.notice ?? "Reading.");
          window.setTimeout(() => router.refresh(), 4000);
        })
      }
    >
      {pending && <LoaderCircle aria-hidden className="animate-spin" />}
      Read the {count} unread
    </Button>
  );
}
