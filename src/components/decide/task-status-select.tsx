"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { StatePill } from "@/components/tsi/state-pill";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { PLAN_STATUS_WORDS as WORDS, TASK_STATUS_CHOICES } from "@/lib/decide/task-status";
import { cn } from "@/lib/utils";

/**
 * Where a plan task stands. Not started reads as plain muted text, the
 * other states as a pill, so the column stays quiet until something moves.
 * D-394 (E-35): a task at the table's usual state (`usual`, which the card's count line says once) shows a blank
 * picker, the word kept for a screen reader, so only the tasks that differ carry a word. The picker still opens.
 */
export function TaskStatusSelect({
  taskId,
  title,
  status,
  setStatus,
  usual,
}: {
  usual?: string;
  taskId: string;
  title: string;
  status: string;
  setStatus: (task_id: string, status: string) => Promise<DecideActionResult>;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const options = TASK_STATUS_CHOICES.map((s) => ({
    value: s,
    label: s === "not_started" ? <span className="min-w-0 truncate text-muted-foreground">{WORDS[s]}</span> : <StatePill done={s === "complete" || s === "cancelled"}>{WORDS[s]}</StatePill>,
    selected: s === usual ? <span data-slot="table-norm" className="sr-only">{WORDS[s]}</span> : undefined,
  }));
  return (
    <ChoiceSelect
      aria-label={`Status of ${title}`}
      value={status}
      options={options}
      onValueChange={(v) =>
        start(async () => {
          const r = await setStatus(taskId, v);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
      className={cn("h-7 max-w-[160px] min-w-0 border-transparent bg-transparent px-1 text-table shadow-none hover:border-border", pending && "opacity-60")}
    />
  );
}
