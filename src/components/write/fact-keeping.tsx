"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { confirmFactAct, setFactKeepingAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useRestore, useUndo } from "@/components/shell/undo";
import { useZone } from "@/components/shell/zone";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DatePicker } from "@/components/tsi/date-picker";
import type { Stewardship } from "@/lib/facts/stewardship";
import { cycleChoices, cycleDays, cycleValue } from "@/lib/facts/terms";
import { monthDayYear } from "@/lib/format/date";
import { tsiDay, tsiDayOf } from "@/lib/time/days";
import { cn } from "@/lib/utils";

/**
 * D-534. Library › Facts's keeping cells: who keeps each fact, the day it was last checked, how often it is checked, and
 * when the next check falls due. Anyone who edits changes the first three in place (D-536) (tables.md › Picker cells); the next
 * check follows from them and is never set on its own. Everyone else reads the same words.
 */

type Result = { ok: boolean; message: string; admin?: true };

/**
 * One save at a time, and the page read again when it landed. An owner or cycle change offers Undo, which sets back
 * what the row held. A check (CheckedPick) is held instead.
 */
function useKeep() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const done = () => {
    clearEvidenceCache();
    router.refresh();
  };
  const run = (act: () => Promise<Result>, back?: () => Promise<Result>) =>
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      if (back)
        offer({
          message: r.message,
          undo: async () => {
            const u = await withAdmin(back)();
            done();
            return u;
          },
        });
      else toast(r.message);
      done();
    });
  return { pending, run };
}

/**
 * A picker drawn as the cell's words until it is pointed at (tables.md › Picker cells). Its box is taller than a line of
 * text, so it reaches 4 px past the line above and below: its words then sit on the same line as the fact's name.
 */
const QUIET =
  "-my-1 h-7 data-[size=default]:h-7 w-fit max-w-full min-w-0 -mx-1 border-transparent bg-transparent px-1 text-table shadow-none hover:border-border dark:bg-transparent [&>svg:last-child]:opacity-0 group-hover/row:[&>svg:last-child]:opacity-100 focus-visible:[&>svg:last-child]:opacity-100 data-popup-open:[&>svg:last-child]:opacity-100";
const NOBODY = "__none";

/** The expert (stored as the owner). D-554: anyone signed in changes it, with Undo. */
export function OwnerPick({ factId, label, steward, people }: { factId: string; label: string; steward: Stewardship; people: Array<{ person_id: string; name: string }> }) {
  const { pending, run } = useKeep();
  // An expert who has since left keeps their name on the row until someone else is chosen.
  const known = !steward.owner || people.some((p) => p.person_id === steward.owner!.person_id);
  const options = [
    { value: NOBODY, label: "No expert" },
    ...(!known ? [{ value: steward.owner!.person_id, label: steward.owner!.name }] : []),
    ...people.filter((p) => p.person_id !== steward.backup?.person_id).map((p) => ({ value: p.person_id, label: p.name })),
  ];
  return (
    <ChoiceSelect
      aria-label={`Expert on ${label}`}
      value={steward.owner?.person_id ?? ""}
      placeholder="Not set"
      options={steward.owner ? options : options.slice(1)}
      onValueChange={(v) => run(() => setFactKeepingAct({ fact_id: factId, owner_id: v === NOBODY ? null : v }), () => setFactKeepingAct({ fact_id: factId, owner_id: steward.owner?.person_id ?? null }))}
      className={cn(QUIET, !steward.owner && "text-muted-foreground", pending && "opacity-60")}
    />
  );
}

/**
 * A check is a person's word on the fact (a confirm act, which Undo cannot reverse), so it is held for a few seconds
 * before it is written, as every other act Undo cannot reverse: Undo in that time records nothing (undo.tsx › hold).
 * The cell shows the picked day while it waits. The record keeps the check it replaced.
 */
export function CheckedPick({ factId, label, steward, canEdit }: { factId: string; label: string; steward: Stewardship; canEdit: boolean }) {
  const zone = useZone();
  const { hold } = useUndo();
  const key = `fact-check:${factId}`;
  const day = steward.checked_at ? tsiDayOf(steward.checked_at) : "";
  // The day picked, over the day the record held then: once the page is read again with the new check, the record wins.
  const [picked, setPicked] = useState<{ on: string; over: string } | null>(null);
  const shown = picked && picked.over === day ? picked.on : day;
  useRestore(key, () => setPicked(null));
  if (!canEdit) return <span className={cn("block truncate tabular-nums", !day && "text-muted-foreground")}>{steward.checked_at ? monthDayYear(steward.checked_at, zone) : "—"}</span>;
  const check = (on: string) => {
    setPicked({ on, over: day });
    hold({
      key,
      message: on === tsiDay() ? `Checked ${label} today.` : `Checked ${label} on ${monthDayYear(`${on}T12:00:00.000Z`, zone)}.`,
      commit: async () => {
        const r = await withAdmin(() => confirmFactAct(factId, on))();
        if (!r.ok) setPicked(null);
        return r;
      },
    });
  };
  return (
    <DatePicker
      aria-label={`Last checked, ${label}`}
      value={shown}
      max={tsiDay()}
      required
      placeholder="—"
      short
      onChange={(on) => on && on !== shown && check(on)}
      className={cn(QUIET, "gap-1.5 [&>svg:first-child]:hidden")}
    />
  );
}

/** D-554: anyone signed in changes how often a fact is checked, with Undo. */
export function CyclePick({ factId, label, steward }: { factId: string; label: string; steward: Stewardship }) {
  const { pending, run } = useKeep();
  // D-576: Never comes last on the list.
  const choices = cycleChoices(steward.review_every_days);
  return (
    <ChoiceSelect
      aria-label={`How often ${label} is checked`}
      value={cycleValue(steward.review_every_days)}
      options={choices}
      onValueChange={(v) => {
        const days = cycleDays(v);
        if (days !== undefined) run(() => setFactKeepingAct({ fact_id: factId, review_every_days: days }), () => setFactKeepingAct({ fact_id: factId, review_every_days: steward.review_every_days }));
      }}
      // D-576: "Never" stands alone in its cell, on the row's first line at the row's size. A cycle under a date is a
      // second, smaller line, as the fact's source is under its name.
      // On a touch screen its 20 px box reaches 12 px further up and down, so the finger has a 44 px target.
      className={cn(QUIET, "text-muted-foreground", steward.review_every_days === null ? "max-w-none" : "relative -my-0.5 h-5 data-[size=default]:h-5 text-meta pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-['']", pending && "opacity-60")}
    />
  );
}

/**
 * D-640. The last day the fact's value holds (a license's end date), picked in the fact's panel: its next check is then that
 * day. Anyone who edits sets or clears it, with Undo; everyone else reads the day.
 */
export function ValidThroughPick({ factId, label, steward, canEdit }: { factId: string; label: string; steward: Stewardship; canEdit: boolean }) {
  const zone = useZone();
  const { pending, run } = useKeep();
  const day = steward.valid_through ?? "";
  if (!canEdit) return <span className={cn(!day && "text-tertiary")}>{day ? monthDayYear(`${day}T12:00:00.000Z`, zone) : "None"}</span>;
  return (
    <DatePicker
      aria-label={`Valid through, ${label}`}
      value={day}
      placeholder="None"
      short
      onChange={(on) => (on || null) !== (steward.valid_through ?? null) && run(() => setFactKeepingAct({ fact_id: factId, valid_through: on || null }), () => setFactKeepingAct({ fact_id: factId, valid_through: steward.valid_through }))}
      className={cn("-mx-1 h-7 w-fit px-1", pending && "opacity-60")}
    />
  );
}

/** The three pickers, handed to the registry view by Library › Facts only, so the RFP's tab never reaches their acts. */
export const KEEPING_PICKERS = { OwnerPick, CheckedPick, CyclePick };
export type KeepingPickers = typeof KEEPING_PICKERS;
