"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";

type Result = { ok: boolean; message: string };

/**
 * D-417. "Mark done" on a checklist reminder, or "Not done yet" on one already marked, each with the
 * other as Undo. A person's word that they did it outside Signet; Ask has no way to it.
 */
export function ReminderMark({ rfpId, reminder, done, label, mark }: { rfpId: string; reminder: string; done: boolean; label: string; mark: (rfp_id: string, reminder: string, done: boolean) => Promise<Result> }) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();
  const press = () =>
    start(async () => {
      const r = await mark(rfpId, reminder, !done);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      offer({
        message: `${r.message.replace(/\.$/, "")} · ${label}`,
        undo: async () => {
          const u = await mark(rfpId, reminder, done);
          router.refresh();
          return u;
        },
      });
      router.refresh();
    });
  return (
    <span className="mt-1 block">
      <Button type="button" variant={done ? "ghost" : "outline"} size="sm" pending={pending} onClick={press}>
        {done ? "Not done yet" : "Mark done"}
      </Button>
    </span>
  );
}
