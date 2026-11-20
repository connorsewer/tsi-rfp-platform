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
  inMore: always = false,
}: {
  rfpId: string;
  /** D-545: `anyway` reads past scanned pages still being read; a result with `anyway` offers that choice. */
  reread: (rfp_id: string, anyway?: boolean) => Promise<{ ok: boolean; message: string; anyway?: boolean }>;
  /** Quiet in a header; outline where it is the one act beside a sentence (Add files' result). */
  variant?: "ghost" | "outline" | "default";
  /** After the read has started, e.g. to close the dialog it sits in. */
  onDone?: () => void;
  /** D-376: in a list toolbar, it waits in More at every width (Requirements, where the lead says when a read is due). */
  inMore?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [canAnyway, setCanAnyway] = useState(false);
  const router = useRouter();
  const ask = () => {
    setError(null);
    setCanAnyway(false);
    setOpen(true);
  };
  const read = (anyway?: boolean) =>
    start(async () => {
      const r = await reread(rfpId, anyway);
      if (!r.ok) {
        setCanAnyway(!!r.anyway);
        return setError(r.message);
      }
      toast(r.message);
      setOpen(false);
      onDone?.();
      router.refresh();
    });
  // In a list toolbar, below a tablet's width it waits in More.
  const inMore = useToolbarAct(() => <DropdownMenuItem onClick={ask}>Read the RFP again…</DropdownMenuItem>, true, undefined, always);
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
              Anything a person confirmed or changed stays as it is, and rows a person moved keep their place. Open gates are suggested again, and if the library was checked before, that check runs again, charged to you.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* D-545: scanned pages still being read is a plain fact beside Read now, never an error. */}
          {error && (canAnyway ? <p className="text-table text-pretty">{error}</p> : <FormError>{error}</FormError>)}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {canAnyway ? (
              <Button pending={pending} onClick={() => read(true)}>
                Read now
              </Button>
            ) : (
              <Button pending={pending} onClick={() => read()}>
                Read the RFP again
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
