"use client";

import { Input } from "@/components/ui/input";
import { TIMEZONES, isTimezone } from "@/components/rfp/timezones";
import { cn } from "@/lib/utils";

/** Extracted fields that hold a date and time. Stored as the package's wall time, beside the submission time zone. */
const DATETIME_FIELDS = new Set(["release_datetime", "questions_deadline", "q_and_a_release_datetime", "pre_bid_datetime", "submission_deadline"]);

export type FieldKind = "datetime" | "timezone" | "text";

export function fieldKind(name: string): FieldKind {
  if (DATETIME_FIELDS.has(name)) return "datetime";
  if (name === "submission_timezone") return "timezone";
  return "text";
}

/**
 * What "Use suggested value" can put in the control, or null when the reading doesn't fit
 * it (a date with no time, a zone written as words). The person then picks it by hand.
 */
export function pickable(name: string, suggested: string): string | null {
  const s = suggested.trim();
  if (!s) return null;
  switch (fieldKind(name)) {
    case "datetime": {
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(s);
      // A reading with a zone on it is a different instant from the wall time; leave it to the person.
      return m && !/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? `${m[1]}T${m[2]}` : null;
    }
    case "timezone":
      return isTimezone(s) ? s : null;
    default:
      return s;
  }
}

/** The control for one extracted field: a date-and-time picker, a time zone list, or text. */
export function FieldValueInput({
  name,
  id,
  value,
  onChange,
  className,
  placeholder,
  inputRef,
  ...aria
}: {
  name: string;
  id: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const kind = fieldKind(name);
  if (kind === "timezone") {
    return (
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn("rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus", className)}
        {...aria}
      >
        <option value="" disabled>
          Choose a time zone
        </option>
        {TIMEZONES.map(([zone, text]) => (
          <option key={zone} value={zone}>
            {text}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Input
      ref={inputRef}
      id={id}
      type={kind === "datetime" ? "datetime-local" : "text"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={className}
      placeholder={kind === "datetime" ? undefined : placeholder}
      autoComplete="off"
      {...aria}
    />
  );
}
