"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToolbarAct } from "@/components/tsi/list-toolbar";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";

/**
 * The one way to read an RFP again, on Files and on Requirements: the files, fields,
 * requirements and required forms, keeping what a person confirmed. The confirmation says
 * what is read and what stays.
 */
export function ReadTheRfpAgain({
  rfpId,
  reread,
  variant = "ghost",
  onDone,
}: {
  rfpId: string;
  reread: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
  /** Quiet in a header; outline where it is the one act beside a sentence (Add files' result). */
  variant?: "ghost" | "outline";
  /** After the read has started, e.g. to close the dialog it sits in. */
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const ask = () => {
    setError(null);
    setOpen(true);
  };
  // In a list toolbar, below a tablet's width it waits in More.
  const inMore = useToolbarAct(() => <DropdownMenuItem onClick={ask}>Read the RFP again…</DropdownMenuItem>);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={variant}
        className={cn(variant === "ghost" && "text-muted-foreground", inMore)}
        onClick={ask}
      >
        Read the RFP again
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Read the RFP again?</AlertDialogTitle>
            <AlertDialogDescription>
              The files, fields, requirements and required forms are read again with the current reader. Anything a person confirmed stays as it is: a corrected file, a confirmed field, a sorted form, and any requirement
              someone added or changed or that has an owner, a draft, an expert question or a decided gate. Open gates are suggested again. The decision package isn&rsquo;t rewritten.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              pending={pending}
              onClick={() =>
                start(async () => {
                  const r = await reread(rfpId);
                  if (!r.ok) return setError(r.message);
                  toast(r.message);
                  setOpen(false);
                  onDone?.();
                  router.refresh();
                })
              }
            >
              Read the RFP again
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
