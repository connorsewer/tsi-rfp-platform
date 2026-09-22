"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";

/**
 * Starts the extraction job. The run is long, so the button stays busy and the
 * page is refreshed when it lands; the job row holds the progress in between.
 */
export function RunExtraction({
  rfpId,
  start,
  running,
  label = "Run extraction",
}: {
  rfpId: string;
  start: (rfp_id: string) => Promise<ExtractActionResult>;
  running: boolean;
  label?: string;
}) {
  const [result, setResult] = useState<ExtractActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        disabled={pending || running}
        aria-busy={pending}
        onClick={() =>
          startTransition(async () => {
            const next = await start(rfpId);
            setResult(next);
            router.refresh();
          })
        }
      >
        {pending ? "Reading the package…" : running ? "Running…" : label}
      </Button>
      {result && (
        <p role="status" className={`text-sm ${result.ok ? "text-muted-foreground" : "text-gov-red"}`}>
          {result.message}
        </p>
      )}
    </div>
  );
}
