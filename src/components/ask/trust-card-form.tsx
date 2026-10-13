"use client";

import { useState, useTransition } from "react";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { TrustDecisionForm, trustMissing } from "@/components/library/trust-decision-form";
import type { BeforeApprove } from "@/lib/library/before-approve";
import { APPROVALS, ENTRY_CHOICES, TRUST_CHOICE_SPEC, entryChoiceSpec, type EntryChoice, type TrustChoice } from "@/lib/library/trust-decision";

/** What a trust decision's preview gives its card: the checks on the entry's current text and an expert's verdict, as its page shows them. */
export interface TrustDrawn {
  checks: BeforeApprove | null;
  suggested: { choice: TrustChoice; from: string } | null;
}

/**
 * Design call B13, "one decision has one form", on an always-human card: the entry page's trust decision, hosted as its sheet
 * hosts it. The checks first, then the expert's verdict as a suggestion (never picked, and never filled in), the six choices,
 * conditions when the choice takes them, why, "Records as" and the button named by the choice. Its submit is the card's press.
 */
export function TrustCardForm({ checks, suggested, recordsAs, press }: TrustDrawn & { recordsAs: string; press: (input: { choice: string; note: string; conditions: string }) => Promise<{ ok: boolean; message: string }> }) {
  const [choice, setChoice] = useState<EntryChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const spec = choice ? entryChoiceSpec(choice) : null;
  // Approving over a blocked claim or a contradicted figure needs a reason (A-02), as on the entry's page.
  const noteNeeded = spec?.needs === "note" || (!!checks?.blocking && !!choice && APPROVALS.has(choice));
  const missing = trustMissing(spec, { conditions, note, noteNeeded });

  return (
    <form
      aria-label="Trust decision"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!choice || missing || pending) return;
        setError(null);
        start(async () => {
          // Conditions go only with the choice that takes them, as the card asks for them.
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
        noteNeeded={noteNeeded}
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
