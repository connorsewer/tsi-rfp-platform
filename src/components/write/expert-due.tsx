"use client";

import { useId, useState } from "react";
import { usePolicy } from "@/components/policy/policy-provider";
import { useRfpDeadline } from "@/components/rfp/record-frame";
import { DatePicker } from "@/components/tsi/date-picker";
import { Segmented } from "@/components/tsi/sub-nav";
import { monthDayTime, timeOfDay, weekdayMonthDay } from "@/lib/format/date";
import { Tip } from "@/components/tsi/tip";
import { DUE_IN_DAYS, dueAtFor, dueWords, firstDueDay, weekendNote, workdayAfter, workdays } from "@/lib/review/due-choice";
import { instantMs, teamZone, TSI_ZONE, zoneLabel } from "@/lib/time/zone";

/** The usual due day, the policy's working days from today, as YYYY-MM-DD (D-343). */
export function useUsualDueDay(): string {
  return workdayAfter(usePolicy("question_due_days").value);
}

/**
 * D-300. When an expert ask is due, on every send to an expert: the AskExpertSheet's link, Approve on Expert
 * questions, Send to an expert and a gate's links. A few named days, or a day picked; each ends at the end
 * of that day. Nothing is remembered from the last send: it opens on the usual days, or on a day a person
 * already picked (`value`). The line under it states the moment and what the days count; a due after the
 * RFP's deadline gets one quiet line that never blocks.
 *
 * D-343: the named days are the next 1, 2 and 3 working days, shown as their dates, so nobody counts. A
 * policy outside 1 to 3 adds its own day as a fourth choice. A picked Saturday or Sunday gets a quiet line.
 */
export function ExpertDue({ value, onChange, label = "Due" }: { value: string; onChange: (day: string) => void; /** D-409: "Reply by" for a department. */ label?: string }) {
  const usual = usePolicy("question_due_days").value;
  const deadline = useRfpDeadline();
  const id = useId();
  // The usual days are always a choice, so a send nobody touches shows its own segment.
  const days: number[] = DUE_IN_DAYS.includes(usual as 1 | 2 | 3) ? [...DUE_IN_DAYS] : [...DUE_IN_DAYS, usual].sort((a, b) => a - b);
  const named = days.find((d) => workdayAfter(d) === value);
  const [picking, setPicking] = useState(named === undefined);
  const choice = picking ? "pick" : String(named ?? usual);
  const at = value ? dueAtFor(value) : null;
  const weekend = weekendNote(value);
  const late = at && deadline && instantMs(at) > instantMs(deadline);
  // The lines under the field use its own words: "Due by" for an expert, "Reply by" for a department.
  const by = label === "Due" ? "Due by" : label;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-table">{label}</legend>
      {/* Its own row, so the lines under it don't count as beside it (Segmented's fit). */}
      <div className="min-w-0">
      <Segmented
        label={label}
        wide
        className="max-w-md"
        value={choice}
        onValueChange={(v) => {
          if (v === "pick") return setPicking(true);
          setPicking(false);
          onChange(workdayAfter(Number(v)));
        }}
        options={[...days.map((d) => ({ value: String(d), label: weekdayMonthDay(dueAtFor(workdayAfter(d)), TSI_ZONE) })), { value: "pick", label: "Choose a day" }]}
      />
      </div>
      {picking && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="text-table text-muted-foreground">
            {by} the end of
          </label>
          <DatePicker id={id} min={firstDueDay()} value={value} onChange={onChange} className="w-44" />
        </div>
      )}
      <p className="text-meta text-pretty text-muted-foreground" aria-live="polite">
        {/* Picking, the field names the day, so the line says only when it ends. */}
        {picking ? `Pick today or a later day. ${label === "Due" ? "The answer is due" : "The reply is due"} by 11:59 PM ${zoneLabel(TSI_ZONE)} time on that day.` : at ? (
          <>
            {/* The same moment on the team's clock, on hover, the way a deadline shows both (D-290). */}
            <Tip plain text={teamZone() === TSI_ZONE ? undefined : `${weekdayMonthDay(at, teamZone())}, ${timeOfDay(at, teamZone())} ${zoneLabel(teamZone())} time`}>
              {/* A department's field already shows the day, so its line says only when it ends. */}
              <span>{label === "Due" ? `Due by ${dueWords(at)}${named ? ` (${workdays(named)})` : ""}.` : `Ends 11:59 PM ${zoneLabel(TSI_ZONE)} time.`}</span>
            </Tip>
            {named ? (label === "Due" ? " Saturdays and Sundays are not counted." : " Weekends are not counted.") : null}
          </>
        ) : null}
      </p>
      {picking && weekend && <p className="text-meta text-pretty text-muted-foreground">{weekend}</p>}
      {late && <p className="text-meta text-pretty text-muted-foreground">This is after the RFP is due: {monthDayTime(deadline, teamZone())} {zoneLabel(teamZone())} time.</p>}
    </fieldset>
  );
}
