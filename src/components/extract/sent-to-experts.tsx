"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar } from "@/components/tsi/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { InMore } from "@/components/tsi/list-toolbar";
import { useHeldKeys, useUndo } from "@/components/shell/undo";
import { LinkBox } from "@/components/write/link-box";
import { monthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import type { GateAskPacket } from "./gate-ask";
import type { SendAct } from "./send-to-expert";

/** One document sent to an expert, as the Requirements page lists it. */
export interface SentDocument {
  id: string;
  title: string;
  person: { id: string; name: string };
  confirm_only: boolean;
  /** D-412: one form to fill in and send back, its copy the answer. */
  form: boolean;
  answered: number;
  total: number;
  open: number;
  /** D-271: gates they say TSI can't meet as written. */
  cannot: number;
  due_at: string | null;
  finished_at: string | null;
  finished_note: string | null;
  closed_at: string | null;
}

type DocAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; packets?: GateAskPacket[] }>;

const first = (name: string) => name.split(" ")[0];

/**
 * D-270: the files and sections sent whole to experts on this RFP, newest first, each on one line: who has it, how far
 * they are, and whether they said they're done. Close review turns their page read only; New link replaces a lost link.
 */
export function SentToExperts({ rfpId, docs, close, newLink }: { rfpId: string; docs: SentDocument[]; close?: DocAct; newLink?: SendAct }) {
  const [pending, start] = useTransition();
  const [link, setLink] = useState<{ message: string; packets: GateAskPacket[] } | null>(null);
  const [asking, setAsking] = useState<SentDocument | null>(null);
  const router = useRouter();
  const { hold } = useUndo();
  const held = useHeldKeys();
  // D-376: a closed review waits in the toolbar's More (ClosedReviewsInMore); the list keeps the reviews still open.
  const shown = docs.filter((d) => !d.closed_at && !held.includes(`expert-document:${d.id}`));
  if (!shown.length) return null;
  const run = (act: DocAct, id: string, onLink: boolean) => {
    const fd = new FormData();
    fd.set("expert_document_id", id);
    start(async () => {
      const r = await act(rfpId, fd);
      router.refresh();
      if (!r.ok) {
        if (onLink) setLink({ message: r.message, packets: [] });
        else toast.error(r.message);
        return;
      }
      if (onLink && r.packets?.length) {
        setLink({ message: r.message, packets: r.packets });
        return;
      }
      toast(r.message);
    });
  };
  // Rule 9: closing stops the expert's link, so it waits with Undo before anything is written.
  const closeHeld = (d: SentDocument) => {
    if (!close) return;
    const fd = new FormData();
    fd.set("expert_document_id", d.id);
    hold({ key: `expert-document:${d.id}`, message: `Closed ${first(d.person.name)}'s review. Their link stops working for it; answers stay.`, commit: () => close(rfpId, fd) });
  };
  return (
    <section aria-labelledby="sent-to-experts" className="flex flex-col gap-1.5">
      <h2 id="sent-to-experts" className="text-meta font-semibold text-muted-foreground">
        Sent to experts
      </h2>
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {shown.map((d) => {
          const state = d.closed_at ? "Closed" : d.form ? (d.answered ? "Sent back" : "Not sent back") : d.finished_at ? `${first(d.person.name)} is done` : d.confirm_only ? (d.cannot ? "Cannot meet this as written" : d.answered ? "Meets it" : "Waiting") : `${d.answered} of ${d.total} answered`;
          const cannot = !d.closed_at && !d.confirm_only && d.cannot ? `${d.cannot} cannot meet this as written` : null;
          return (
            <li key={d.id} data-row={d.id} className="flex flex-col gap-1 py-2 text-table sm:flex-row sm:items-center sm:gap-3">
              <span className="flex min-w-0 flex-1 items-start gap-2">
                <Avatar name={d.person.name} id={d.person.id} size="xs" decorative className="mt-0.5" />
                <span className="min-w-0">
                  <b className="line-clamp-2 font-semibold">{d.title}</b>
                  <span className="block text-meta text-muted-foreground">
                    {d.person.name}
                    {d.confirm_only ? ", only to confirm" : d.form ? ", to fill in" : ""}
                    {" · "}
                    <span className={cn(d.finished_at && !d.closed_at && "font-semibold text-foreground", d.confirm_only && d.cannot && !d.closed_at && "font-semibold text-attention")}>{state}</span>
                    {cannot && <span className="font-semibold text-attention"> · {cannot}</span>}
                    {!d.closed_at && !d.finished_at && d.due_at ? ` · due ${monthDay(d.due_at)}` : ""}
                  </span>
                  {d.finished_note && !d.closed_at && <span className="block text-meta text-pretty text-muted-foreground">&ldquo;{d.finished_note}&rdquo;</span>}
                </span>
              </span>
              {!d.closed_at && (close || newLink) && (
                <span className="flex shrink-0 gap-1 pl-6 sm:pl-0">
                  {newLink && d.open > 0 && (
                    <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setAsking(d)}>
                      New link…
                    </Button>
                  )}
                  {close && (
                    <Button type="button" size="sm" variant={d.finished_at ? "outline" : "ghost"} disabled={pending} onClick={() => closeHeld(d)}>
                      {d.form ? `Close ${first(d.person.name)}'s send` : "Close review"}
                    </Button>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <Dialog
        open={!!asking || !!link}
        onOpenChange={(o) => {
          if (o) return;
          setAsking(null);
          setLink(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          {link ? (
            <>
              <DialogHeader>
                <DialogTitle>{link.packets.length ? "New link made" : "No new link"}</DialogTitle>
                <DialogDescription className="text-pretty">{link.message}</DialogDescription>
              </DialogHeader>
              {link.packets.map((p) => (
                <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />
              ))}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setAsking(null);
                    setLink(null);
                  }}
                >
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : asking ? (
            <>
              <DialogHeader>
                <DialogTitle>A new link for {asking.person.name}?</DialogTitle>
                <DialogDescription className="text-pretty">
                  For when {first(asking.person.name)} lost theirs. Their earlier link stops working, for everything on it on every RFP; the new one opens all of it, answers kept.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAsking(null)}>
                  Cancel
                </Button>
                <Button type="button" disabled={pending} onClick={() => newLink && run(newLink, asking.id, true)}>
                  Make a new link
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * D-376 (Connor, 4 Nov): the expert reviews someone closed, behind one item in the list toolbar's More. Their pages are
 * read only and nothing on them waits on anyone, so they leave the space over the list; the dialog lists each one.
 */
export function ClosedReviewsInMore({ docs }: { docs: SentDocument[] }) {
  const [open, setOpen] = useState(false);
  const closed = docs.filter((d) => d.closed_at);
  if (!closed.length) return null;
  return (
    <>
      <InMore item={() => <DropdownMenuItem onClick={() => setOpen(true)}>Closed expert reviews ({closed.length})…</DropdownMenuItem>} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Closed expert reviews</DialogTitle>
            <DialogDescription className="text-pretty">Their links no longer open these; the answers stay on the rows.</DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col divide-y divide-border border-y border-border">
            {closed.map((d) => (
              <li key={d.id} className="flex min-w-0 items-start gap-2 py-2 text-table">
                <Avatar name={d.person.name} id={d.person.id} size="xs" decorative className="mt-0.5" />
                <span className="min-w-0">
                  <b className="line-clamp-2 font-semibold">{d.title}</b>
                  <span className="block text-meta text-muted-foreground">
                    {d.person.name} · {d.form ? (d.answered ? "Sent back" : "Not sent back") : d.confirm_only ? (d.cannot ? "Cannot meet this as written" : d.answered ? "Meets it" : "Not answered") : `${d.answered} of ${d.total} answered`} · closed {monthDay(d.closed_at!)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
