"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";

/**
 * Read this file, on a file's row on Files: the read its type calls for, for that file alone, where
 * Read the RFP again reads everything. An addendum is read for the buyer's answers and any new
 * questions; a file read for requirements is read for requirements, and only the untouched
 * requirements that came only from it are replaced. The confirmation says which, and what stays.
 */
export function ReadThisFile({
  rfpId,
  packageItemId,
  name,
  kind,
  read,
}: {
  rfpId: string;
  packageItemId: string;
  name: string;
  kind: "addendum" | "requirements";
  /** D-545: `anyway` reads past scanned pages still being read; a result with `anyway` offers that choice. */
  read: (rfp_id: string, package_item_id: string, anyway?: boolean) => Promise<{ ok: boolean; message: string; anyway?: boolean }>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [canAnyway, setCanAnyway] = useState(false);
  const router = useRouter();
  const go = (anyway?: boolean) =>
    start(async () => {
      const r = await read(rfpId, packageItemId, anyway);
      if (!r.ok) {
        setCanAnyway(!!r.anyway);
        return setError(r.message);
      }
      toast(r.message);
      setOpen(false);
      router.refresh();
    });
  const addendum = kind === "addendum";
  const title = addendum ? "Read this addendum" : "Read this file again";
  return (
    <>
      <Tip text={title}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="text-muted-foreground"
          aria-label={`${title}: ${name}`}
          onClick={() => {
            setError(null);
            setCanAnyway(false);
            setOpen(true);
          }}
        >
          <RefreshCw aria-hidden />
        </Button>
      </Tip>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="truncate">{title}?</AlertDialogTitle>
            <AlertDialogDescription>
              {addendum
                ? `${name} is read again as an addendum: for the buyer's answers, which wait on Q&A for a person to record, and for any questions it adds. Answers already recorded or dropped stay handled, and the requirements on the list are not changed.`
                : `${name} is read again for requirements. Requirements that came only from this file and nobody worked on are read again. Every other requirement stays as it is, and moved rows keep their place. The other files are not read.`}
              {" "}It uses AI, charged to you.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* D-545: scanned pages still being read is a plain fact beside Read now, never an error. */}
          {error && (canAnyway ? <p className="text-table text-pretty">{error}</p> : <FormError>{error}</FormError>)}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button pending={pending} onClick={() => go(canAnyway)}>
              {canAnyway ? "Read now" : title}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
