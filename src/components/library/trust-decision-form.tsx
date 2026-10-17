"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useId } from "react";
import { FormError } from "@/components/tsi/form-error";
import { ActFooter, REASON_HELP, ReasonField } from "@/components/tsi/human-act";
import { Textarea } from "@/components/ui/textarea";
import type { TrustChoiceSpec } from "@/lib/library/trust-decision";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";

/** What the list reads from a choice: its label, the line that says what it does, and what it needs written. */
export type ChoiceWords = Pick<TrustChoiceSpec, "label" | "hint"> & { needs: TrustChoiceSpec["needs"] | "none" };

/** One choice in the list: what it records, and any words the host adds to its consequence line. */
export interface TrustChoiceRow<C extends string> {
  value: C;
  spec: ChoiceWords;
  /** Said before the spec's own consequence: "Up to 50 at a time." */
  before?: string;
  /** Said after it: "Entries a check flagged are left for their own page." */
  after?: string;
}

/** The line that says what a choice does: the host's lead-in, the spec's own words, the host's tail. */
function consequenceOf<C extends string>(c: TrustChoiceRow<C>): string {
  return [c.before, c.spec.hint, c.after].filter(Boolean).join(" ");
}

/** What the decision still needs, in words, or null when it can record. */
export function trustMissing(spec: ChoiceWords | null, { conditions, note, noteNeeded }: { conditions: string; note: string; noteNeeded: boolean }): string | null {
  if (!spec) return "Pick a decision.";
  if (spec.needs === "conditions" && !conditions.trim()) return "Write the conditions.";
  if (noteNeeded && !note.trim()) return "Write why.";
  return null;
}

type FieldsProps<C extends string> = {
  choices: Array<TrustChoiceRow<C>>;
  choice: C | null;
  onChoice: (c: C) => void;
  conditions: string;
  onConditions: (v: string) => void;
  note: string;
  onNote: (v: string) => void;
  noteNeeded: boolean;
  error: string | null;
  /** The queue picks by number: the key shows on hover. */
  keyHints?: boolean;
  /** Above the choices: the checks, an expert's suggestion. */
  lead?: React.ReactNode;
  /** Under the choices: the replacement picker. */
  extra?: React.ReactNode;
  className?: string;
};

/** The decision's fields without its footer, for a host whose act bar carries "Records as" and the button (Today). */
export function TrustDecisionFields<C extends string>({ choices, choice, onChoice, conditions, onConditions, note, onNote, noteNeeded, error, keyHints = false, lead, extra, className }: FieldsProps<C>) {
  const id = useId();
  const picked = choices.find((c) => c.value === choice) ?? null;
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {lead}
      <div className="flex flex-col gap-2">
        <div id={`${id}-choice`} className="text-table text-muted-foreground">
          Decision
        </div>
        <RadioGroup aria-labelledby={`${id}-choice`} value={choice} onValueChange={(v) => onChoice(v as C)} className="flex flex-col">
          {choices.map((c, i) => {
            const on = choice === c.value;
            const consequence = consequenceOf(c);
            // One line per choice; the line that says what it does opens under the picked one, and is the tip on the others.
            return (
              <Tip key={c.value} plain text={on ? (keyHints ? `Key ${i + 1}` : undefined) : [consequence, keyHints ? `Key ${i + 1}` : ""].filter(Boolean).join(" ")}>
                <label className={cn("flex cursor-pointer gap-2.5 rounded-sm px-2 py-1.5 transition-colors duration-(--dur-1) hover:bg-surface-hover", on && "bg-surface-hover")}>
                  <Radio.Root
                    value={c.value}
                    className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:focus-ring data-checked:border-primary"
                  >
                    <Radio.Indicator className="size-2 rounded-full bg-primary" />
                  </Radio.Root>
                  <span className="min-w-0">
                    <span className="block text-body">{c.spec.label}</span>
                  </span>
                </label>
              </Tip>
            );
          })}
        </RadioGroup>
        {/* What the picked choice does, once, under the list; nothing before a pick. */}
        {picked && (
          <p aria-live="polite" className="px-2 text-meta text-pretty text-muted-foreground">
            {consequenceOf(picked)}
          </p>
        )}
      </div>

      {choice && choices.find((c) => c.value === choice)?.spec.needs === "conditions" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-conditions`} className="text-table">
            Conditions
          </label>
          <Textarea id={`${id}-conditions`} value={conditions} onChange={(e) => onConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-16" />
        </div>
      )}

      {extra}

      {/* The label never says "required" (DESIGN.md: no marker means needed); "(optional)" only once a choice that allows a blank is picked. */}
      <ReasonField id={`${id}-note`} optional={!!picked && !noteNeeded} help={noteNeeded ? `A note is required. ${REASON_HELP}` : undefined} value={note} onChange={onNote} textareaClassName="min-h-20" />

      {error && <FormError>{error}</FormError>}
    </div>
  );
}

/**
 * DESIGN.md "One decision has one form": the trust decision on the entry's sheet,
 * the review queue and the Library's bulk bar. A vertical list, each choice with the line that says
 * what it does; never preselected; conditions when the choice takes them; why, required when the
 * choice or the checks need it (promoting to trusted always does); then "Records as" above the one
 * button that names the act. The host owns the state, the surrounding frame and what happens after.
 */
export function TrustDecisionForm<C extends string>({
  choices,
  choice,
  onChoice,
  conditions,
  onConditions,
  note,
  onNote,
  noteNeeded,
  missing,
  pending,
  error,
  act,
  actorName,
  keyHints = false,
  primary = false,
  recordsNote,
  lead,
  extra,
  bodyClassName,
  footerClassName,
}: {
  choices: Array<TrustChoiceRow<C>>;
  choice: C | null;
  onChoice: (c: C) => void;
  conditions: string;
  onConditions: (v: string) => void;
  note: string;
  onNote: (v: string) => void;
  noteNeeded: boolean;
  missing: string | null;
  pending: boolean;
  error: string | null;
  /** The button: the chosen choice's act, or the form's name before a pick. */
  act: React.ReactNode;
  actorName: string;
  /** The queue picks by number: the key shows on hover. */
  keyHints?: boolean;
  /** The page's one primary act (the review queue), which ⌘↵ presses from outside the form. */
  primary?: boolean;
  /** After "Records as <name>": what happens next. */
  recordsNote?: React.ReactNode;
  /** Above the choices: the checks, an expert's suggestion. */
  lead?: React.ReactNode;
  /** Under the choices: the replacement picker. */
  extra?: React.ReactNode;
  bodyClassName?: string;
  footerClassName?: string;
}) {
  return (
    <>
      <TrustDecisionFields
        choices={choices}
        choice={choice}
        onChoice={onChoice}
        conditions={conditions}
        onConditions={onConditions}
        note={note}
        onNote={onNote}
        noteNeeded={noteNeeded}
        error={error}
        keyHints={keyHints}
        lead={lead}
        extra={extra}
        className={bodyClassName}
      />
      {/* The error reads in the fields, above a sheet's pinned footer. */}
      <ActFooter act={act} actorName={actorName} note={recordsNote} pending={pending} missing={missing} error={null} primary={primary} className={footerClassName} />
    </>
  );
}
