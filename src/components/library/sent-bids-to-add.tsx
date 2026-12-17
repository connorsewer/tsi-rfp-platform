"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { Card } from "@/components/tsi/card";
import { LateMark } from "@/components/tsi/deadline-chip";
import { Button } from "@/components/ui/button";
import type { SentBid } from "@/lib/library/sent-bids";
import { countGrouped } from "@/lib/format/count";
import { AddProposal, type AddProposalResult } from "./add-proposal";
import { shortDate } from "./labels";

type Add = (fd: FormData) => Promise<AddProposalResult>;
type Skip = (input: { rfp_id: string; skip: boolean }) => Promise<{ ok: boolean; message: string }>;
export type SentBidActs = { add: Add; skip: Skip };

/** How many bids show before "Show all". */
const SHOWN = 5;
/** Long enough to read the toast and press Undo. */
const UNDO_FOR = 12_000;

function Bid({ b, acts, onAdd }: { b: SentBid; acts: SentBidActs | null; onAdd: () => void }) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();
  const skip = () =>
    acts &&
    start(async () => {
      const r = await acts.skip({ rfp_id: b.rfp_id, skip: true });
      if (r.ok) offer({ message: r.message, undo: () => acts.skip({ rfp_id: b.rfp_id, skip: false }), duration: UNDO_FOR });
      else toast.error(r.message);
      router.refresh();
    });
  return (
    <li className="flex flex-col gap-2 px-4 py-3 @md:flex-row @md:items-center @md:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-table font-semibold text-pretty">{b.rfp_name}</span>
          {b.late && <LateMark size="sm" words={b.late} />}
        </p>
        <p className="text-meta text-pretty text-muted-foreground">
          {b.buyer}, sent {shortDate(b.sent_on)}, add by {shortDate(b.add_by)}
          {b.lead && `, lead ${b.lead}`}.
          {b.maybe && ` Maybe added already: the proposal for ${b.maybe.buyer} on ${shortDate(b.maybe.sent_on)}.`}
        </p>
      </div>
      {acts && (
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={onAdd}>
            {b.signet ? "Add the final" : "Add the proposal"}
          </Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={pending} pending={pending} onClick={skip}>
            Skip
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * D-566. The bids TSI sent since the Library was seeded that it does not have yet. Each opens Add a submitted
 * proposal with the buyer and the day filled in; the answers it finds then wait in From RFPs. Skip takes off a bid
 * whose proposal does not belong in the Library, with Undo; the bid itself is untouched. Nothing shows at 0.
 * D-627: one line until Show, so the bids with answers to decide come first.
 * Zoom-out step 5: a Signet bid with a receipt is listed until its final is added, and adds it with the RFP fixed.
 * D-641: each bid says the day to add it by and is marked late after it, the soonest first.
 * The one dialog sits outside the list, so its result and Undo stay after the added bid leaves it.
 */
export function SentBidsToAdd({ bids, acts, buyers }: { bids: SentBid[]; acts: SentBidActs | null; buyers: readonly string[] }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<SentBid | null>(null);
  const dialog = acts && adding && (
    <AddProposal
      key={adding.rfp_id}
      add={acts.add}
      buyers={buyers}
      open
      onOpenChange={(o) => !o && setAdding(null)}
      initial={{ buyer: adding.buyer, sent_on: adding.sent_on }}
      rfp={adding.signet ? { rfp_id: adding.rfp_id } : undefined}
    />
  );
  // The dialog stays in one place in the tree, so a bid leaving the list never closes it.
  return (
    <>
      {bids.length > 0 && <Bids bids={bids} acts={acts} all={all} setAll={setAll} open={open} setOpen={setOpen} onAdd={setAdding} />}
      {dialog}
    </>
  );
}

function Bids({ bids, acts, all, setAll, open, setOpen, onAdd }: { bids: SentBid[]; acts: SentBidActs | null; all: boolean; setAll: (f: (a: boolean) => boolean) => void; open: boolean; setOpen: (f: (o: boolean) => boolean) => void; onAdd: (b: SentBid) => void }) {
  // One line for the fold and the open panel.
  const late = bids.filter((b) => b.late).length;
  const line = `${countGrouped(bids.length, "sent bid")} ${bids.length === 1 ? "has" : "have"} no final added yet.${late ? ` ${late} ${late === 1 ? "is" : "are"} late.` : ""}`;
  const toggle = (
    <Button size="sm" variant="link" className="h-auto px-0 pointer-coarse:h-11" aria-expanded={open} aria-controls="sent-bids-to-add" onClick={() => setOpen((o) => !o)}>
      {open ? "Hide" : "Show"}
    </Button>
  );
  if (!open)
    return (
      <p className="flex flex-wrap items-center gap-x-2 px-1 text-table">
        <span>{line}</span>
        {toggle}
      </p>
    );
  const shown = all ? bids : bids.slice(0, SHOWN);
  return (
    <Card id="sent-bids-to-add" title={line} actions={toggle}>
      <ul className="@container divide-y divide-divider">
        {shown.map((b) => (
          <Bid key={b.rfp_id} b={b} acts={acts} onAdd={() => onAdd(b)} />
        ))}
      </ul>
      {bids.length > SHOWN && (
        <div className="border-t border-divider px-4 py-2">
          <Button size="sm" variant="link" className="h-auto px-0 pointer-coarse:h-11" onClick={() => setAll((a) => !a)} aria-expanded={all}>
            {all ? "Show fewer" : `Show all ${bids.length}`}
          </Button>
        </div>
      )}
    </Card>
  );
}
