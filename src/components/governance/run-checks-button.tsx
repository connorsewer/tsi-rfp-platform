"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

/**
 * Runs the governance checks for one answer. The run makes a judge call per
 * number and per commitment, so the button stays busy and the count lands
 * next to it rather than in a toast that disappears.
 */
export function RunChecksButton({
  rfpId,
  responseItemId,
  run,
}: {
  rfpId: string;
  responseItemId: string;
  run: (rfp_id: string, response_item_id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            setResult(await run(rfpId, responseItemId));
            router.refresh();
          })
        }
      >
        {pending ? "Running checks…" : "Run checks"}
      </Button>
      {result && (
        <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-muted-foreground" : "text-gov-red"}`}>
          {result.message}
        </p>
      )}
    </div>
  );
}
