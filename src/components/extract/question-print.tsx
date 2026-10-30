"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useZone } from "@/components/shell/zone";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/tsi/tip";
import { ANSWER_ONLY_LINE, QUESTION_PRINT_ACTS, QUESTION_PRINT_WORDS, questionPrintLine } from "@/lib/extract/question-print-words";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { monthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";

/**
 * D-342. Whether a question's words are included above its answer in the Word response. Set by any
 * writer on the question's sheet, and from the answer's More on Draft › Answers; the same act either way.
 */

type Act = (rfp_id: string, formData: FormData) => Promise<Pick<GateActionResult, "ok" | "message">>;

type Router = { refresh: () => void };

/** The one act behind both homes: it says what changed, and its toast carries Undo, which sets it back the same way. */
export async function setQuestionWords(rfpId: string, requirementId: string, print: boolean, set: Act, router: Router, undoing = false): Promise<void> {
  const fd = new FormData();
  fd.set("requirement_id", requirementId);
  fd.set("print", String(print));
  const r = await set(rfpId, fd);
  if (!r.ok) return void toast.error(r.message);
  toast(r.message, undoing ? undefined : { action: { label: "Undo", onClick: () => void setQuestionWords(rfpId, requirementId, !print, set, router, true) } });
  router.refresh();
}

/** The row's marker on the list: only a question whose words are left out says so. */
export function AnswerOnlyMark({ words }: { words: RequirementView["question_words"] }) {
  if (!words || words.print) return null;
  return (
    <Tip plain text={ANSWER_ONLY_LINE}>
      <span className="shrink-0 text-meta text-muted-foreground @max-2xl:order-last @max-2xl:basis-full">
        {QUESTION_PRINT_WORDS.off}
      </span>
    </Tip>
  );
}

/** The sheet's line: whether the question's words are in the response, a menu to change it, and why. */
export function QuestionPrintLine({ rfpId, row, set }: { rfpId: string; row: RequirementView; set?: Act }) {
  const zone = useZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const w = row.question_words;
  if (!w) return null;
  const now = w.print ? QUESTION_PRINT_WORDS.on : QUESTION_PRINT_WORDS.off;
  const pick = (print: boolean) => {
    if (!set || pending || print === w.print) return;
    start(() => setQuestionWords(rfpId, row.id, print, set, router));
  };
  return (
    <div className="flex flex-col gap-1 text-table">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="shrink-0 text-muted-foreground">In the response</span>
        {set ? (
          <DropdownMenu>
            <DropdownMenuTrigger aria-busy={pending || undefined} aria-label={`In the response: ${now}. Change it`} className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "-ml-2")}>
              {now}
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-64">
              {/* Both choices read the same; the check marks the one that stands (Design, D-342). */}
              <DropdownMenuRadioGroup value={w.print ? "on" : "off"} onValueChange={(v) => pick(v === "on")}>
                <DropdownMenuRadioItem value="on" closeOnClick>
                  {QUESTION_PRINT_ACTS.on}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="off" closeOnClick>
                  {QUESTION_PRINT_ACTS.off}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span>{now}</span>
        )}
      </div>
      <p className="max-w-measure text-meta text-pretty text-muted-foreground">{questionPrintLine(w, (at) => monthDay(at, zone))}</p>
    </div>
  );
}
