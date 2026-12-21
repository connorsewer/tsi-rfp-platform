"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useUndo } from "@/components/shell/undo";
import { useZone } from "@/components/shell/zone";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToolbarAct } from "@/components/tsi/list-toolbar";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { ANSWER_DESTINATION } from "@/lib/domain/enums";
import { DESTINATION_WORDS, placeShows, type Shown } from "@/lib/extract/destination-words";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { monthDay } from "@/lib/format/date";
import { clipAtWord } from "@/lib/text/clip";
import { cn } from "@/lib/utils";

/**
 * D-243. Where a heading's questions, or one question's answer, go: set or confirmed by any writer on
 * the row's sheet, and every suggestion confirmed at once from the list's toolbar.
 */

type Act = (rfp_id: string, formData: FormData) => Promise<GateActionResult & { placed?: string[]; read?: string }>;
type Goes = NonNullable<RequirementView["goes"]>;

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

/**
 * A set or a confirm, with the shared toast. A confirm offers Undo, which hands the rows it stored
 * back to their suggestion through the same act a person's "Back to the suggestion" uses.
 */
function useRun(rfpId: string, place?: Act, unread?: Act, unconfirm?: Act) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const back = async (ids: string[]) => {
    // D-250: one press hands every row back at once, and keeps a row someone placed since.
    if (unconfirm) {
      const r = await unconfirm(rfpId, form({ requirement_ids: ids.join(",") }));
      if (!r.ok) router.refresh();
      return r;
    }
    for (const id of ids) {
      const r = await place!(rfpId, form({ requirement_id: id, destination: "" }));
      if (!r.ok) return r;
    }
    return { ok: true, message: "Back to the suggestions." };
  };
  const run = (act: Act, fields: Record<string, string>, busy?: string) => {
    if (pending) return;
    start(async () => {
      const wait = busy ? toast.loading(busy) : undefined;
      const r = await act(rfpId, form(fields));
      if (wait !== undefined) toast.dismiss(wait);
      if (!r.ok) return void toast.error(r.message);
      if (place && r.placed?.length) offer({ message: r.message, undo: () => back(r.placed!) });
      // D-248: a read replaces the last read's suggestions, so its toast offers them back.
      else if (unread && r.read) offer({ message: r.message, undo: async () => { const u = await unread(rfpId, form({ ai_run_id: r.read! })); if (!u.ok) router.refresh(); return u; } });
      else toast(r.message);
    });
  };
  return { pending, run };
}

/** The row's marker on the list: Word is where an answer goes by default, so only a row going anywhere else says so. */
/** On its own quiet line under the requirement at every width, so it never squeezes the words (D-332 E-21). */
export function PlaceMark({ goes, usual = "word" }: { goes: RequirementView["goes"]; usual?: Shown }) {
  if (!placeShows(goes, usual)) return null;
  return <span className={cn("order-last shrink-0 basis-full text-meta", goes.from === "suggested" ? "text-tertiary" : "text-muted-foreground")}>{DESTINATION_WORDS[goes.value]}</span>;
}

/** Who placed it, or why the app suggests it, in one sentence under the place. */
function placedLine(row: RequirementView, goes: Goes, zone: string): string {
  if (goes.from === "file") {
    // D-587: the buyer's spreadsheet asks for it, so our Word leaves it out, unless a person put it in.
    if (goes.inSheet && goes.inWord) return `It takes a file. Our Word response also includes it. Set by ${goes.by ?? "a person"}${goes.at ? `, ${monthDay(goes.at, zone)}` : ""}.`;
    if (goes.inSheet) return "It takes a file. The buyer\u2019s spreadsheet asks for it, so our Word response leaves it out.";
    return "It takes a file. Its answer type decides that.";
  }
  if (goes.from === "suggested") return `${goes.said ? "Suggested because" : "Suggested:"} ${goes.reason.replace(/^./, (c) => c.toLowerCase())}`;
  const when = goes.at ? `, ${monthDay(goes.at, zone)}` : "";
  if (goes.from === "section") return `From its heading, ${clipAtWord(goes.heading?.text ?? "", 60)}. Set by ${goes.by ?? "a person"}${when}.`;
  return `${row.kind === "heading" ? "Set for the questions under it" : "Set on this question"} by ${goes.by ?? "a person"}${when}.`;
}

/** The sheet's line: the place, a menu to change it, and Confirm while it is a suggestion. */
export function PlaceLine({ rfpId, row, place, confirm, picked = 0 }: { rfpId: string; row: RequirementView; place?: Act; confirm?: Act; /** D-532: rows picked on the list; then this line says it changes this row only. */ picked?: number }) {
  const zone = useZone();
  const { pending, run } = useRun(rfpId, place);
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
          <Button type="button" size="sm" variant="outline" aria-busy={pending || undefined} onClick={() => run(confirm, { requirement_ids: row.id })}>
            Confirm
          </Button>
        )}
      </div>
      <p className="max-w-measure text-meta text-pretty text-muted-foreground">
        {placedLine(row, goes, zone)}
        {changeable && picked > 0 && ` This row only. To set ${picked === 1 ? "the selected row" : `the ${picked} selected rows`}, use Goes in on the bar.`}
      </p>
      {place && goes.from === "file" && goes.inSheet && (
        <button type="button" aria-busy={pending || undefined} onClick={() => pick(goes.inWord ? "" : "word")} className={cn(LINK_ALONE, "inline-flex min-h-6 w-fit items-center text-table max-sm:min-h-11")}>
          {goes.inWord ? "Leave it out of our Word response" : "Include it in our Word response"}
        </button>
      )}
    </div>
  );
}

/**
 * The toolbar's one control for places nobody has confirmed: the count, what a place is, Confirm all,
 * which stores every suggestion on the RFP under the person's name and offers Undo, and (D-248) a read
 * of the RFP's instructions for where they say answers go, which suggests and confirms nothing.
 */
export function ConfirmPlaces({ rfpId, waiting, suggested, said, instructions, confirm, place, read, unread, unconfirm }: { rfpId: string; waiting: number; suggested: number; said: number; instructions: number; confirm: Act; place: Act; read?: Act; unread?: Act; unconfirm?: Act }) {
  const { pending, run } = useRun(rfpId, place, unread, unconfirm);
  const canRead = !!read && instructions > 0;
  const name = waiting ? `Goes in: ${waiting} to confirm` : "Goes in";
  const body = (
    <>
      {/* A plain paragraph: the menu's group label needs a group around it. */}
      <p className="px-1.5 py-1 text-meta text-pretty text-muted-foreground">
        {waiting ? (
          <>
            {count(waiting, "answer", "answers")} would go somewhere other than our Word response.{" "}
            {said ? "Signet suggested each from what the RFP\u2019s instructions say, or else from its file, answer cell and answer type." : "Signet suggested each from its file, answer cell and answer type."} A heading&rsquo;s place covers the questions under it.
            {suggested > waiting && ` Confirm all includes the ${suggested - waiting} going in Word.`}
          </>
        ) : (
          "Every answer goes in our Word response, or where a person set it. Signet can read the RFP\u2019s instructions for anything they send elsewhere."
        )}
      </p>
      <DropdownMenuSeparator />
      {waiting > 0 && <DropdownMenuItem onClick={() => run(confirm, { requirement_ids: "" })}>Confirm all as suggested ({suggested})</DropdownMenuItem>}
      {canRead && <DropdownMenuItem onClick={() => run(read!, {}, "Reading the RFP\u2019s instructions")}>Check the instructions for where answers go</DropdownMenuItem>}
    </>
  );
  // In a list toolbar, below a tablet's width the same choices wait in More, one level in.
  const inMore = useToolbarAct(
    () => (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className="tabular-nums">{name}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-72">{body}</DropdownMenuSubContent>
      </DropdownMenuSub>
    ),
    {
      shown: !!waiting || canRead,
      flag: waiting ? { n: waiting, words: "to confirm" } : undefined,
      // D-376: with nothing to confirm it is a less used act, so it waits in More at every width.
      always: !waiting,
    },
  );
  if (!waiting && !canRead) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "shrink-0 tabular-nums", inMore)}>
        {name}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        {body}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * D-532: Goes in for the rows picked, on the pick bar beside "Expert for N". Each picked heading and question
 * takes the place as its own; a File upload question and other rows stay, and the toast says so. Its Undo takes
 * the whole press back, each row to the place and person it had.
 */
export function PlacePicked({ rfpId, ids, own, place, unplace, onDone }: { rfpId: string; ids: string[]; /** Picked rows a person placed, which "Back to the suggestions" hands back. */ own: number; place: Act; unplace?: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>; onDone: () => void }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  // Rule 9: the trigger never greys out; a press while one runs does nothing.
  const go = (destination: string) => {
    if (pending) return;
    start(async () => {
      const r = (await place(rfpId, form({ requirement_ids: ids.join(","), destination }))) as Awaited<ReturnType<Act>> & { batch?: string };
      const batch = r.batch;
      if (r.ok && unplace && batch) offer({ message: r.message, undo: async () => { const u = await unplace(rfpId, batch); if (!u.ok) router.refresh(); return u; } });
      else if (r.ok) toast(r.message);
      else toast.error(r.message);
      if (r.ok) onDone();
      else router.refresh();
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm", variant: "outline" })}>
        Goes in for {ids.length}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56">
        {ANSWER_DESTINATION.map((d) => (
          <DropdownMenuItem key={d} onClick={() => go(d)} className="pointer-coarse:min-h-11">
            {DESTINATION_WORDS[d]}
          </DropdownMenuItem>
        ))}
        {own > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => go("")} className="pointer-coarse:min-h-11">
              Back to the suggestions
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
