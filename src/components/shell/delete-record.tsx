"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

/**
 * D-145. A super admin's Delete, for a record that should never have been kept. It says what goes
 * with it, and the person types "delete" before the button works. Closing or retiring keeps a
 * record; this doesn't, so it is never the quiet choice: a ghost button that opens this dialog.
 */
export function DeleteRecord({
  what,
  name,
  goes,
  stays,
  id,
  idField,
  act,
  after,
  blocked,
  className,
  open: shown,
  onOpenChange,
}: {
  /** "RFP" or "library entry". */
  what: string;
  name: string;
  /** What goes with it, as "12 package files". */
  goes: string[];
  /** What stays, in a sentence. */
  stays: string;
  id: string;
  idField: string;
  act: Act;
  /** Where to go once it's gone. */
  after: string;
  blocked?: string | null;
  className?: string;
  /** Opened from elsewhere, such as a More menu (audit A5-15): no button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const controlled = shown !== undefined;
  const open = controlled ? shown : own;
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const ready = typed.trim().toLowerCase() === "delete";
  const setOpen = (next: boolean) => {
    if (!next) {
      setTyped("");
      setError(null);
    }
    if (controlled) onOpenChange?.(next);
    else setOwn(next);
  };
  return (
    <>
      {!controlled && (
        <Button
          type="button"
          variant="ghost"
          className={className ?? "text-muted-foreground"}
          onClick={() => {
            setTyped("");
            setError(null);
            setOpen(true);
          }}
        >
          Delete {what}
        </Button>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this {what}?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-semibold text-foreground">{name}</span> is erased for everyone and leaves every list, Insights count and AI read at once. It can&apos;t be undone. The history keeps a note of who deleted it and when.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending || !ready || blocked) return;
              const fd = new FormData();
              fd.set(idField, id);
              fd.set("confirm", typed);
              setError(null);
              start(async () => {
                const r = await withAdmin(act)(fd);
                if (!r.ok) return setError(r.message);
                toast(r.message);
                setOpen(false);
                router.push(after);
                router.refresh();
              });
            }}
          >
            <div className="flex flex-col gap-2 text-table">
              {goes.length > 0 && (
                <>
                  <p>Goes with it:</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {goes.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                </>
              )}
              <p className="text-muted-foreground">{stays}</p>
            </div>
            <FormField label='Type "delete" to confirm'>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
            </FormField>
            {/* G-34: a refusal is an alert; what blocks the delete is a quiet status. */}
            {error ? (
              <FormError>{error}</FormError>
            ) : (
              blocked && (
                <p role="status" className="text-table text-muted-foreground">
                  {blocked}
                </p>
              )
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <SubmitButton
                missing={blocked ?? (ready ? null : 'Type "delete" first.')}
                pending={pending}
                keys={null}
                primary={false}
                variant="destructive"
                hintClassName="self-center sm:order-first sm:mr-auto"
              >
                Delete {what}
              </SubmitButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
