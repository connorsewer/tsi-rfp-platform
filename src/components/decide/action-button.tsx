"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { Tip } from "@/components/tsi/tip";
import { FormError } from "@/components/tsi/form-error";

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
  tip,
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
  /** What the act does beyond its label, in a tooltip rather than beside the button. */
  tip?: string;
  running?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [starting, start] = useTransition();
  const router = useRouter();
  const pending = starting || running;

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      {pending && (
        <span role="status" className="text-table text-activity">
          {busyLabel}
        </span>
      )}
      {error && !pending && (
        <FormError inline>
          {failure ?? <>The {what} didn&rsquo;t generate</>}: {error}
        </FormError>
      )}
      <Tip text={tip}>
      <Button
        type="button"
        variant={variant}
        pending={pending}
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
      </Tip>
      {/* The consequence follows the act it describes, never reads as its label. */}
      {hint && !pending && !error && <span className="text-table text-muted-foreground">{hint}</span>}
    </span>
  );
}
