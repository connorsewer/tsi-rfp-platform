"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useZone } from "@/components/shell/zone";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HEADING_PRINT } from "@/lib/domain/enums";
import { PRINT_WORDS, printLine } from "@/lib/extract/heading-print-words";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";

/**
 * D-261. How a heading prints in the Word response: in the table of contents, inside the response only
 * (TSI Heading), or not at all. Set by any writer on the heading's sheet.
 */

type Act = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/** The row's marker on the list: the table of contents is where a heading prints by default, so only another way says so; one nobody set here says it is a suggestion. */
export function PrintMark({ prints }: { prints: RequirementView["prints"] }) {
  if (!prints || prints.value === "contents") return null;
  return (
    <span className={cn("shrink-0 text-meta @max-2xl:order-last @max-2xl:basis-full", prints.from === "own" ? "text-muted-foreground" : "text-tertiary")}>
      {prints.from === "own" ? "" : "Suggested: "}
      {prints.value === "hidden" ? (prints.from === "own" ? "Not included" : "not included") : prints.from === "own" ? "Not in the table of contents" : "not in the table of contents"}
    </span>
  );
}

/** The sheet's line: how it prints, a menu to change it, and why. */
export function PrintLine({ rfpId, row, set }: { rfpId: string; row: RequirementView; set?: Act }) {
  const zone = useZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const p = row.prints;
  if (!p) return null;
  const pick = (print: string) => {
    if (!set || pending) return;
    start(async () => {
      const fd = new FormData();
      fd.set("requirement_id", row.id);
      fd.set("print", print);
      const r = await set(rfpId, fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });
  };
  return (
    <div className="flex flex-col gap-1 text-table">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="shrink-0 text-muted-foreground">In the proposal</span>
        {set ? (
          <DropdownMenu>
            <DropdownMenuTrigger aria-busy={pending || undefined} aria-label={`In the proposal: ${PRINT_WORDS[p.value]}. Change it`} className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "-ml-2")}>
              {PRINT_WORDS[p.value]}
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-56">
              {HEADING_PRINT.map((v) => (
                <DropdownMenuItem key={v} disabled={p.from === "own" && p.value === v} onClick={() => pick(v)}>
                  {PRINT_WORDS[v]}
                </DropdownMenuItem>
              ))}
              {p.from === "own" && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => pick("")}>Back to the suggestion</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span>{PRINT_WORDS[p.value]}</span>
        )}
      </div>
      <p className="max-w-measure text-meta text-pretty text-muted-foreground">{printLine(p, zone)}</p>
    </div>
  );
}
