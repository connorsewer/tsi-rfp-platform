"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/**
 * D-066 (audit D-07). Who does a plan task. The empty choice is the task's role, so a task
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
  return (
    <select
      aria-label={`Owner of ${title}`}
      value={ownerId ?? ""}
      disabled={pending}
      onChange={(e) =>
        start(async () => {
          const r = await assign(taskId, e.target.value || null);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
      className="h-7 max-w-[200px] min-w-0 truncate rounded-sm border border-transparent bg-transparent px-1 text-[13px] hover:border-border focus-visible:border-border focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60 data-[role=true]:text-muted-foreground"
      data-role={!ownerId}
    >
      <option value="">{roleText}</option>
      {!known && ownerId && <option value={ownerId}>{ownerId}</option>}
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
