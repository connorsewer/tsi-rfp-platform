"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { INTAKE_SOURCE_CHANNEL } from "@/lib/domain/enums";
import { createIntake } from "@/app/intake/actions";
import { UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB, formatBytes } from "@/lib/ingest/upload-limits";

const SELECT = "h-8 rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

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
      <DialogTrigger id="new-intake" render={<Button />}>
        New intake <KbdHint onDark>N</KbdHint>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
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
              <select id="source_channel" name="source_channel" defaultValue="manual_upload" className={SELECT}>
                {INTAKE_SOURCE_CHANNEL.map((channel) => (
                  <option key={channel} value={channel}>{label(channel)}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="source_name">Mailbox or list it came through <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="source_name" name="source_name" placeholder="rfp@tsico.com or BidNet Direct" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="sender_name">Sender or issuer <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="sender_name" name="sender_name" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sender_email">Sender email <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="sender_email" name="sender_email" type="email" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="portal_name">Portal name <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="portal_name" name="portal_name" placeholder="SaskTenders" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="portal_url">Portal link <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="portal_url" name="portal_url" type="url" autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="notes">Notes <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="notes" name="notes" rows={3} placeholder="What the message said, and anything the subject line leaves out." />
            <p className="text-xs text-muted-foreground">Read by the classifier along with the subject and any attached text.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="files">Files <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="files" name="files" type="file" multiple aria-invalid={tooBig || undefined} aria-describedby="files-help" onChange={(e) => setBytes(Array.from(e.currentTarget.files ?? []).reduce((n, f) => n + f.size, 0))} className="h-auto py-1.5 file:mr-3 file:rounded-sm file:border-0 file:bg-muted file:px-2 file:py-1 file:text-sm file:font-semibold" />
            <p id="files-help" className={tooBig ? "text-xs text-gov-contradicts" : "text-xs text-muted-foreground"}>
              {tooBig ? `${formatBytes(bytes)} picked. Up to ${UPLOAD_LIMIT_MB} MB goes in one intake.` : `Up to ${UPLOAD_LIMIT_MB} MB together. They move into the package when you convert it to an RFP.`}
            </p>
          </div>
          {error && (
            <p id="new-intake-error" role="alert" className="text-[13px] text-gov-contradicts">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending || tooBig} aria-busy={pending}>
              {pending ? "Recording" : "Record intake"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
