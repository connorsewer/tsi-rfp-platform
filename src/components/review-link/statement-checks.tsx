"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import type { ExpertStatement, StatementAnswer, StatementChoice } from "@/lib/review/statement-words";

const CHOICES: Array<{ value: StatementAnswer; label: string }> = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "change", label: "Change" },
];

/**
 * D-338. The statements an expert checks: one segmented radio group per statement, named by the
 * statement, three equal parts, 44 px on touch, a check on the chosen part. Change opens "What is
 * right?" under its own statement. Nothing is chosen until the expert chooses.
 */
export function StatementChecks({
  firstName,
  statements,
  choices,
  onChange,
  disabled,
}: {
  firstName: string;
  statements: readonly ExpertStatement[];
  choices: Readonly<Record<string, StatementChoice>>;
  onChange: (c: StatementChoice) => void;
  disabled?: boolean;
}) {
  return (
    <section aria-labelledby="statements-h" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="statements-h" className="text-title-sm font-semibold text-pretty">
          Is each statement true for TSI, {firstName}?
        </h3>
        <p className="text-body text-pretty text-muted-foreground">Choose No if it is wrong. Choose Change if part of it is right, and write what is right.</p>
      </div>
      <ol className="flex flex-col">
        {statements.map((s, i) => {
          const c = choices[s.id];
          return (
            <li key={s.id} className="flex flex-col gap-2 border-t border-divider py-3">
              <p id={`st-${s.id}`} className="flex gap-2 font-reading text-reading text-pretty break-words">
                <span aria-hidden className="text-muted-foreground tabular-nums">
                  {i + 1}.
                </span>
                <span className="min-w-0">{s.text}</span>
              </p>
              <RadioGroup
                aria-label={s.text}
                disabled={disabled}
                value={c?.answer ?? null}
                onValueChange={(v) => onChange({ statement_id: s.id, text: s.text, answer: v as StatementAnswer, correction: c?.correction ?? null })}
                className="grid w-full grid-cols-3 overflow-hidden rounded-md border border-border sm:w-80"
              >
                {CHOICES.map((o) => (
                  <Radio.Root
                    key={o.value}
                    value={o.value}
                    className="flex min-h-10 items-center justify-center gap-1.5 border-r border-border bg-surface text-body font-medium outline-none transition-colors duration-(--dur-1) last:border-r-0 hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 data-checked:bg-surface-selected data-checked:text-foreground data-checked:shadow-[inset_0_0_0_2px_var(--color-primary)] pointer-coarse:min-h-11"
                  >
                    <Radio.Indicator keepMounted={false}>
                      <Check aria-hidden className="size-4" />
                    </Radio.Indicator>
                    {o.label}
                  </Radio.Root>
                ))}
              </RadioGroup>
              {c?.answer === "change" && (
                <label className="flex flex-col gap-1">
                  <span className="text-body font-medium">What is right?</span>
                  <Textarea
                    rows={1}
                    value={c.correction ?? ""}
                    disabled={disabled}
                    maxLength={600}
                    onChange={(e) => onChange({ ...c, correction: e.target.value })}
                    className="min-h-10 font-reading text-base pointer-fine:text-reading pointer-coarse:min-h-11"
                    aria-describedby={`st-${s.id}`}
                  />
                </label>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
