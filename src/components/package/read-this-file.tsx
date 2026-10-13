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
  busy = false,
}: {
  rfpId: string;
  packageItemId: string;
  name: string;
  kind: "addendum" | "requirements";
  read: (rfp_id: string, package_item_id: string) => Promise<{ ok: boolean; message: string }>;
  /** A read of the RFP is running, so another can't start. */
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const addendum = kind === "addendum";
  const title = addendum ? "Read this addendum" : "Read this file again";
  return (
    <>
      <Tip text={busy ? "The files are being read now" : title}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="text-muted-foreground"
          aria-label={`${title}: ${name}`}
          disabled={busy}
          onClick={() => {
            setError(null);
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
                ? `${name} is read as an addendum: for the buyer's answers, which wait on Q&A for a person to record, and for any questions it adds. The requirements on the list aren't changed.`
                : `${name} is read again for requirements. Requirements that came only from this file and nobody worked on are read again; every other requirement stays as it is, including any someone added or changed or that has an owner, a draft, an expert question or a decided gate. The other files aren't read.`}
              {" "}It runs a model, charged to you.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FormError>{error}</FormError>}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              pending={pending}
              onClick={() =>
                start(async () => {
                  const r = await read(rfpId, packageItemId);
                  if (!r.ok) return setError(r.message);
                  toast(r.message);
                  setOpen(false);
                  router.refresh();
                })
              }
            >
              {title}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
