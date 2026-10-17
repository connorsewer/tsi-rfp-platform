"use client";

import { ChoiceSelect } from "@/components/tsi/choice-select";
import { ChevronDown, Inbox, Mail, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB, formatBytes } from "@/lib/ingest/upload-limits";
import { FilePicker } from "@/components/tsi/file-picker";
import { usd } from "@/lib/format/money";
import { MAILBOX_CHANNELS, MAILBOX_CHANNEL_LABELS } from "@/lib/intake/mailbox/channels";
import { classifyWaiting, type MailboxActionResult } from "@/app/intake/actions";
import { FormError } from "@/components/tsi/form-error";
import { focusMissing } from "@/components/tsi/submit-button";
import { Tip } from "@/components/tsi/tip";
import { TextLink } from "@/components/tsi/text-link";


const STATUS_WORD = { imported: "Imported", duplicate: "Already imported", failed: "Not imported" } as const;

/** "2 imported, 1 skipped as a duplicate, 0 failed" */
function mailboxSummary(r: Pick<MailboxActionResult, "imported" | "duplicates" | "failed">): string {
  return `${r.imported} imported, ${r.duplicates} skipped as ${r.duplicates === 1 ? "a duplicate" : "duplicates"}, ${r.failed} failed`;
}

const about = (n: number) => (n < 0.01 ? "Under $0.01" : `About ${usd(n)}`);

/**
 * The mailbox feed on /intake, in one "Mailbox" menu beside New intake: Import
 * emails takes .eml files a person saved; Check mailbox pulls from the configured source (a
 * folder today, the shared mailbox through Graph once Entra access is granted); Read the unread
 * runs the paid classifier over what arrived unread, with its cost shown first.
 */
export function MailboxActions({
  source,
  importEmails,
  checkMailbox,
  unread = 0,
  perItemUsd = null,
}: {
  /** From the server: where Check mailbox reads, or why it can't yet. */
  source: { ready: boolean; detail: string; env: string[] };
  importEmails: (formData: FormData) => Promise<MailboxActionResult>;
  /** A refusal (a viewer, say) carries no lines; it reads as the mailbox not being read. */
  checkMailbox: () => Promise<MailboxActionResult | { ok: false; error?: string; message?: string }>;
  /** Open items with no reading yet, including ones the provider refused. */
  unread?: number;
  /** What one classifier read costs, about. */
  perItemUsd?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"upload" | "result">("upload");
  const [title, setTitle] = useState("Import emails");
  const [result, setResult] = useState<MailboxActionResult | null>(null);
  const [bytes, setBytes] = useState(0);
  const [pending, start] = useTransition();
  const [checking, startCheck] = useTransition();
  const [reading, startRead] = useTransition();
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
      if (!next.ok || !("lines" in next)) {
        toast(source.ready ? (("message" in next ? next.message : undefined) ?? next.error ?? "The mailbox couldn't be read.") : `${source.detail}. It will read ${source.env.join(", ")}.`);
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

  function readUnread() {
    startRead(async () => {
      const r = await classifyWaiting();
      toast(("notice" in r ? r.notice : undefined) ?? "Reading.");
      window.setTimeout(() => router.refresh(), 4000);
    });
  }

  const busy = checking || reading;
  const cost = perItemUsd === null ? null : about(perItemUsd * unread);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" pending={busy} aria-label="Mailbox" />}>
          {!busy && <Inbox aria-hidden />}
          {/* A phone keeps the icon and the chevron; the primary and New intake keep the row. */}
          <span className="@max-xl:sr-only">Mailbox</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-56">
          <DropdownMenuItem onClick={openUpload}>
            <Mail aria-hidden />
            Import emails…
          </DropdownMenuItem>
          <Tip text={source.ready ? source.detail : `${source.detail}. It will read ${source.env.join(", ")}.`}><DropdownMenuItem onClick={runCheck}>
            <Inbox aria-hidden />
            Check mailbox
          </DropdownMenuItem></Tip>
          {unread > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={readUnread}>
                <Sparkles aria-hidden />
                Read the {unread} unread
                {cost && <DropdownMenuShortcut className="pl-4 tracking-normal">{cost}</DropdownMenuShortcut>}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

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
            <div className="grid gap-4 text-table" role="status">
              <p className="font-semibold">{mailboxSummary(result)}.</p>
              <ul className="grid gap-2">
                {result.lines.map((line, i) => (
                  <li key={`${line.name}-${i}`} className="grid gap-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0">
                    <span className="text-meta break-all text-muted-foreground">{line.name}</span>
                    <span>
                      {line.status === "failed" ? <FormError inline quiet>{STATUS_WORD[line.status]}:</FormError> : <span>{STATUS_WORD[line.status]}:</span>}{" "}
                      {line.intake_event_id ? (
                        <TextLink inline href={`/intake/${line.intake_event_id}`} onClick={() => setOpen(false)}>
                          {line.detail}
                        </TextLink>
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
                if (pending) return;
                // Import stays live; over the limit, the line under the files already says why and focus goes to them.
                if (tooBig) return void focusMissing(event.currentTarget);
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
                <FilePicker
                  id="emails"
                  name="emails"
                  accept=".eml,message/rfc822"
                  multiple
                  required
                  label="Choose email files"
                  describedBy="emails-help"
                  invalid={tooBig}
                  onFiles={(list) => setBytes(list.reduce((n, f) => n + f.size, 0))}
                />
                {tooBig ? (
                  <FormError id="emails-help" className="text-meta">{`${formatBytes(bytes)} picked. Up to ${UPLOAD_LIMIT_MB} MB goes in one batch.`}</FormError>
                ) : (
                  <p id="emails-help" className="text-meta text-muted-foreground">{`.eml files, up to ${UPLOAD_LIMIT_MB} MB together.`}</p>
                )}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mail-channel">Where they came from</Label>
                <ChoiceSelect id="mail-channel" name="source_channel" defaultValue="shared_mailbox" options={MAILBOX_CHANNELS.map((c) => ({ value: c, label: MAILBOX_CHANNEL_LABELS[c] }))} />
              </div>
              {result && !result.ok && (
                <FormError>
                  {result.error}
                </FormError>
              )}
              <DialogFooter>
                <Button type="submit" pending={pending}>
                  Import emails
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
