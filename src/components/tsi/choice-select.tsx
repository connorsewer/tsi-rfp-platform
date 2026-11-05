"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface ChoiceOption {
  value: string;
  label: React.ReactNode;
  /** A line under the label in the open list only, for a choice whose consequence the label can't say. */
  hint?: string;
  /** What the closed picker shows when this choice is the value, in place of `label` (a table's usual value, said once over the rows, D-394). */
  selected?: React.ReactNode;
}

/**
 * A pick-one list on the ui Select, shaped like a native `<select>` so one can swap for the
 * other (32 native selects). Controlled with `value`/`onValueChange`, or
 * uncontrolled with `defaultValue`; `name` submits it with a form. An empty value shows the
 * placeholder.
 */
export function ChoiceSelect({
  id,
  name,
  required,
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = "Choose one",
  className,
  ...aria
}: {
  id?: string;
  name?: string;
  required?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: ChoiceOption[];
  placeholder?: React.ReactNode;
  className?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  // The chosen label ends in an ellipsis when the trigger is narrower than it (a picker in a narrow table column), never a bare cut.
  const shown = options.map((o) => (o.selected !== undefined ? { ...o, label: o.selected } : typeof o.label === "string" ? { ...o, label: <span className="min-w-0 truncate">{o.label}</span> } : o));
  return (
    <Select
      name={name}
      required={required}
      items={shown}
      {...(value !== undefined ? { value: value || null } : { defaultValue: defaultValue || null })}
      onValueChange={(v) => {
        if (typeof v === "string") onValueChange?.(v);
      }}
    >
      <SelectTrigger id={id} className={cn("w-full", className)} {...aria}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.hint ? (
              <span className="flex min-w-0 flex-col">
                <span>{o.label}</span>
                <span className="text-meta text-pretty whitespace-normal text-muted-foreground">{o.hint}</span>
              </span>
            ) : (
              o.label
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
