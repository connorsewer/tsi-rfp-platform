"use client";

import { useState } from "react";
import type { ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { OwnerSheet, type OwnerPerson } from "@/components/write/owner-sheet";

/**
 * Audit A5-09. Plan & assign's primary act: who writes which question, in bulk. The same sheet
 * Answers used to keep in its More menu; one question at a time stays on the answer itself.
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
  fill: (rfp_id: string) => Promise<ActResult>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={props.unassigned ? "default" : "outline"} onClick={() => setOpen(true)}>
        Assign questions
      </Button>
      <OwnerSheet {...props} open={open} onOpenChange={setOpen} />
    </>
  );
}
