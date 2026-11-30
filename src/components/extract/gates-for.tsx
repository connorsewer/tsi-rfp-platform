"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { groupTally, madeGatesWords } from "@/lib/extract/expert-groups";
import { cn } from "@/lib/utils";

type Act = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; gate_id?: string; reopened?: boolean }>;

export type GroupChoice = { id: string; name: string };
/** A picked row that is not a gate yet, with the group Signet suggests for it. */
export type GateableRow = { id: string; name: string; suggested: GroupChoice | null };
/** A picked row that is a gate already, with the group a person chose (null: none chosen yet). */
export type GatedRow = { id: string; name: string; gate_id: string; group_id: string | null; removable: boolean };

const ITEM = "min-h-9 pointer-coarse:min-h-11";

/**
 * D-584 (Design): every gate act for the picked rows in one menu, "Gates for N". Make gates asks which group answers
 * them, Signet's suggestion first; one press on a group makes the gates in that group, under the person's name, with one
 * Undo. Rows that are gates already: Change group and Remove gates. Never a dialog: Nikki makes gates all day.
 */
export function GatesFor({ rfpId, gateable, gated, groups, mark, unmark, setGroup, onDone, label, variant = "outline" }: { rfpId: string; gateable: GateableRow[]; gated: GatedRow[]; groups: GroupChoice[]; mark: Act; unmark?: Act; setGroup?: Act; onDone?: () => void; /** The trigger's words; "Gates for N" on the bar. */ label?: string; variant?: "outline" | "ghost" }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const n = gateable.length + gated.length;
  const suggestions = gateable.map((r) => r.suggested?.name ?? "No group");
  const oneSuggestion = gateable.length > 0 && gateable.every((r) => r.suggested?.id === gateable[0]!.suggested?.id) ? gateable[0]!.suggested : null;

  const takeBack = async (made: Array<{ gate_id: string }>) => {
    if (!unmark) return { ok: false, message: "Undo is not open to you here." };
    const failed: string[] = [];
    for (const m of made) {
      const fd = new FormData();
      fd.set("gate_id", m.gate_id);
      const res = await unmark(rfpId, fd);
      if (!res.ok) failed.push(res.message);
    }
    return failed.length ? { ok: false, message: failed.join(" ") } : { ok: true, message: made.length === 1 ? "The gate is off again." : `${made.length} gates are off again.` };
  };

  /** Make the gates: each in `to`, or in its own suggestion when `to` is "each". */
  const make = (to: GroupChoice | "each") => {
    if (pending) return;
    start(async () => {
      const made: Array<{ name: string; group: string | null; gate_id: string }> = [];
      const failed: string[] = [];
      let reopened = 0;
      for (const r of gateable) {
        const g = to === "each" ? r.suggested : to;
        const fd = new FormData();
        fd.set("requirement_id", r.id);
        if (g) fd.set("department_id", g.id);
        const res = await mark(rfpId, fd);
        if (!res.ok) failed.push(gateable.length === 1 ? res.message : `${r.name}: ${res.message}`);
        else if (res.reopened) reopened++;
        else if (res.gate_id) made.push({ name: r.name, group: g?.name ?? null, gate_id: res.gate_id });
      }
      if (!made.length && !reopened) {
        router.refresh();
        return void toast.error(failed.join(" ") || "No gate was made.");
      }
      const message = madeGatesWords(made.length ? made : [{ name: gateable[0]!.name, group: to === "each" ? (gateable[0]!.suggested?.name ?? null) : to.name }], gated.length) + (reopened && made.length ? ` ${reopened} reopened ${reopened === 1 ? "gate stays" : "gates stay"} reopened after Undo.` : "") + (failed.length ? ` ${failed.join(" ")}` : "");
      if (unmark && made.length) offer({ message, undo: () => takeBack(made) });
      else toast(message);
      onDone?.();
    });
  };

  /** Change the group of the gates already made; Undo puts each back to what it had. */
  const change = (to: GroupChoice) => {
    if (pending || !setGroup) return;
    const moving = gated.filter((g) => g.group_id !== to.id);
    start(async () => {
      const fd = new FormData();
      fd.set("gate_ids", gated.map((g) => g.gate_id).join(","));
      fd.set("department_id", to.id);
      const res = await setGroup(rfpId, fd);
      if (!res.ok) return void toast.error(res.message);
      const back = async () => {
        const byWas = Map.groupBy(moving, (g) => g.group_id ?? "");
        for (const [was, list] of byWas) {
          const b = new FormData();
          b.set("gate_ids", list.map((g) => g.gate_id).join(","));
          b.set("department_id", was);
          const r = await setGroup(rfpId, b);
          if (!r.ok) return { ok: false, message: r.message };
        }
        return { ok: true, message: moving.length === 1 ? "The gate's group is back." : `${moving.length} gates have their groups back.` };
      };
      if (moving.length) offer({ message: res.message, undo: back });
      else toast(res.message);
      onDone?.();
    });
  };

  const removable = gated.filter((g) => g.removable);
  const remove = () => {
    if (pending || !unmark || !removable.length) return;
    start(async () => {
      const failed: string[] = [];
      for (const g of removable) {
        const fd = new FormData();
        fd.set("gate_id", g.gate_id);
        const r = await unmark(rfpId, fd);
        if (!r.ok) failed.push(`${g.name}: ${r.message}`);
      }
      const off = removable.length - failed.length;
      toast(`${off === 1 ? "1 gate removed." : `${off} gates removed.`}${failed.length ? ` ${failed.join(" ")}` : ""}`);
      onDone?.();
    });
  };

  const groupItems = (run: (g: GroupChoice) => void, first: GroupChoice | null) =>
    [...(first ? [first] : []), ...groups.filter((g) => g.id !== first?.id)].map((g) => (
      <DropdownMenuItem key={g.id} className={ITEM} onClick={() => run(g)}>
        <span className="flex-1">{g.name}</span>
        {first?.id === g.id && <span className="text-meta text-muted-foreground">Signet suggests</span>}
      </DropdownMenuItem>
    ));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm", variant })}>
        {label ?? `Gates for ${n}`}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[min(36rem,80dvh)] w-auto max-w-[calc(100vw-2rem)] min-w-64 overflow-y-auto">
        {gateable.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel className="font-normal text-muted-foreground">{gateable.length === 1 ? "Make a gate. Which group answers it?" : `Make ${gateable.length} gates. Which group answers them?`}</DropdownMenuLabel>
            {gateable.length > 1 && !oneSuggestion ? (
              <>
                <DropdownMenuItem className={cn(ITEM, "flex-wrap gap-x-3 gap-y-0.5")} onClick={() => make("each")}>
                  <span className="flex-1 whitespace-nowrap">Signet&rsquo;s suggestion for each</span>
                  <span className="text-meta text-muted-foreground">{groupTally(suggestions)}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="font-normal text-muted-foreground">{`Or all ${gateable.length} to one group`}</DropdownMenuLabel>
                {groupItems(make, null)}
              </>
            ) : (
              groupItems(make, oneSuggestion)
            )}
          </DropdownMenuGroup>
        )}
        {gated.length > 0 && (
          <>
            {gateable.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              {gateable.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">{gated.length === 1 ? (n === 1 ? "Already a gate" : "1 is a gate already") : `All ${gated.length} are gates already`}</DropdownMenuLabel>}
              {setGroup && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className={ITEM}>{gateable.length ? `Change group of the ${gated.length === 1 ? "gate" : `${gated.length} gates`}` : "Change group"}</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-[min(22rem,60dvh)] overflow-y-auto">{groupItems(change, null)}</DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {unmark && removable.length > 0 && (
                <DropdownMenuItem className={cn(ITEM)} onClick={remove}>
                  {removable.length === gated.length ? (gated.length === 1 ? "Remove the gate" : `Remove the ${gated.length} gates`) : `Remove the ${removable.length} gates people made`}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
