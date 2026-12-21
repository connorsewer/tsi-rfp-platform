"use client";

import { bidHref } from "@/lib/library/inbox-bids";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useUndo } from "@/components/shell/undo";
import { useId, useState, useTransition } from "react";
import { proposalAddedBefore, undoInboxDecision } from "@/app/content/actions";
import { undoBulk } from "@/app/content/bulk-actions";
import { DatePicker } from "@/components/tsi/date-picker";
import { FilePicker } from "@/components/tsi/file-picker";
import { FormError } from "@/components/tsi/form-error";
import { FormField } from "@/components/tsi/form-field";
import { RecordsAs } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { TextLink } from "@/components/tsi/text-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { AddedBeforeNote } from "@/lib/library/proposal-read-again";
import { PROPOSAL_TYPES } from "@/lib/library/upload-types";

/** D-380: `lines` and `batch_ids` come back when the person said TSI approved it before it was sent. D-533: `found` says what the reader found and left out. */
export type AddProposalResult = { ok: boolean; message: string; found?: string; lines?: string[]; batch_ids?: string[]; held?: Held[]; bid_key?: string; read_again?: { batch_id: string | null }; final?: { batch_id: string | null } };
type Held = { id: string; title: string; why: string };
const HELD_SHOWN = 5;
type AddProposal = (fd: FormData) => Promise<AddProposalResult>;

/**
 * D-254. Add a proposal TSI sent outside Signet: the final response (Word, Excel or PDF, D-533), the
 * buyer and the day it went. Signet splits it into answers and matches each to the library; what it found shows here,
 * and the new and reworded answers wait in From RFPs for a person to decide.
 *
 * D-380, D-643: "Approve as sent", shown to a writer (`approver`) and checked unless they uncheck it, makes the press
 * the person's approval of the new answers, the newer wordings and the undecided entries it repeats, under their name;
 * the checks still hold what they flag, and the result names those entries. It offers one Undo for every approval it made.
 *
 * D-626: a file added before is read again, never refused. Choosing it says when it was added and the button reads
 * "Read again"; the result names what changed, with one Undo for the read.
 *
 * Zoom-out step 5: `rfp` fixes the bid. The final the team submitted for it needs no buyer, date or approval,
 * and the result says how many answers changed in Word, with one Undo for the add.
 */

/** The file's SHA-256, as the server keys an added proposal. */
async function checksumOf(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function AddProposal({
  add,
  buyers,
  approver = null,
  open,
  onOpenChange,
  initial,
  rfp,
}: {
  add: AddProposal;
  buyers: readonly string[];
  approver?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** D-566: a sent bid the Library lacks fills in its buyer and the day it went. */
  initial?: { buyer: string; sent_on: string };
  /** The Signet bid this file is the final of. */
  rfp?: { rfp_id: string };
}) {
  const router = useRouter();
  const { offer } = useUndo();
  const [file, setFile] = useState<File | null>(null);
  const [before, setBefore] = useState<{ of: File; note: AddedBeforeNote } | null>(null);
  const [readAgain, setReadAgain] = useState<string | null>(null);
  const [buyer, setBuyer] = useState(initial?.buyer ?? "");
  const [sentOn, setSentOn] = useState(initial?.sent_on ?? "");
  const [approved, setApproved] = useState(approver !== null);
  const [found, setFound] = useState<string | null>(null);
  const [bidKey, setBidKey] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [batches, setBatches] = useState<string[]>([]);
  const [held, setHeld] = useState<Held[]>([]);
  const [undone, setUndone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // A fresh picker per opening, so a closed dialog forgets the file it held.
  const [round, setRound] = useState(0);
  const ids = { file: useId(), buyers: useId(), approved: useId() };

  const reset = () => {
    setFile(null);
    setBefore(null);
    setReadAgain(null);
    setBuyer(initial?.buyer ?? "");
    setSentOn(initial?.sent_on ?? "");
    setApproved(approver !== null);
    setFound(null);
    setBidKey(null);
    setLines([]);
    setBatches([]);
    setHeld([]);
    setUndone(null);
    setError(null);
    setDone(null);
    setRound((r) => r + 1);
  };
  const close = (next: boolean) => {
    if (pending) return;
    // A read again's Undo outlives the dialog: closing hands it to the shared Undo, with the same words.
    if (!next && readAgain && done) {
      const batch_id = readAgain;
      offer({ message: done, undo: () => undoInboxDecision({ batch_id }) });
    }
    onOpenChange(next);
    if (!next) reset();
  };

  // Only the note for the file now chosen: a slow check of an earlier choice never labels this one.
  const again = before && before.of === file ? before.note : null;
  const choose = (f: File | null) => {
    setFile(f);
    if (!f) return;
    void checksumOf(f)
      .then(proposalAddedBefore)
      .then((note) => setBefore(note ? { of: f, note } : null))
      .catch(() => setBefore(null));
  };

  // D-100: the submit stays live; pressed early, this line says what's still needed.
  const missing = !file
    ? "Choose the response file first."
    : again || rfp
      ? null
      : !buyer.trim()
      ? "Say which buyer it went to."
      : approved && !sentOn
        ? "Give the date it was sent. The approval names that date."
        : null;
  const submit = () => {
    if (!file || pending || missing) return;
    const fd = new FormData();
    fd.set("file", file);
    fd.set("buyer", buyer);
    fd.set("sent_on", sentOn);
    if (rfp) fd.set("rfp_id", rfp.rfp_id);
    else if (approved && !again) fd.set("approved_before_sent", "1");
    setError(null);
    start(async () => {
      const r = await add(fd);
      if (!r.ok) return setError(r.message);
      setDone(r.message);
      setReadAgain(r.read_again?.batch_id ?? r.final?.batch_id ?? null);
      setFound(r.found ?? null);
      setBidKey(r.bid_key ?? null);
      setLines(r.lines ?? []);
      setBatches(r.batch_ids ?? []);
      setHeld(r.held ?? []);
      router.refresh();
    });
  };
  const undo = () => {
    if (pending) return;
    if (readAgain) {
      const batch_id = readAgain;
      return start(async () => {
        const r = await undoInboxDecision({ batch_id });
        if (!r.ok) return setError(r.message);
        setReadAgain(null);
        setUndone(r.message);
        router.refresh();
      });
    }
    if (!batches.length) return;
    start(async () => {
      let left = batches;
      for (const b of batches) {
        const r = await undoBulk(b);
        // Each batch undone leaves the list, so pressing Undo again only retries what is left.
        if (!r.ok) {
          setBatches(left);
          return setError(r.message);
        }
        left = left.filter((x) => x !== b);
      }
      setBatches([]);
      setUndone("The approvals are taken back.");
      router.refresh();
    });
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        {done ? (
          <div className="grid min-w-0 gap-4">
            <DialogHeader>
              <DialogTitle>{done.startsWith("Read again") ? "Read again" : rfp ? "Final added" : "Proposal added"}</DialogTitle>
              <DialogDescription className="text-table text-pretty">{done}</DialogDescription>
            </DialogHeader>
            {found && <p className="text-table text-pretty text-muted-foreground">{found}</p>}
            {lines.length > 0 && (
              <ul className="grid list-disc gap-1 pl-5 text-table text-pretty">
                {lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
            {held.length > 0 && (
              <div className="grid gap-1 text-table">
                <p>Open each entry to check it:</p>
                <ul className="grid list-disc gap-1 pl-5 text-pretty">
                  {held.slice(0, HELD_SHOWN).map((h) => (
                    <li key={h.id}>
                      <TextLink href={`/content/${h.id}`} onClick={() => close(false)} inline>
                        {h.title}
                      </TextLink>
                      : {h.why}
                    </li>
                  ))}
                </ul>
                {held.length > HELD_SHOWN && <p className="text-muted-foreground">and {held.length - HELD_SHOWN} more</p>}
              </div>
            )}
            {undone && <p className="text-table text-pretty">{undone}</p>}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              {(batches.length > 0 || readAgain) && (
                <Button type="button" variant="outline" onClick={undo} pending={pending}>
                  Undo
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Close
              </Button>
              <Link href={bidKey ? bidHref(`bid:${bidKey}`) : "/content/inbox"} onClick={() => close(false)} className={buttonVariants()}>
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
              <DialogTitle>{rfp ? "Add the final you submitted" : "Add a submitted proposal"}</DialogTitle>
              <DialogDescription className="text-table text-pretty">
                {approved ? "Answers it adds or repeats become approved entries under your name." : "No library entry changes until you decide."}
              </DialogDescription>
            </DialogHeader>
            <FormField label="Final response" hint={again ? (again.reading ? "Still being read. It joins From RFPs when it is done." : `Added ${again.added_on}.`) : rfp ? "The Word, Excel or PDF file you submitted. Pricing is left out." : "The Word, Excel or PDF file TSI sent. Pricing is left out."}>
              <FilePicker key={round} id={ids.file} name="file" accept={PROPOSAL_TYPES.join(",")} label="Choose the file" onFiles={(files) => choose(files[0] ?? null)} />
            </FormField>
            {!again && !rfp && (
              <div className="grid gap-4">
              <FormField label="Buyer">
                <Input value={buyer} onChange={(e) => setBuyer(e.target.value)} list={buyers.length ? ids.buyers : undefined} autoComplete="off" placeholder="Denver Health" />
              </FormField>
              <FormField label="Date sent" optional={!approved} hint={approved ? undefined : "Empty uses the day the file was last saved."}>
                <DatePicker value={sentOn} onChange={setSentOn} className="w-full" />
              </FormField>
            </div>
            )}
            {buyers.length > 0 && (
              <datalist id={ids.buyers}>
                {buyers.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            )}
            {approver !== null && !again && !rfp && (
              <div className="flex flex-col gap-0.5">
                <label htmlFor={ids.approved} className="flex min-h-11 items-center gap-2.5 text-table">
                  <Checkbox id={ids.approved} checked={approved} onCheckedChange={(v) => setApproved(v === true)} />
                  Approve as sent
                </label>
                {!approved && <p className="pl-6.5 text-meta text-muted-foreground">Added unreviewed.</p>}
              </div>
            )}
            {error && <FormError>{error}</FormError>}
            <DialogFooter className="sm:flex-wrap">
              <Button type="button" variant="outline" onClick={() => close(false)} disabled={pending}>
                Cancel
              </Button>
              <SubmitButton missing={missing} pending={pending} primary={false} hintBefore className="max-sm:order-last">
                {again ? (again.ai_usd != null ? `Read again (about $${again.ai_usd.toFixed(2)})` : "Read again") : rfp ? "Add the final" : approved ? "Add and approve" : "Add proposal"}
              </SubmitButton>
              {/* Directly under the button: on a phone's reversed column the button goes last (top) and this sits
                  between it and Cancel; on a wider row this is its own line under the buttons. */}
              {approved && approver !== null && <RecordsAs actorName={approver} className="basis-full text-meta sm:order-last sm:text-right" />}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
