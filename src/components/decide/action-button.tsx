"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/**
 * Starts one Decide job with no form fields (JobStatus shape). D-067: the job runs in the
 * background, so the button reads busy while `running` says the job row is live, and the
 * stage bar's status line carries its progress and the toast when it lands.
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
  running = false,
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
  /** The job this button starts is running now. */
  running?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [starting, start] = useTransition();
  const router = useRouter();
  const pending = starting || running;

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
