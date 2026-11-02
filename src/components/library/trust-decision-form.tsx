"use client";

import { ChoiceList } from "@/components/tsi/choice-list";
import { useId } from "react";
import { FormError } from "@/components/tsi/form-error";
import { ActFooter, ReasonField } from "@/components/tsi/human-act";
import { Textarea } from "@/components/ui/textarea";
import type { TrustChoiceSpec } from "@/lib/library/trust-decision";
import { cn } from "@/lib/utils";
import { InBenchFoot } from "@/components/tsi/bench-foot";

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
  if (!spec) return "Choose a decision.";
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
  /** 2 where one item is decided at a time (Today, To review): the choices read across in two columns. */
  columns?: 1 | 2;
  className?: string;
};

/** The decision's fields without its footer, for a host whose act bar carries "Records as" and the button (Today). */
export function TrustDecisionFields<C extends string>({ choices, choice, onChoice, conditions, onConditions, note, onNote, noteNeeded, error, keyHints = false, lead, extra, columns = 1, className }: FieldsProps<C>) {
  const id = useId();
  const picked = choices.find((c) => c.value === choice) ?? null;
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {lead}
      <div className="flex flex-col gap-2">
        <div id={`${id}-choice`} className="text-table text-muted-foreground">
          Decision
        </div>
        <ChoiceList
          labelledBy={`${id}-choice`}
          value={choice}
          onValueChange={onChoice}
          columns={columns}
          // One line per choice; the line that says what it does opens under the picked one, and is the tip on the others.
          choices={choices.map((c, i) => ({
            value: c.value,
            label: c.spec.label,
            tip: choice === c.value ? (keyHints ? `Key ${i + 1}` : undefined) : [consequenceOf(c), keyHints ? `Key ${i + 1}` : ""].filter(Boolean).join(" "),
          }))}
        />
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
      <ReasonField id={`${id}-note`} optional={!!picked && !noteNeeded} help={noteNeeded ? "A note is required." : undefined} value={note} onChange={onNote} placeholder="Why you chose this" textareaClassName="min-h-20" />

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
  columns = 1,
  pinned,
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
  columns?: 1 | 2;
  /** The form's id: its footer is pinned under the page's workbench pane (`BenchFootSlot`). */
  pinned?: string;
}) {
  const footer = <ActFooter act={act} actorName={actorName} note={recordsNote} pending={pending} missing={missing} error={null} primary={primary} className={footerClassName} form={pinned} />;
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
        columns={columns}
        className={bodyClassName}
      />
      {/* The error reads in the fields, above a sheet's pinned footer. */}
      {pinned ? <InBenchFoot>{footer}</InBenchFoot> : footer}
    </>
  );
}
