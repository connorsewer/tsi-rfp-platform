"use client";

import { Inbox, Mail } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB, formatBytes } from "@/lib/ingest/upload-limits";
import { MAILBOX_CHANNELS, MAILBOX_CHANNEL_LABELS } from "@/lib/intake/mailbox/channels";
import type { MailboxActionResult } from "@/app/intake/actions";

const SELECT = "h-8 rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

const STATUS_WORD = { imported: "Imported", duplicate: "Already imported", failed: "Not imported" } as const;

/** "2 imported, 1 skipped as a duplicate, 0 failed" */
export function mailboxSummary(r: Pick<MailboxActionResult, "imported" | "duplicates" | "failed">): string {
  return `${r.imported} imported, ${r.duplicates} skipped as ${r.duplicates === 1 ? "a duplicate" : "duplicates"}, ${r.failed} failed`;
}

/**
 * The mailbox feed on /intake: Import emails takes .eml files a person saved; Check mailbox
 * pulls from the configured source (a folder today, the shared mailbox through Graph once
 * Entra access is granted). Both land rows unclassified; the classifier waits for a person.
 */
export function MailboxActions({
  source,
  importEmails,
  checkMailbox,
}: {
  /** From the server: where Check mailbox reads, or why it can't yet. */
  source: { ready: boolean; detail: string; env: string[] };
  importEmails: (formData: FormData) => Promise<MailboxActionResult>;
  checkMailbox: () => Promise<MailboxActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"upload" | "result">("upload");
  const [title, setTitle] = useState("Import emails");
  const [result, setResult] = useState<MailboxActionResult | null>(null);
  const [bytes, setBytes] = useState(0);
  const [pending, start] = useTransition();
  const [checking, startCheck] = useTransition();
  const router = useRouter();
  const tooBig = bytes > UPLOAD_LIMIT_BYTES;

  function openUpload() {
    setMode("upload");
    setTitle("Import emails");
    setResult(null);
    setBytes(0);
    setOpen(true);
  }

  function runCheck() {
    startCheck(async () => {
      const next = await checkMailbox();
      if (!next.ok) {
        toast(source.ready ? (next.error ?? "The mailbox couldn't be read.") : `${source.detail}. It will read ${source.env.join(", ")}.`);
        return;
      }
      if (next.lines.length === 0) {
        toast(`No new emails. ${next.source ?? ""}`.trim());
        return;
      }
      router.refresh();
      setResult(next);
      setTitle("Checked the mailbox");
      setMode("result");
      setOpen(true);
    });
  }

  return (
    <>
      <Button variant="outline" onClick={openUpload}>
        <Mail aria-hidden />
        Import emails
      </Button>
      <Button
        variant="outline"
        onClick={runCheck}
        disabled={checking}
        aria-busy={checking}
        title={source.ready ? source.detail : `${source.detail}. It will read ${source.env.join(", ")}.`}
      >
        <Inbox aria-hidden />
        {checking ? "Checking" : "Check mailbox"}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {mode === "upload" ? (
              <DialogDescription>
                Save the messages from Outlook as .eml files and drop them here. Each one becomes an intake item with its sender, subject, date, body and attachments. An email already
                imported is skipped.
              </DialogDescription>
            ) : (
              result?.source && <DialogDescription>{result.source}.</DialogDescription>
            )}
          </DialogHeader>

          {mode === "result" && result ? (
            <div className="grid gap-4 text-[13px]" role="status">
              <p className="font-medium">{mailboxSummary(result)}.</p>
              <ul className="grid gap-2">
                {result.lines.map((line, i) => (
                  <li key={`${line.name}-${i}`} className="grid gap-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0">
                    <span className="text-xs break-all text-muted-foreground">{line.name}</span>
                    <span>
                      <span className={line.status === "failed" ? "text-gov-contradicts" : undefined}>{STATUS_WORD[line.status]}: </span>
                      {line.intake_event_id ? (
                        <Link href={`/intake/${line.intake_event_id}`} className="text-link underline underline-offset-2" onClick={() => setOpen(false)}>
                          {line.detail}
                        </Link>
                      ) : (
                        line.detail
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {result.warnings?.map((w) => (
                <p key={w} className="text-muted-foreground">
                  {w}
                </p>
              ))}
              {result.imported > 0 && (
                <p className="text-pretty text-muted-foreground">New items are in the list, not classified yet. Open one and run the classifier, or route it by hand.</p>
              )}
              <DialogFooter>
                <Button type="button" onClick={() => setOpen(false)}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (tooBig) return;
                const formData = new FormData(event.currentTarget);
                start(async () => {
                  const next = await importEmails(formData);
                  setResult(next);
                  if (next.ok) {
                    router.refresh();
                    setTitle("Imported emails");
                    setMode("result");
                  }
                });
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="emails">Email files</Label>
                <Input
                  id="emails"
                  name="emails"
                  type="file"
                  accept=".eml,message/rfc822"
                  multiple
                  required
                  aria-describedby="emails-help"
                  aria-invalid={tooBig || undefined}
                  onChange={(e) => setBytes(Array.from(e.currentTarget.files ?? []).reduce((n, f) => n + f.size, 0))}
                  className="h-auto py-1.5 file:mr-3 file:rounded-sm file:border-0 file:bg-muted file:px-2 file:py-1 file:text-sm file:font-semibold"
                />
                <p id="emails-help" className={tooBig ? "text-xs text-gov-contradicts" : "text-xs text-muted-foreground"}>
                  {tooBig ? `${formatBytes(bytes)} picked. Up to ${UPLOAD_LIMIT_MB} MB goes in one batch.` : `.eml files, up to ${UPLOAD_LIMIT_MB} MB together.`}
                </p>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mail-channel">Where they came from</Label>
                <select id="mail-channel" name="source_channel" defaultValue="shared_mailbox" className={SELECT}>
                  {MAILBOX_CHANNELS.map((c) => (
                    <option key={c} value={c}>
                      {MAILBOX_CHANNEL_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              {result && !result.ok && (
                <p role="alert" className="text-[13px] text-gov-contradicts">
                  {result.error}
                </p>
              )}
              <DialogFooter>
                <Button type="submit" disabled={pending || tooBig} aria-busy={pending}>
                  {pending ? "Importing" : "Import emails"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
