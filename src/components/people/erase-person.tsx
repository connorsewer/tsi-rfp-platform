"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { TextLink } from "@/components/tsi/text-link";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";

export type EraseAct = (fd: FormData) => Promise<{ ok: boolean; message: string; blockers?: Array<{ text: string; href: string | null }> }>;

/**
 * G-11b. A super admin erases someone who asked to be forgotten. Their name is typed before the
 * button works; open work they still own stops it, listed with where to hand each piece over.
 */
export function ErasePerson({ personId, name, act, open, onOpenChange, onErased }: { personId: string; name: string; act: EraseAct; open: boolean; onOpenChange: (open: boolean) => void; onErased: () => void }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<Array<{ text: string; href: string | null }>>([]);
  const [pending, start] = useTransition();
  const router = useRouter();
  const ready = typed.trim().toLowerCase() === name.trim().toLowerCase();
  const setOpen = (next: boolean) => {
    if (!next) {
      setTyped("");
      setError(null);
      setBlockers([]);
    }
    onOpenChange(next);
  };
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Erase {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Their name, email and phone leave the app, they can&apos;t sign in, and any agent key acting for them stops. Their resume and bio leave the library. What they did stays on the record as Former colleague; nothing on the record names them. Answers and library text they wrote stay, and backups made before today hold the old rows for up to ten weeks. It can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (pending || !ready) return;
            const fd = new FormData();
            fd.set("person_id", personId);
            fd.set("confirm", typed);
            setError(null);
            start(async () => {
              const r = await withAdmin(act)(fd);
              if (!r.ok) {
                setBlockers(r.blockers ?? []);
                return setError(r.message);
              }
              toast(r.message);
              setOpen(false);
              onErased();
              router.refresh();
            });
          }}
        >
          <FormField label={`Type ${name} to confirm`}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </FormField>
          {error && (
            <div className="grid gap-1.5 text-table">
              <FormError>{error}</FormError>
              {blockers.length > 0 && (
                <ul className="list-disc pl-5 text-foreground">
                  {blockers.map((b) => (
                    <li key={b.text}>{b.href ? <TextLink href={b.href}>{b.text}</TextLink> : b.text}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <SubmitButton missing={ready ? null : "Type their name first."} pending={pending} keys={null} primary={false} variant="destructive" hintClassName="self-center sm:order-first sm:mr-auto">
              Erase
            </SubmitButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
