"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { confirmFactAct, setFactKeepingAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useZone } from "@/components/shell/zone";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DatePicker } from "@/components/tsi/date-picker";
import type { Stewardship } from "@/lib/facts/stewardship";
import { everyWords, REVIEW_CHOICES } from "@/lib/facts/terms";
import { monthDayYear } from "@/lib/format/date";
import { todayIn } from "@/lib/format/calendar";
import { tsiDayOf } from "@/lib/time/days";
import { cn } from "@/lib/utils";

/**
 * D-534. Library › Facts's keeping cells: who keeps each fact, the day it was last checked, how often it is checked, and
 * when the next check falls due. A super admin changes the first three in place (tables.md › Picker cells); the next
 * check follows from them and is never set on its own. Everyone else reads the same words.
 */

type Result = { ok: boolean; message: string; admin?: true };

/** One save at a time; the result as a toast, and the page read again when it landed. */
function useKeep() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (act: () => Promise<Result>) =>
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      clearEvidenceCache();
      router.refresh();
    });
  return { pending, run };
}

/** A picker drawn as the cell's words until it is pointed at (tables.md › Picker cells). */
const QUIET =
  "h-7 w-fit max-w-full min-w-0 -mx-1 border-transparent bg-transparent px-1 text-table shadow-none hover:border-border dark:bg-transparent [&>svg:last-child]:opacity-0 group-hover/row:[&>svg:last-child]:opacity-100 focus-visible:[&>svg:last-child]:opacity-100 data-popup-open:[&>svg:last-child]:opacity-100";
const NOBODY = "__none";

export function OwnerPick({ factId, label, steward, people, canEdit }: { factId: string; label: string; steward: Stewardship; people: Array<{ person_id: string; name: string }>; canEdit: boolean }) {
  const { pending, run } = useKeep();
  if (!canEdit) return <span className={cn("block truncate", !steward.owner && "text-muted-foreground")}>{steward.owner?.name ?? "No owner"}</span>;
  // An owner who has since left keeps their name on the row until someone else is chosen.
  const known = !steward.owner || people.some((p) => p.person_id === steward.owner!.person_id);
  const options = [
    { value: NOBODY, label: "No owner" },
    ...(!known ? [{ value: steward.owner!.person_id, label: steward.owner!.name }] : []),
    ...people.filter((p) => p.person_id !== steward.backup?.person_id).map((p) => ({ value: p.person_id, label: p.name })),
  ];
  return (
    <ChoiceSelect
      aria-label={`Owner of ${label}`}
      value={steward.owner?.person_id ?? NOBODY}
      options={options}
      onValueChange={(v) => run(() => setFactKeepingAct({ fact_id: factId, owner_id: v === NOBODY ? null : v }))}
      className={cn(QUIET, !steward.owner && "text-muted-foreground", pending && "opacity-60")}
    />
  );
}

export function CheckedPick({ factId, label, steward, canEdit }: { factId: string; label: string; steward: Stewardship; canEdit: boolean }) {
  const zone = useZone();
  const { pending, run } = useKeep();
  const day = steward.checked_at ? tsiDayOf(steward.checked_at) : "";
  if (!canEdit) return <span className={cn("block truncate tabular-nums", !day && "text-muted-foreground")}>{steward.checked_at ? monthDayYear(steward.checked_at, zone) : "Never"}</span>;
  return (
    <DatePicker
      aria-label={`Last checked, ${label}`}
      value={day}
      max={todayIn(zone)}
      required
      placeholder="Never"
      disabled={pending}
      onChange={(on) => on && on !== day && run(() => confirmFactAct(factId, on))}
      className={cn(QUIET, "gap-1.5 [&>svg:first-child]:hidden")}
    />
  );
}

export function CyclePick({ factId, label, steward, canEdit }: { factId: string; label: string; steward: Stewardship; canEdit: boolean }) {
  const { pending, run } = useKeep();
  const words = everyWords(steward.review_every_days);
  if (!canEdit) return <span className="block truncate">{words}</span>;
  const choices = [...new Set([...REVIEW_CHOICES, steward.review_every_days])].sort((a, b) => a - b).map((d) => ({ value: String(d), label: everyWords(d) }));
  return (
    <ChoiceSelect
      aria-label={`How often ${label} is checked`}
      value={String(steward.review_every_days)}
      options={choices}
      onValueChange={(v) => run(() => setFactKeepingAct({ fact_id: factId, review_every_days: Number(v) }))}
      className={cn(QUIET, "h-5 text-meta text-muted-foreground", pending && "opacity-60")}
    />
  );
}

const isPast = (iso: string) => Date.parse(iso) <= Date.now();

/** When the next check falls due: from the last check and the cycle. A check that is due reads in full colour, and says so. */
export function NextCheck({ steward }: { steward: Stewardship }) {
  const zone = useZone();
  if (!steward.due_at) return <span className={cn("block truncate", steward.owner ? "font-semibold" : "text-muted-foreground")}>Due now</span>;
  const due = isPast(steward.due_at);
  return (
    <span className={cn("block truncate tabular-nums", due && steward.owner ? "font-semibold" : !due && "text-muted-foreground")}>
      {due ? `Due since ${monthDayYear(steward.due_at, zone)}` : monthDayYear(steward.due_at, zone)}
    </span>
  );
}
