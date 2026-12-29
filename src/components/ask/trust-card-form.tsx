"use client";

import { useState, useTransition } from "react";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { TrustDecisionForm, trustMissing } from "@/components/library/trust-decision-form";
import type { BeforeApprove } from "@/lib/library/before-approve";
import { ENTRY_CHOICES, TRUST_CHOICE_SPEC, entryChoiceSpec, trustReasonAsked, type EntryChoice, type TrustChoice } from "@/lib/library/trust-decision";

export interface TrustDrawn {
  checks: BeforeApprove | null;
  suggested: { choice: TrustChoice; from: string } | null;
}

/** "One decision has one form": the entry page's trust decision on an always-human card. The expert's verdict is a
 * suggestion, never picked or filled in. */
export function TrustCardForm({ checks, suggested, recordsAs, press }: TrustDrawn & { recordsAs: string; press: (input: { choice: string; note: string; conditions: string }) => Promise<{ ok: boolean; message: string }> }) {
  const [choice, setChoice] = useState<EntryChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const spec = choice ? entryChoiceSpec(choice) : null;
  // Approving over a blocked claim or a contradicted figure asks for a reason, as on the entry's page.
  const reasonAsked = trustReasonAsked(spec, choice, !!checks?.blocking);
  const missing = trustMissing(spec, { conditions });

  return (
    <form
      aria-label="Trust decision"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!choice || missing || pending) return;
        setError(null);
        start(async () => {
          const r = await press({ choice, note, conditions: spec?.needs === "conditions" ? conditions : "" });
          if (!r.ok) setError(r.message);
        });
      }}
    >
      <TrustDecisionForm
        choices={ENTRY_CHOICES.map((c) => ({ value: c, spec: entryChoiceSpec(c) }))}
        choice={choice}
        onChoice={(c) => {
          setChoice(c);
          setError(null);
        }}
        conditions={conditions}
        onConditions={setConditions}
        note={note}
        onNote={setNote}
        reasonAsked={reasonAsked}
        missing={missing}
        pending={pending}
        error={error}
        act={spec?.act ?? "Record trust decision"}
        actorName={recordsAs}
        lead={
          (checks || suggested) && (
            <>
              {checks && <BeforeApproveBlock checks={checks} className="border-b border-border pb-3" />}
              {suggested && (
                <p className="text-table text-pretty text-muted-foreground">
                  {suggested.from} suggests <span className="text-foreground">{TRUST_CHOICE_SPEC[suggested.choice].label.toLowerCase()}</span>.
                </p>
              )}
            </>
          )
        }
      />
    </form>
  );
}
