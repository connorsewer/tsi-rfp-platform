"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/** Withdrawing stops the link at once, so it asks first and names who loses it (design audit). */
export function WithdrawLinkButton({ reviewId, reviewer, withdraw }: { reviewId: string; reviewer?: string; withdraw: (review_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Withdraw
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw this link?</AlertDialogTitle>
            <AlertDialogDescription>
              {reviewer ?? "The reviewer"} can&rsquo;t open it after this, and anything they haven&rsquo;t recorded is lost. You can make a new link later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              aria-busy={pending}
              onClick={() =>
                start(async () => {
                  const r = await withdraw(reviewId);
                  if (r.ok) toast(r.message);
                  else toast.error(r.message);
                  setOpen(false);
                  router.refresh();
                })
              }
            >
              {pending && <LoaderCircle aria-hidden className="animate-spin" />}
              Withdraw
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
