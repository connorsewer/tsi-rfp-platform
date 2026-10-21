"use client";

import { useState } from "react";
import { useMoveOn } from "@/components/tsi/human-act";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { SubmitButton } from "@/components/tsi/submit-button";
import type { AssignOwnerResult } from "@/app/work/actions";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";


/**
 * assign_owner inline (WO-UI-06). The RFP header's OwnerForm is a dialog, so
 * Today renders the same two fields in place and posts them to the same
 * `assignOwner` action with the same field names. Nothing is preselected.
 */
export function OwnerInlineForm({
  rfpId,
  actorId,
  actorName,
  roster,
  head,
  assign,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  roster: Array<{ person_id: string; name: string }>;
  nextHref: string;
  head: React.ReactNode;
  assign: (formData: FormData) => Promise<AssignOwnerResult>;
}) {
  const [owner, setOwner] = useState("");
  const [lead, setLead] = useState("");
  const [error, setError] = useState<string | null>(null);
  const moveOn = useMoveOn<{ owner: string; lead: string }>((d) => {
    setOwner(d.owner);
    setLead(d.lead);
  });
  const people = [{ person_id: actorId, name: `${actorName} (you)` }, ...roster.filter((p) => p.person_id !== actorId)];
  const ready = !!owner || !!lead;

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        // D-100: the queue moves on now; the assignment is written once its Undo runs out.
        moveOn.record(
          async () => {
            const r = await assign(formData);
            return { ok: r.ok, message: r.ok ? "" : (r.error ?? "The owner wasn't recorded.") };
          },
          { what: owner && lead ? "Deal owner and lead assigned" : owner ? "Deal owner assigned" : "Lead assigned", data: { owner, lead } },
        );
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      <input type="hidden" name="actor_id" value={actorId} />
      <DetailScroll>
        {head}
        <div className="mt-5 grid max-w-xl gap-4 @xl:grid-cols-2">
          {(
            [
              ["opportunity_owner_id", "Opportunity owner", "Accountable for the pursuit", owner, setOwner],
              ["rfp_lead_id", "RFP lead", "Runs the response day to day", lead, setLead],
            ] as const
          ).map(([name, text, help, value, set]) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`today_${name}`} className="text-table">
                {text}
              </label>
              <ChoiceSelect
                id={`today_${name}`}
                name={name}
                value={value}
                onValueChange={set}
                placeholder="Choose a person"
                aria-describedby={`today_${name}_help`}
                options={people.map((p) => ({ value: p.person_id, label: p.name }))}
              />
              <p id={`today_${name}_help`} className="text-meta text-muted-foreground">
                {help}
              </p>
            </div>
          ))}
        </div>
        {error && (
          <FormError className="mt-3">
            {error}
          </FormError>
        )}
      </DetailScroll>
      <ActBar actor={actorName}>
        <SubmitButton missing={ready ? null : "Choose a deal owner, a lead, or both."}>Assign</SubmitButton>
      </ActBar>
    </form>
  );
}
