"use client";

import { useState } from "react";
import { choiceClass, HELP, LEGEND, RADIO, useMoveOn } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { ActBar, DetailScroll } from "./act-parts";

type Choice = "same" | "different";

const CHOICES: Record<Choice, { label: string; hint: string; done: string }> = {
  same: {
    label: "Same RFP",
    hint: "The CRM record is tied to this RFP. A copy the CRM sync added closes as a duplicate. Dates the two disagree on wait for you in Today.",
    done: "Tied to the CRM record",
  },
  different: {
    label: "Different RFPs",
    hint: "The next CRM sync adds the CRM's record as its own RFP.",
    done: "Kept apart",
  },
};

export interface CrmMatchSide {
  name: string;
  issuer: string | null;
  due: string;
  extra?: string | null;
}

/** crm_match (D-148): one question, answered once: is the CRM's record this RFP? */
export function CrmMatchForm({
  rfpId,
  recordId,
  actorName,
  here,
  crm,
  head,
  decide,
}: {
  rfpId: string;
  recordId: string;
  actorName: string;
  here: CrmMatchSide;
  crm: CrmMatchSide;
  head: React.ReactNode;
  decide: (formData: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const [choice, setChoice] = useState<Choice | "">("");
  const moveOn = useMoveOn<{ choice: Choice | "" }>((d) => setChoice(d.choice));

  const side = (title: string, s: CrmMatchSide) => (
    <div className="grid content-start gap-0.5 rounded-md border border-border p-3 text-table">
      <p className="text-meta text-muted-foreground">{title}</p>
      <p className="font-semibold text-pretty">{s.name}</p>
      {/* Grey is for labels (PR 6): the issuer and the due date are what the two sides are compared on, so they are ink. */}
      {s.issuer && <p>{s.issuer}</p>}
      <p>Due {s.due}</p>
      {s.extra && <p className="text-muted-foreground">{s.extra}</p>}
    </div>
  );

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        moveOn.record(() => decide(formData), { what: choice ? CHOICES[choice].done : undefined, data: { choice } });
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      <input type="hidden" name="zoho_record_id" value={recordId} />
      <DetailScroll>
        {head}
        <div className="@container mt-5 max-w-2xl">
          <div className="grid gap-3 @lg:grid-cols-2">
            {side("In the app", here)}
            {side("In the CRM", crm)}
          </div>
        </div>
        <fieldset className="mt-5 grid max-w-md gap-1.5">
          <legend className={LEGEND}>Are they the same RFP?</legend>
          {(Object.keys(CHOICES) as Choice[]).map((c) => (
            <label key={c} className={choiceClass(choice === c)}>
              <input type="radio" name="choice" value={c} checked={choice === c} onChange={() => setChoice(c)} className={RADIO} />
              {CHOICES[c].label}
            </label>
          ))}
          {choice && <p className={HELP}>{CHOICES[choice].hint}</p>}
        </fieldset>
      </DetailScroll>
      <ActBar actor={actorName}>
        <SubmitButton missing={choice ? null : "Pick whether they are the same RFP."}>
          Record
        </SubmitButton>
      </ActBar>
    </form>
  );
}
