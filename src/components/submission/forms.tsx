"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import type { SubmissionActionResult } from "@/app/rfps/[rfp_id]/submission/actions";

const FIELD = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";
const LABEL = "text-xs font-semibold text-muted-foreground";

type Submit = (rfp_id: string, formData: FormData) => Promise<SubmissionActionResult>;

/** One submit path for all three records: run the action, keep its line, refresh on success. */
function ActionForm({
  rfpId,
  submit,
  action,
  busy,
  hint,
  missing = null,
  children,
}: {
  rfpId: string;
  submit: Submit;
  action: string;
  busy: string;
  hint: string;
  /** Why the submit is disabled: a human choice hasn't been made yet (WO-UI-12). */
  missing?: string | null;
  children: React.ReactNode;
}) {
  const [result, setResult] = useState<SubmissionActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing) return;
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !!missing} aria-busy={pending}>
          {pending ? busy : action}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : (missing ?? hint)}
        </p>
      </div>
    </form>
  );
}

/** The system's reading beside a human choice: dashed and neutral, never a governance hue. */
function SuggestedMark({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-5 w-fit items-center gap-1 rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-xs whitespace-nowrap text-muted-foreground">
      {children}
    </span>
  );
}

/** Label plus the one line that explains the field, above the control it names. */
function Field({ name, children, hint }: { name: string; children: React.ReactNode; hint?: string }) {
  return (
    <>
      <label htmlFor={name} className={LABEL}>
        {children}
      </label>
      {hint && (
        <p id={`${name}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </>
  );
}

function Choice({ name, options, defaultValue }: { name: string; options: readonly string[]; defaultValue?: string }) {
  return (
    <select id={name} name={name} defaultValue={defaultValue ?? options[0]} className={FIELD}>
      {options.map((option) => (
        <option key={option} value={option}>
          {label(option)}
        </option>
      ))}
    </select>
  );
}

/**
 * An always-human choice (AGENTS.md rule 12): starts empty, never preselected
 * (DESIGN.md "Don't preselect the human choice").
 */
function HumanChoice({ name, options, value, onChange, placeholder }: { name: string; options: readonly string[]; value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <select id={name} name={name} value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} required>
      <option value="" disabled>
        {placeholder}
      </option>
      {options.map((option) => (
        <option key={option} value={option}>
          {label(option)}
        </option>
      ))}
    </select>
  );
}

export function AuthorizationForm({
  rfpId,
  actorId,
  methods,
  submit,
  defaultMethod,
}: {
  rfpId: string;
  actorId: string;
  methods: readonly string[];
  /** What the package says about the method. Shown as a suggestion beside the choice, never preselected. */
  defaultMethod?: string;
  submit: Submit;
}) {
  const [method, setMethod] = useState("");
  return (
    <ActionForm
      rfpId={rfpId}
      submit={submit}
      action="Authorize the submission"
      busy="Recording…"
      hint="Nothing is sent. This records who said go."
      missing={method ? null : "Choose a submission method to authorize."}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <Field name="authorized_by">Authorized by</Field>
          <Input id="authorized_by" name="authorized_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
        <div className="grid gap-1">
          <Field name="submission_method">Submission method</Field>
          <HumanChoice name="submission_method" options={methods} value={method} onChange={setMethod} placeholder="Choose a method" />
          {defaultMethod && methods.includes(defaultMethod) && <SuggestedMark>Suggested: {label(defaultMethod).toLowerCase()}, from the package</SuggestedMark>}
        </div>
        <div className="grid gap-1">
          <Field name="package_version">Package version</Field>
          <Input id="package_version" name="package_version" defaultValue="v1" className="h-9" autoComplete="off" />
        </div>
        <div className="grid gap-1 sm:col-span-2">
          <Field name="conditions" hint="One per line. A condition is the only way past an unmet checklist item, and it is kept on the record.">
            Conditions
          </Field>
          <Textarea id="conditions" name="conditions" aria-describedby="conditions-hint" rows={3} placeholder="Pricing appendix covers Q4.01; legal signed off by email on 20 October." />
        </div>
      </div>
    </ActionForm>
  );
}

export function ReceiptForm({
  rfpId,
  actorId,
  methods,
  confirmationTypes,
  submit,
}: {
  rfpId: string;
  actorId: string;
  methods: readonly string[];
  confirmationTypes: readonly string[];
  submit: Submit;
}) {
  return (
    <ActionForm rfpId={rfpId} submit={submit} action="Record the receipt" busy="Recording…" hint="Capture the evidence from wherever the person actually submitted.">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <Field name="submitted_by">Submitted by</Field>
          <Input id="submitted_by" name="submitted_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
        <div className="grid gap-1">
          <Field name="submission_method">Submission method</Field>
          <Choice name="submission_method" options={methods} />
        </div>
        <div className="grid gap-1">
          <Field name="confirmation_type">Confirmation type</Field>
          <Choice name="confirmation_type" options={confirmationTypes} />
        </div>
        <div className="grid gap-1">
          <Field name="confirmation_identifier">Confirmation identifier</Field>
          <Input id="confirmation_identifier" name="confirmation_identifier" className="h-9" autoComplete="off" placeholder="SGI-RFP-26-26-0041" />
        </div>
        <div className="grid gap-1 sm:col-span-2">
          <Field name="evidence_references" hint="One per line. A file path, a screenshot name, or an email subject.">
            Evidence
          </Field>
          <Textarea id="evidence_references" name="evidence_references" aria-describedby="evidence_references-hint" rows={2} placeholder="portal-confirmation.png" />
        </div>
      </div>
    </ActionForm>
  );
}

export function OutcomeForm({ rfpId, actorId, outcomes, submit }: { rfpId: string; actorId: string; outcomes: readonly string[]; submit: Submit }) {
  const [outcome, setOutcome] = useState("");
  return (
    <ActionForm
      rfpId={rfpId}
      submit={submit}
      action="Record the outcome"
      busy="Recording…"
      hint="If the deal stage and the disposition disagree, this is filed as a mismatch for a person to resolve."
      missing={outcome ? null : "Choose the final outcome to record it."}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <Field name="confirmed_by">Confirmed by</Field>
          <Input id="confirmed_by" name="confirmed_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
        <div className="grid gap-1">
          <Field name="final_outcome">Final outcome</Field>
          <HumanChoice name="final_outcome" options={outcomes} value={outcome} onChange={setOutcome} placeholder="Choose an outcome" />
        </div>
        <div className="grid gap-1">
          <Field name="deal_status" hint="What the Zoho deal says, in its own words.">
            Deal status
          </Field>
          <Input id="deal_status" name="deal_status" aria-describedby="deal_status-hint" className="h-9" autoComplete="off" placeholder="Closed Won" />
        </div>
        <div className="grid gap-1">
          <Field name="rfp_disposition" hint="What this RFP record says.">
            RFP disposition
          </Field>
          <Input id="rfp_disposition" name="rfp_disposition" aria-describedby="rfp_disposition-hint" className="h-9" autoComplete="off" placeholder="won" />
        </div>
        <div className="grid gap-1 sm:col-span-2">
          <Field name="outcome_reason">Why</Field>
          <Textarea id="outcome_reason" name="outcome_reason" rows={2} placeholder="Awarded on price and Canadian footprint." />
        </div>
        <div className="grid gap-1 sm:col-span-2">
          <Field name="client_feedback">Client feedback</Field>
          <Textarea id="client_feedback" name="client_feedback" rows={2} />
        </div>
      </div>
    </ActionForm>
  );
}
