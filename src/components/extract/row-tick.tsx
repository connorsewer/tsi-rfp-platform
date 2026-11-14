"use client";

import { Circle, CircleCheck } from "lucide-react";
import { Tip } from "@/components/tsi/tip";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useZone } from "@/components/shell/zone";
import { Button } from "@/components/ui/button";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { monthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";

type Act = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/** D-523: check a row as worked through, or take the check off. The toast's Undo does the opposite. */
async function tickRow(rfpId: string, id: string, checked: boolean, set: Act, refresh: () => void, undoing = false): Promise<void> {
  const fd = new FormData();
  fd.set("requirement_ids", id);
  fd.set("checked", String(checked));
  const r = await set(rfpId, fd);
  if (!r.ok) return void toast.error(r.message);
  toast(r.message, undoing ? undefined : { action: { label: "Undo", onClick: () => void tickRow(rfpId, id, !checked, set, refresh, true) } });
  refresh();
}

/** The tick at a row's end: who ticked it and when, for everyone; a button for a person who can change the list. */
export function RowTick({ rfpId, row, set }: { rfpId: string; row: Pick<RequirementView, "id" | "label" | "checked">; set?: Act }) {
  const zone = useZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const on = !!row.checked;
  const who = row.checked ? `Checked by ${row.checked.by}, ${monthDay(row.checked.at, zone)}` : null;
  const Icon = on ? CircleCheck : Circle;
  // A checked row shows a filled check, so it never reads as the bulk-select box at the row's start (Design, 14 Nov).
  const mark = on ? "size-4 fill-muted-foreground text-background" : "size-4";
  if (!set) return on ? <Icon aria-label={who ?? undefined} className={mark} /> : null;
  return (
    <Tip text={on ? `${who}. Press to take the check off.` : "Mark as checked"}>
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-pressed={on}
      aria-busy={pending || undefined}
      aria-label={on ? `${row.label} checked. ${who}. Take the check off` : `Mark ${row.label} as checked`}
      onClick={(e) => {
        e.stopPropagation();
        if (!pending) start(() => tickRow(rfpId, row.id, !on, set, router.refresh));
      }}
      // The circle stays small; the press is 44 px on touch.
      className={cn("pointer-coarse:size-11", on ? "text-muted-foreground" : "text-tertiary opacity-60 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100")}
    >
      <Icon aria-hidden className={mark} />
    </Button>
    </Tip>
  );
}
