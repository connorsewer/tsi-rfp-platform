"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar } from "@/components/tsi/avatar";
import { submitOnModEnter } from "@/components/tsi/human-act";
import { useKeys } from "@/components/shell/keymap";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { IntakeDecisionItem, PersonChoice } from "@/lib/intake/intake-view";
import { INTAKE_DECISIONS } from "@/lib/intake/outcomes";
import { addRoutePerson, addToRfp, classify, convert, review, type RouteShare as RouteShareData } from "@/app/intake/actions";
import { RouteShare } from "./route-share";
import { IntakeDecisionFields, useIntakeDecision } from "./intake-decision";
import { Recorder } from "@/components/shell/signed-in";
import { Morph } from "@/components/tsi/morph";
import { FormError } from "@/components/tsi/form-error";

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
        pending={pending}
        onClick={() =>
          start(async () => {
            setNotice(null);
            const r = await classify(intake_event_id);
            if (!r.ok) setNotice(("message" in r ? r.message : undefined) ?? r.error ?? "The classifier didn't run.");
            else if (r.notice) setNotice(r.notice);
            else toast("Read. The suggestion is marked; you still pick the outcome.");
            router.refresh();
          })
        }
      >
        {retry ? "Try the classifier again" : "Read it now"}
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
export function IntakeDecisionForm({
  item,
  rfps,
  people,
  actorName = "Nikki Parker",
  nextHref,
  canAddPeople = false,
}: {
  item: IntakeDecisionItem;
  rfps: RfpChoice[];
  people: PersonChoice[];
  actorName?: string;
  canAddPeople?: boolean;
  /** Audit A5-17: where a recorded outcome moves on to, the next waiting item or the list, as Today does. */
  nextHref?: string;
}) {
  const ids = useId();
  const d = useIntakeDecision(item);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const setOutcome = d.setOutcome;
  const [share, setShare] = useState<RouteShareData | null>(null);

  const formRef = useRef<HTMLFormElement>(null);

  useKeys(
    INTAKE_DECISIONS.map((o, i) => ({
      keys: String(i + 1),
      label: i === 0 ? `Pick an outcome (1 to ${INTAKE_DECISIONS.length})` : undefined,
      run: () => setOutcome(o.value),
    })),
    { layer: "page", within: formRef, group: "Intake" },
  );

  if (share) {
    return (
      <RouteShare share={share}>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setShare(null);
            if (nextHref) router.push(nextHref);
            else {
              d.reset(item);
              router.refresh();
            }
          }}
        >
          {nextHref ? "Next item" : "Done"}
        </Button>
      </RouteShare>
    );
  }

  return (
    <form
      id="outcome-form"
      ref={formRef}
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (d.missing || pending) return;
        setError(null);
        start(async () => {
          const r = await d.submit({ review, convert, addToRfp, addRoutePerson }, item.id);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          if (d.converting) {
            toast("RFP created. The files moved into its package.");
            router.push(`/rfps/${r.rfp_id}`);
            return;
          }
          // D-176: a routing hands back the note to send; it stays on screen until the person moves on.
          if (r.share) {
            setShare(r.share);
            return;
          }
          toast(r.notice ?? (d.adding ? "Added. The files are in that RFP's package." : d.routing ? "Routed." : `Recorded: ${d.outcomeLabel.toLowerCase()}.`));
          if (nextHref) {
            router.push(nextHref);
            return;
          }
          d.reset(item);
          router.refresh();
        });
      }}
    >
      <IntakeDecisionFields id={ids} state={d} item={item} rfps={rfps} people={people} keys canAddPeople={canAddPeople} />
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      {/* Audit SH-18: the same act bar as Today's intake step, who records on the left, the act on the right. */}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 @max-xl:[&_kbd]:hidden">
        <span className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
          <Avatar name={actorName} size="sm" />
          <span className="min-w-0">
            Records as <span className="text-foreground"><Recorder fallback={actorName} /></span>
          </span>
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <SubmitButton hintBefore missing={d.missing && `${d.missing}.`} pending={pending}>
            <Morph>{d.converting ? "Create the RFP" : d.adding ? "Add to the RFP" : "Record outcome"}</Morph>
          </SubmitButton>
        </span>
      </div>
    </form>
  );
}
