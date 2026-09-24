"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar } from "@/components/tsi/avatar";
import { submitOnModEnter, typingInField } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { IntakeDecisionItem } from "@/lib/intake/intake-view";
import { INTAKE_DECISIONS } from "@/lib/intake/outcomes";
import { addToRfp, classify, classifyWaiting, convert, review } from "@/app/intake/actions";
import { IntakeDecisionFields, useIntakeDecision } from "./intake-decision";

/**
 * AI-TASK-001 again. New mail is read on arrival (I-01), so this shows only for an item with
 * no reading: one that arrived before that, or one the provider refused. A paid call, so it
 * runs only from the button, never from a bare key (audit SH-15).
 */
export function ClassifyButton({ intake_event_id, retry = false }: { intake_event_id: string; retry?: boolean }) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button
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
      </Button>
      {notice && (
        <span role="status" className="text-table text-pretty text-muted-foreground">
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
      {error && (
        <p role="alert" className="text-table text-pretty text-gov-contradicts">
          {error}
        </p>
      )}
      {/* Audit SH-18: the same act bar as Today's intake step, who records on the left, the act on the right. */}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 max-sm:[&_kbd]:hidden">
        <span className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
          <Avatar name={actorName} size="sm" />
          <span className="min-w-0">
            Records as <span className="text-foreground">{actorName}</span>
          </span>
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {d.missing && <span className="text-meta text-muted-foreground">{d.missing}</span>}
          <Button type="submit" data-primary-act disabled={!!d.missing || pending} aria-busy={pending}>
            {pending && <LoaderCircle aria-hidden className="animate-spin" />}
            {d.converting ? "Create the RFP" : d.adding ? "Add to the RFP" : "Record outcome"}
            <KbdHint onDark>⌘↵</KbdHint>
          </Button>
        </span>
      </div>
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
