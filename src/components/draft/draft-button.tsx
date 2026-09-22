"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { DraftActionResult } from "@/app/rfps/[rfp_id]/drafting/actions";

/**
 * One button for both drafting actions. The run is long — retrieval, then the
 * model, then one judge call per cited claim — so the button stays busy, the
 * result line lands next to it, and the page refreshes when it is done.
 */
export function DraftButton({
  rfpId,
  requirementId,
  run,
  label,
  busyLabel,
  hint,
  variant = "default",
  disabled = false,
}: {
  rfpId: string;
  requirementId?: string;
  run: (rfp_id: string, requirement_id?: string) => Promise<DraftActionResult>;
  label: string;
  busyLabel: string;
  hint?: string;
  variant?: "default" | "outline";
  disabled?: boolean;
}) {
  const [result, setResult] = useState<DraftActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant={variant}
        disabled={pending || disabled}
        aria-busy={pending}
        onClick={() =>
          startTransition(async () => {
            setResult(await run(rfpId, requirementId));
            router.refresh();
          })
        }
      >
        {pending ? busyLabel : label}
      </Button>
      {(result ?? hint) && (
        <p role="status" className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : hint}
        </p>
      )}
    </div>
  );
}
