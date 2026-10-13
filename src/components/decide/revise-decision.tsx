"use client";

import { useState } from "react";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { withAdmin } from "@/components/shell/admin-prompt";
import { Button } from "@/components/ui/button";
import { REVISED_ACT } from "@/lib/decide/form-words";
import { DecisionForm } from "./decision-form";

/**
 * D-091. Under the recorded decision, for a super admin until the plan starts: revise it. The
 * form is the same one; the new decision is a new row and the one it replaces stays on record.
 */
export function ReviseDecision(props: Omit<React.ComponentProps<typeof DecisionForm>, "submit" | "actLabel"> & { revise: (rfp_id: string, fd: FormData) => Promise<DecideActionResult> }) {
  const [open, setOpen] = useState(false);
  const { revise, ...form } = props;
  if (!open)
    return (
      <Button size="xs" variant="ghost" className="-ml-2 w-fit text-muted-foreground" onClick={() => setOpen(true)}>
        Revise decision
      </Button>
    );
  return (
    <section aria-labelledby="revise-h" className="flex flex-col gap-3 border-t border-border pt-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="revise-h" className="text-title-sm font-semibold">
          Revise the decision
        </h2>
        <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <p className="text-meta text-muted-foreground">The current decision stays on the record. A pursue keeps its tier; a no-pursue closes the RFP.</p>
      <DecisionForm
        {...form}
        submit={async (rfp_id, fd) => {
          const r = await withAdmin(revise)(rfp_id, fd);
          if (r.ok) setOpen(false);
          return r;
        }}
        actLabel={REVISED_ACT}
      />
    </section>
  );
}
