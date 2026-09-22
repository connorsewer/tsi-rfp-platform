"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/** Runs one decide action with no form fields. The result line is the only feedback. */
export function ActionButton({
  rfpId,
  run,
  label,
  busyLabel,
  variant = "default",
  hint,
}: {
  rfpId: string;
  run: (rfp_id: string) => Promise<DecideActionResult>;
  label: string;
  busyLabel: string;
  variant?: "default" | "outline";
  hint?: string;
}) {
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant={variant}
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            const next = await run(rfpId);
            setResult(next);
            router.refresh();
          })
        }
      >
        {pending ? busyLabel : label}
      </Button>
      <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
        {result ? result.message : hint}
      </p>
    </div>
  );
}
