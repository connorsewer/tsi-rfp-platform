"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AddProposal, type AddProposalResult } from "@/components/library/add-proposal";
import { useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";

type Skip = (input: { rfp_id: string; skip: boolean }) => Promise<{ ok: boolean; message: string }>;

/**
 * Zoom-out step 5. After the receipt, Submit asks for the final the team submitted, so the Library learns the words
 * that went out, Word edits included. Skip is a record with Undo, never a gate (D-545): Record the outcome is open either way.
 * Once the final is in, the row goes and the dialog keeps its place, so its result and Undo outlive the refresh.
 */
export function AddFinal({ rfpId, added, skipped, add, skip }: { rfpId: string; added: boolean; skipped: boolean; add: (fd: FormData) => Promise<AddProposalResult>; skip: Skip }) {
  const router = useRouter();
  const { offer } = useUndo();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const setSkipped = (to: boolean) =>
    start(async () => {
      const r = await skip({ rfp_id: rfpId, skip: to });
      if (!r.ok) return void toast.error(r.message);
      offer({
        message: r.message,
        undo: async () => {
          const u = await skip({ rfp_id: rfpId, skip: !to });
          router.refresh();
          return u;
        },
      });
      router.refresh();
    });
  return (
    <>
      {!added && (
        <div id="s-final" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-table">
          {skipped ? (
            <p className="text-muted-foreground">You skipped adding the final.</p>
          ) : (
            <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => setOpen(true)}>
              Add the final you submitted
            </Button>
          )}
          <Button type="button" size="sm" variant="link" className="h-auto px-0 pointer-coarse:min-h-11" pending={pending} onClick={() => setSkipped(!skipped)}>
            {skipped ? "Add it after all" : "Skip"}
          </Button>
        </div>
      )}
      <AddProposal add={add} buyers={[]} open={open} onOpenChange={setOpen} rfp={{ rfp_id: rfpId }} />
    </>
  );
}
