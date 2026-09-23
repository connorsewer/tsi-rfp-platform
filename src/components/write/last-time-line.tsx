"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * D-025. One line in Write's list header when the last submission to this client answered
 * some of these questions: how many, and one act to start them from what was sent.
 */
export function LastTimeLine({
  rfpId,
  actorId,
  year,
  ready,
  run,
}: {
  rfpId: string;
  actorId: string;
  year: string;
  ready: number;
  run: (rfp_id: string, actor_id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const hint = `${ready} ${ready === 1 ? "question matches" : "questions match"} the ${year} submission`;
  return (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            const r = await run(rfpId, actorId);
            if (r.ok) toast(r.message);
            else toast.error(r.message);
            router.refresh();
          })
        }
      >
        Start from last time
      </Button>
      <span className="min-w-0 truncate text-xs text-tertiary" title={hint}>
        {hint}
      </span>
    </div>
  );
}
