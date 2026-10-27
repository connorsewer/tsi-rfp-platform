"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { DatePicker } from "@/components/tsi/date-picker";
import { FilePicker } from "@/components/tsi/file-picker";
import { FormError } from "@/components/tsi/form-error";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type AddProposal = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

/**
 * D-254. Add a proposal TSI sent outside Signet: the final Word response, the buyer and the day it
 * went. Signet splits it into answers and matches each to the library; what it found shows here,
 * and the new and reworded answers wait in From RFPs for a person to decide.
 */
export function AddProposal({ add, buyers, open, onOpenChange }: { add: AddProposal; buyers: readonly string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [buyer, setBuyer] = useState("");
  const [sentOn, setSentOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // A fresh picker per opening, so a closed dialog forgets the file it held.
  const [round, setRound] = useState(0);
  const ids = { file: useId(), buyers: useId() };

  const reset = () => {
    setFile(null);
    setBuyer("");
    setSentOn("");
    setError(null);
    setDone(null);
    setRound((r) => r + 1);
  };
  const close = (next: boolean) => {
    if (pending) return;
    onOpenChange(next);
    if (!next) reset();
  };

  // D-100: the submit stays live; pressed early, this line says what's still needed.
  const missing = !file ? "Choose the Word response first." : !buyer.trim() ? "Say which buyer it went to." : null;
  const submit = () => {
    if (!file || pending || missing) return;
    const fd = new FormData();
    fd.set("file", file);
    fd.set("buyer", buyer);
    fd.set("sent_on", sentOn);
    setError(null);
    start(async () => {
      const r = await add(fd);
      if (!r.ok) return setError(r.message);
      setDone(r.message);
      router.refresh();
    });
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        {done ? (
          <div className="grid min-w-0 gap-4">
            <DialogHeader>
              <DialogTitle>Proposal added</DialogTitle>
              <DialogDescription className="text-table text-pretty">{done}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Close
              </Button>
              <Link href="/content/inbox" onClick={() => close(false)} className={buttonVariants()}>
                Open From RFPs
              </Link>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>Add a submitted proposal</DialogTitle>
              <DialogDescription className="text-table text-pretty">
                For a bid sent outside Signet. Signet matches its answers to the library. An answer the library already has counts as one more use of that entry. New or reworded answers wait in From RFPs for you to decide. No entry changes until you decide.
              </DialogDescription>
            </DialogHeader>
            <FormField label="Final Word response" hint="The .docx TSI sent. Pricing sections are left out.">
              <FilePicker key={round} id={ids.file} name="file" accept=".docx" label="Choose the .docx" onFiles={(files) => setFile(files[0] ?? null)} />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Buyer">
                <Input value={buyer} onChange={(e) => setBuyer(e.target.value)} list={buyers.length ? ids.buyers : undefined} autoComplete="off" placeholder="Denver Health" />
              </FormField>
              <FormField label="Date sent" optional hint="Empty uses the day the file was last saved.">
                <DatePicker value={sentOn} onChange={setSentOn} className="w-full" />
              </FormField>
            </div>
            {buyers.length > 0 && (
              <datalist id={ids.buyers}>
                {buyers.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            )}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)} disabled={pending}>
                Cancel
              </Button>
              <SubmitButton missing={missing} pending={pending} primary={false} hintBefore>
                Add proposal
              </SubmitButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
