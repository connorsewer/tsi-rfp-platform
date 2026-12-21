"use client";

import { useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DatePicker } from "@/components/tsi/date-picker";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toggleVariants } from "@/components/ui/toggle";
import { certificationProblem, certificationText, statusChangeLine, type CertificationFields, type CertificationShown } from "@/lib/facts/certification-text";
import { CERTIFICATION_STATUSES, STATUS_WORDS, type CertificationStatus } from "@/lib/governance/standards";
import { cn } from "@/lib/utils";

/** A standard the form can set: its catalogue key and name, and whether it has a version. */
export type StandardChoice = { key: string; name: string; versioned: boolean };

export type CertificationInput = CertificationFields & { standard: string; note: string };

/**
 * D-553. One certification's status, version, last day and note (Design MUST 3: one text box). It shows
 * the sentence the fact will read, and under the status what the compliance check will do differently,
 * before anything is saved. A fact's panel opens it on that standard; "Add a certification" opens it with
 * a choice of the standards that have no fact yet.
 */
export function CertificationForm({
  current,
  standards,
  pending,
  onSave,
  onCancel,
}: {
  /** The fact being changed; null when adding one. */
  current: CertificationShown | null;
  /** When adding: the standards to choose from. */
  standards?: StandardChoice[];
  pending: boolean;
  onSave: (v: CertificationInput) => void;
  onCancel: () => void;
}) {
  const [key, setKey] = useState(current?.standard ?? "");
  const standard: StandardChoice | undefined = current ? { key: current.standard, name: current.name, versioned: current.versioned } : standards?.find((s) => s.key === key);
  const [status, setStatus] = useState<CertificationStatus>(current?.status ?? "held");
  const [version, setVersion] = useState(current?.version ?? "");
  const [through, setThrough] = useState(current?.valid_through ?? "");
  const [note, setNote] = useState(current?.note ?? "");

  const fields: CertificationFields = { status, version: standard?.versioned ? version.trim() || null : null, valid_through: status === "held" ? through || null : null };
  const unchanged =
    !!current && current.status === fields.status && (current.version ?? null) === fields.version && (current.valid_through ?? null) === fields.valid_through && current.note === note.trim();
  const missing = !standard ? "Choose a standard." : (certificationProblem(fields) ?? (unchanged ? "Change something to save." : null));
  const reads = standard ? certificationText(standard, fields, note) : null;
  const line = standard ? statusChangeLine(standard, current?.status ?? null, status) : null;

  return (
    <form
      className="flex flex-col gap-3"
      aria-label={standard ? `Change ${standard.name}` : "Add a certification"}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || missing || !standard) return;
        onSave({ standard: standard.key, ...fields, note: note.trim() });
      }}
    >
      {!current && standards && (
        <FormField label="Standard">
          <ChoiceSelect value={key} onValueChange={setKey} options={standards.map((s) => ({ value: s.key, label: s.name }))} placeholder="Choose a standard" />
        </FormField>
      )}
      {/* A set of three buttons, so a fieldset names it (a label cannot point at a group). */}
      <FieldSet className="gap-0">
        <FieldLegend variant="label">Status</FieldLegend>
        <div className="inline-flex w-fit rounded-sm border border-border-strong">
          {CERTIFICATION_STATUSES.map((s) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)} className={cn(toggleVariants({ size: "sm" }), "rounded-none first:rounded-l-sm last:rounded-r-sm")}>
              {STATUS_WORDS[s]}
            </button>
          ))}
        </div>
      </FieldSet>
      {line && <p className="text-meta text-muted-foreground">{line}</p>}
      {standard?.versioned && (
        <FormField label="Version">
          <Input value={version} onChange={(e) => setVersion(e.target.value)} className="max-w-32 tabular-nums" inputMode="decimal" />
        </FormField>
      )}
      {status === "held" && (
        <FormField label="Valid through">
          <DatePicker value={through} onChange={setThrough} placeholder="Choose a day" className="max-w-48" />
        </FormField>
      )}
      <FormField label="Note" hint="Where this comes from, and any words to add. Optional.">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="2026 AOC, Level 1 service provider" />
      </FormField>
      {reads && <p className="text-meta text-muted-foreground">It will read: {reads}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
