"use client";

import { Input } from "@/components/ui/input";
import { TIMEZONES, isTimezone } from "@/components/rfp/timezones";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { isoOrNull } from "@/lib/extract/iso";
import { AWARD_FIELD, awardValue, awardWords } from "@/lib/rfp/award-date";
import { dayInZone, timeInZone, validZone, zonedWallToUtc, zoneLabel } from "@/lib/time/zone";

/** Extracted fields that hold a date and time. Stored as the package's wall time, beside the submission time zone. */
const DATETIME_FIELDS = new Set(["release_datetime", "questions_deadline", "q_and_a_release_datetime", "pre_bid_datetime", "submission_deadline"]);

/** D-382: the award is a day or a month, typed as words ("December 2026"), never a time. */
export type FieldKind = "datetime" | "award" | "timezone" | "text";

export function fieldKind(name: string): FieldKind {
  if (DATETIME_FIELDS.has(name)) return "datetime";
  if (name === AWARD_FIELD) return "award";
  if (name === "submission_timezone") return "timezone";
  return "text";
}

/**
 * What "Use this" can put in the control, or null when the reading doesn't fit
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
    case "award": {
      const v = awardValue(s);
      return v ? awardWords(v) : null;
    }
    case "timezone":
      return isTimezone(s) ? s : null;
    default:
      return s;
  }
}

/**
 * D-259. The clock a date and time is picked on: the RFP's zone once one is confirmed, else the
 * viewer's own (the one every other time on the page is shown in). Stored values don't move: a
 * picked time goes to the server as the exact instant it means on this clock.
 */
export function pickClock(rfpZone: string | null | undefined, viewerZone: string): { zone: string; label: string; own: boolean } {
  const own = validZone(rfpZone);
  return { zone: own ?? viewerZone, label: zoneLabel(own ?? viewerZone), own: !!own };
}

/**
 * What "Use this" puts in the control, on the picker's clock. A date the read found means the instant
 * it reads as on the RFP's clock (TSI's when it names none, D-052), shown on the picker's.
 */
export function pickableOn(name: string, suggested: string, rfpZone: string | null | undefined, pickZone: string): string | null {
  if (fieldKind(name) === "award") {
    const v = awardValue(suggested, rfpZone);
    return v ? awardWords(v) : null;
  }
  if (fieldKind(name) !== "datetime") return pickable(name, suggested);
  const iso = suggested.trim() ? isoOrNull(suggested.trim(), validZone(rfpZone)) : null;
  if (!iso) return null;
  const at = new Date(iso);
  return `${dayInZone(at, pickZone)}T${timeInZone(at, pickZone).slice(0, 5)}`;
}

/** The value to confirm: a picked date and time as the instant it means on the picker's clock; anything else as typed. */
export function confirmedValue(name: string, value: string, pickZone: string): string {
  const v = value.trim();
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(v);
  return fieldKind(name) === "datetime" && m ? zonedWallToUtc(m[1], m[2], pickZone).toISOString() : v;
}

/**
 * D-382. What the award box is offered from the read: the buyer's own words when they name a day or a month,
 * so "December 2026" never becomes a day the RFP did not give; else the read's form.
 */
export function suggestedFor(name: string, extracted: string | null | undefined, normalized: string | null | undefined): string | null {
  if (name === AWARD_FIELD && extracted && awardValue(extracted)) return extracted;
  return normalized ?? null;
}

/** What an empty award box shows: the two forms it takes. */
export const AWARD_PLACEHOLDER = "Dec 15, 2026 or December 2026";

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
      <ChoiceSelect
        id={id}
        value={value}
        onValueChange={onChange}
        placeholder="Choose a time zone"
        options={TIMEZONES.map(([zone, text]) => ({ value: zone, label: text }))}
        className={className}
        {...aria}
      />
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
      placeholder={kind === "datetime" ? undefined : kind === "award" ? AWARD_PLACEHOLDER : placeholder}
      autoComplete="off"
      {...aria}
    />
  );
}
