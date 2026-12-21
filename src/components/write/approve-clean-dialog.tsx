"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/format/count";

/**
 * Approve N clean answers: one dialog for Answers, Review and the Document, all calling `answer_approve_clean`, which
 * checks each answer again on the server. No list of ids is kept here: the server approves what is clean when pressed.
 */
export function ApproveCleanDialog({
  rfpId,
  clean,
  approveClean,
  open,
  onOpenChange,
  scope = "",
}: {
  rfpId: string;
  clean: number;
  approveClean: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What it takes when the page shows less than that (" in the RFP" while the Document shows one file, D-590). */
  scope?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Approve {count(clean, "clean answer")}
            {scope}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Signet lists an answer here only when: the checks ran on this version; every statement has a source; it meets every confidence level in the policy; it has no open question or blank; its library sources did not change; nothing waits on it; and it fits the length limit. Each answer is approved separately, under your name. An answer with a warning is never in this list.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            pending={pending}
            onClick={() =>
              start(async () => {
                const r = await approveClean(rfpId);
                if (r.ok) toast(r.message);
                else toast.error(r.message);
                onOpenChange(false);
                router.refresh();
              })
            }
          >
            Approve {clean}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
