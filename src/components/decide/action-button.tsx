"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/**
 * Runs one Decide job with no form fields (JobStatus shape): the busy line while it
 * runs, a toast when it lands, the error under the button when it doesn't.
 */
export function ActionButton({
  rfpId,
  run,
  label,
  busyLabel,
  what = "file",
  failure,
  variant = "outline",
  hint,
}: {
  rfpId: string;
  run: (rfp_id: string) => Promise<DecideActionResult>;
  label: string;
  busyLabel: string;
  /** "package", "plan": the error reads "The <what> didn't generate: …". */
  what?: string;
  /** Replaces the whole error lead, e.g. "The export didn't run". */
  failure?: string;
  variant?: "default" | "outline";
  /** A quiet line beside the button while nothing is running. */
  hint?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      {pending && (
        <span role="status" className="inline-flex items-center gap-1.5 text-[13px] text-activity">
          <LoaderCircle aria-hidden className="size-3.5 animate-[tsi-spin_900ms_linear_infinite]" />
          {busyLabel}
        </span>
      )}
      {error && !pending && (
        <span role="alert" className="text-[13px] text-pretty text-gov-contradicts">
          {failure ?? <>The {what} didn&rsquo;t generate</>}: {error}
        </span>
      )}
      {hint && !pending && !error && <span className="text-[13px] text-muted-foreground">{hint}</span>}
      <Button
        type="button"
        variant={variant}
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const next = await run(rfpId);
            if (next.ok) toast(next.message);
            else setError(next.message);
            router.refresh();
          })
        }
      >
        {label}
      </Button>
    </span>
  );
}
