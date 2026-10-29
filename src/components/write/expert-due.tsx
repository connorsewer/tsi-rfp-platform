"use client";

import { useId, useState } from "react";
import { usePolicy } from "@/components/policy/policy-provider";
import { useRfpDeadline } from "@/components/rfp/record-frame";
import { DatePicker } from "@/components/tsi/date-picker";
import { Segmented } from "@/components/tsi/sub-nav";
import { monthDayTime, timeOfDay, weekdayMonthDay } from "@/lib/format/date";
import { Tip } from "@/components/tsi/tip";
import { DUE_IN_DAYS, dayAfter, dueAtFor, dueWords, firstDueDay, inDays } from "@/lib/review/due-choice";
import { TSI_ZONE, teamZone, zoneLabel } from "@/lib/time/zone";

/** The usual due day, the policy's days from today, as YYYY-MM-DD. */
export function useUsualDueDay(): string {
  return dayAfter(usePolicy("question_due_days").value);
}

/**
 * D-300. When an expert ask is due, on every send to an expert: the AskExpertSheet's link, Approve on Expert
 * questions, Send to an expert and a gate's links. A few named days, or a day picked; each ends at the end
 * of that day. Nothing is remembered from the last send: it opens on the usual days, or on a day a person
 * already picked (`value`). The line under it states the moment and what the days count; a due after the
 * RFP's deadline gets one quiet line that never blocks.
 */
export function ExpertDue({ value, onChange }: { value: string; onChange: (day: string) => void }) {
  const usual = usePolicy("question_due_days").value;
  const deadline = useRfpDeadline();
  const id = useId();
  // The usual days are always a choice, so a send nobody touches shows its own segment.
  const days = DUE_IN_DAYS.includes(usual as 1 | 2 | 3) ? [...DUE_IN_DAYS] : [1, 2, usual];
  const named = days.find((d) => dayAfter(d) === value);
  const [picking, setPicking] = useState(named === undefined);
  const choice = picking ? "pick" : String(named ?? usual);
  const at = value ? dueAtFor(value) : null;
  const late = at && deadline && Date.parse(at) > Date.parse(deadline);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-table">Due</legend>
      {/* Its own row, so the lines under it don't count as beside it (Segmented's fit). */}
      <div>
      <Segmented
        label="Due"
        wide
        className="max-w-md"
        value={choice}
        onValueChange={(v) => {
          if (v === "pick") return setPicking(true);
          setPicking(false);
          onChange(dayAfter(Number(v)));
        }}
        options={[...days.map((d) => ({ value: String(d), label: inDays(d) })), { value: "pick", label: "Choose a day" }]}
      />
      </div>
      {picking && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="text-table text-muted-foreground">
            Due by the end of
          </label>
          <DatePicker id={id} min={firstDueDay()} value={value} onChange={onChange} className="w-44" />
        </div>
      )}
      <p className="text-meta text-pretty text-muted-foreground" aria-live="polite">
        {/* Picking, the field names the day, so the line says only when it ends. */}
        {picking ? `Pick today or a later day. The answer is due by 11:59 PM ${zoneLabel(TSI_ZONE)} time on that day.` : at ? (
          <>
            {/* The same moment on the team's clock, on hover, the way a deadline shows both (D-290). */}
            <Tip plain text={teamZone() === TSI_ZONE ? undefined : `${weekdayMonthDay(at, teamZone())}, ${timeOfDay(at, teamZone())} ${zoneLabel(teamZone())} time`}>
              <span>Due by {dueWords(at)}.</span>
            </Tip>{" "}
            Days are counted from today, including weekends.
          </>
        ) : null}
      </p>
      {late && <p className="text-meta text-pretty text-muted-foreground">This is after the RFP is due: {monthDayTime(deadline, teamZone())} {zoneLabel(teamZone())} time.</p>}
    </fieldset>
  );
}
