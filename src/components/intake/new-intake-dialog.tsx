"use client";

import { Optional } from "@/components/tsi/form-field";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Tip } from "@/components/tsi/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { INTAKE_SOURCE_CHANNEL } from "@/lib/domain/enums";
import { createIntake } from "@/app/intake/actions";
import { UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB, formatBytes } from "@/lib/ingest/upload-limits";
import { FilePicker } from "@/components/tsi/file-picker";
import { FormError } from "@/components/tsi/form-error";
import { focusMissing } from "@/components/tsi/submit-button";


/** The manual path: what arrived, from whom, and the files if there are any. */
export function NewIntakeDialog() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [bytes, setBytes] = useState(0);
  const tooBig = bytes > UPLOAD_LIMIT_BYTES;
  const router = useRouter();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    // IX-05: Record stays live; over the limit, the line under Files already says why and focus goes to the files.
    if (tooBig) return void focusMissing(event.currentTarget);
    const formData = new FormData(event.currentTarget);
    setError(null);
    setPending(true);
    const result = await createIntake(formData);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Could not record the intake event.");
      return;
    }
    setOpen(false);
    router.push(`/intake/${result.intake_event_id}`);
  }

  const describedBy = error ? "new-intake-error" : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setBytes(0);
      }}
    >
      <Tip text="New intake · N">
        <DialogTrigger id="new-intake" render={<Button />}>
          New intake
        </DialogTrigger>
      </Tip>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Record what arrived</DialogTitle>
          <DialogDescription>
            The subject is how duplicates are found, so paste it as it came. Classification runs after this, and you still decide the routing.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="subject">Subject</Label>
            <Input id="subject" name="subject" required aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={describedBy} autoComplete="off" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="source_channel">How it arrived</Label>
              <ChoiceSelect id="source_channel" name="source_channel" defaultValue="manual_upload" options={INTAKE_SOURCE_CHANNEL.map((c) => ({ value: c, label: label(c) }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="source_name">Mailbox or list <Optional /></Label>
              <Input id="source_name" name="source_name" placeholder="rfp@tsico.com or BidNet Direct" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="sender_name">Sender or issuer <Optional /></Label>
              <Input id="sender_name" name="sender_name" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sender_email">Sender email <Optional /></Label>
              <Input id="sender_email" name="sender_email" type="email" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="portal_name">Portal name <Optional /></Label>
              <Input id="portal_name" name="portal_name" placeholder="SaskTenders" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="portal_url">Portal link <Optional /></Label>
              <Input id="portal_url" name="portal_url" type="url" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="notes">Notes <Optional /></Label>
            <Textarea id="notes" name="notes" rows={3} placeholder="What the message said, and anything the subject line leaves out." />
            <p className="text-meta text-muted-foreground">Read by the classifier along with the subject and any attached text.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="files">Files <Optional /></Label>
            <FilePicker id="files" name="files" multiple invalid={tooBig} describedBy="files-help" onFiles={(list) => setBytes(list.reduce((n, f) => n + f.size, 0))} />
            {tooBig ? (
              <FormError id="files-help" className="text-meta">{`${formatBytes(bytes)} picked. Up to ${UPLOAD_LIMIT_MB} MB goes in one intake.`}</FormError>
            ) : (
              <p id="files-help" className="text-meta text-muted-foreground">{`Up to ${UPLOAD_LIMIT_MB} MB together. They move into the package when you convert it to an RFP.`}</p>
            )}
          </div>
          {error && (
            <FormError id="new-intake-error">
              {error}
            </FormError>
          )}
          <DialogFooter>
            <Button type="submit" pending={pending}>
              Record intake
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
