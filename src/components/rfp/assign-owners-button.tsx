"use client";

import { useState } from "react";
import { count } from "@/lib/format/count";
import type { ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { OwnerSheet, type OwnerPerson } from "@/components/write/owner-sheet";

/**
 * Plan & assign's primary act: who writes which question, in bulk. One question at a time stays on the answer itself.
 */
export function AssignOwnersButton(props: {
  rfpId: string;
  actorName: string;
  total: number;
  unassigned: number;
  sections: Array<{ section: string; count: number }>;
  people: OwnerPerson[];
  assignGroup: (rfp_id: string, formData: FormData) => Promise<ActResult & { batch?: string }>;
  undoGroup: (rfp_id: string, batch: string) => Promise<ActResult>;
  /** Rule 10: false while another act on the page is the primary (D-220, a tier still to set). */
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { primary: _primary, ...rest } = props;
  // D-636: with the team features hidden, questions with no writer are not a call to assign someone; the act stays.
  const nag = useTeamFeatures() && props.unassigned > 0;
  return (
    <>
      <Button variant={nag && props.primary !== false ? "default" : "outline"} onClick={() => setOpen(true)}>
        {/* D-302: the same words as Today's act while questions have no writer. */}
        {nag ? `Assign a writer to ${count(props.unassigned, "question")}` : "Assign questions"}
      </Button>
      <OwnerSheet {...rest} open={open} onOpenChange={setOpen} />
    </>
  );
}
