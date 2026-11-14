"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { cn } from "@/lib/utils";

/** The role itself, as a choice: picking it clears the named owner. */
const ROLE = "__role";

/**
 * D-066. Who does a plan task. The empty choice is the task's role, so a task
 * reads as a role until a person is named; changing it records `task.owner_assigned`.
 */
export function TaskOwnerSelect({
  taskId,
  title,
  ownerId,
  roleText,
  people,
  assign,
}: {
  taskId: string;
  title: string;
  ownerId: string | null;
  roleText: string;
  people: Array<{ id: string; name: string }>;
  assign: (task_id: string, owner_id: string | null) => Promise<DecideActionResult>;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const known = !ownerId || people.some((p) => p.id === ownerId);
  const options = [
    { value: ROLE, label: roleText },
    ...(!known && ownerId ? [{ value: ownerId, label: ownerId }] : []),
    ...people.map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <ChoiceSelect
      aria-label={`Owner of ${title}`}
      value={ownerId ?? ""}
      placeholder={<span className="min-w-0 truncate text-muted-foreground">{roleText}</span>}
      options={options}
      onValueChange={(v) =>
        start(async () => {
          const r = await assign(taskId, v === ROLE ? null : v);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
      className={cn("h-7 max-w-[200px] min-w-0 border-transparent bg-transparent px-1 dark:bg-transparent text-table shadow-none hover:border-border", pending && "opacity-60")}
    />
  );
}
