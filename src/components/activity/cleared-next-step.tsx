"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import type { ClearedNextStep } from "@/lib/activity/activity-view";
import { monthDay } from "@/lib/format/date";

type Result = { ok: true; message: string } | { ok: false; message: string };

/**
 * D-481 step 5 (Design MUST): a person's next step that the RFP no longer shows, because the work it was set over
 * is done, is named on Activity with who set it, and one press puts it back under the presser's name (its own Undo).
 */
export function ClearedNextStepNote({ cleared, save }: { cleared: ClearedNextStep; save: ((input: { text: string; due?: string }) => Promise<Result>) | null }) {
  const zone = useZone();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-y border-border py-2 text-table">
      <p className="min-w-0 text-pretty">
        Next step removed: &ldquo;{cleared.text}&rdquo;. The work it was set over is done.{" "}
        <span className="text-muted-foreground">
          Set by {cleared.by} on {monthDay(cleared.at, zone)}.
        </span>
      </p>
      {save && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await save({ text: cleared.text, due: cleared.due });
              if (!r.ok) return setError(r.message);
              toast(r.message);
              setError(null);
              router.refresh();
            })
          }
        >
          Put it back
        </Button>
      )}
      {error && <FormError className="basis-full text-meta">{error}</FormError>}
    </div>
  );
}
