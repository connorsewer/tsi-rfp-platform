"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useZone } from "@/components/shell/zone";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ANSWER_DESTINATION } from "@/lib/domain/enums";
import { DESTINATION_SHORT, DESTINATION_WORDS } from "@/lib/extract/destination-words";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { monthDay } from "@/lib/format/date";
import { clipAtWord } from "@/lib/text/clip";
import { cn } from "@/lib/utils";

/**
 * D-243. Where a heading's questions, or one question's answer, go: set or confirmed by any writer on
 * the row's sheet, and every suggestion confirmed at once from the top of the list.
 */

type Act = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
type Goes = NonNullable<RequirementView["goes"]>;

function useRun(rfpId: string) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (act: Act, fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    start(async () => {
      const r = await act(rfpId, fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });
  };
  return { pending, run };
}

/** The table's cell: the short place, quieter while it is only a suggestion. */
export function PlaceCell({ goes }: { goes: RequirementView["goes"] }) {
  if (!goes) return null;
  const suggested = goes.from === "suggested";
  return (
    <span className={cn("block truncate", suggested && "text-tertiary")} title={`${DESTINATION_WORDS[goes.value]}${suggested ? " (suggested, not confirmed)" : ""}`}>
      {DESTINATION_SHORT[goes.value]}
    </span>
  );
}

/** Who placed it, or why the app suggests it, in one sentence under the place. */
function placedLine(row: RequirementView, goes: Goes, zone: string): string {
  if (goes.from === "file") return "It takes a file. Its answer type decides that.";
  if (goes.from === "suggested") return `Suggested: ${goes.reason.replace(/^./, (c) => c.toLowerCase())}`;
  const when = goes.at ? `, ${monthDay(goes.at, zone)}` : "";
  if (goes.from === "section") return `From its heading, ${clipAtWord(goes.heading?.text ?? "", 60)}. Set by ${goes.by ?? "a person"}${when}.`;
  return `${row.kind === "heading" ? "Set for the questions under it" : "Set on this question"} by ${goes.by ?? "a person"}${when}.`;
}

/** The sheet's line: the place, a menu to change it, and Confirm while it is a suggestion. */
export function PlaceLine({ rfpId, row, place, confirm }: { rfpId: string; row: RequirementView; place?: Act; confirm?: Act }) {
  const zone = useZone();
  const { pending, run } = useRun(rfpId);
  const goes = row.goes;
  if (!goes) return null;
  const heading = row.kind === "heading";
  const changeable = place && goes.from !== "file";
  const pick = (destination: string) => place && run(place, { requirement_id: row.id, destination });
  return (
    <div className="flex flex-col gap-1 text-table">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="shrink-0 text-muted-foreground">{heading ? "Its questions go in" : "Goes in"}</span>
        {changeable ? (
          <DropdownMenu>
            <DropdownMenuTrigger aria-busy={pending || undefined} aria-label={`Goes in: ${DESTINATION_WORDS[goes.value]}. Change it`} className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "-ml-2")}>
              {DESTINATION_WORDS[goes.value]}
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-56">
              {ANSWER_DESTINATION.map((d) => (
                <DropdownMenuItem key={d} disabled={goes.from === "own" && goes.value === d} onClick={() => pick(d)}>
                  {DESTINATION_WORDS[d]}
                </DropdownMenuItem>
              ))}
              {goes.from === "own" && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => pick("")}>{heading ? "Back to the suggestion" : "Same as its heading"}</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span>{DESTINATION_WORDS[goes.value]}</span>
        )}
        {confirm && goes.from === "suggested" && (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(confirm, { requirement_ids: row.id })}>
            Confirm
          </Button>
        )}
      </div>
      <p className="max-w-measure text-meta text-pretty text-muted-foreground">{placedLine(row, goes, zone)}</p>
    </div>
  );
}

/** Every suggestion on the RFP confirmed at once, under the person's name. */
export function ConfirmPlaces({ rfpId, waiting, confirm }: { rfpId: string; waiting: number; confirm: Act }) {
  const { pending, run } = useRun(rfpId);
  return (
    <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={`Confirm all ${count(waiting, "place", "places")}`} onClick={() => run(confirm, { requirement_ids: "" })}>
      Confirm all
    </Button>
  );
}
