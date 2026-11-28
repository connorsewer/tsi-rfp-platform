"use client";

import { useState } from "react";
import { Card } from "@/components/tsi/card";
import { Button } from "@/components/ui/button";
import type { SentBid } from "@/lib/library/sent-bids";
import { countGrouped } from "@/lib/format/count";
import { AddProposal, type AddProposalResult } from "./add-proposal";
import { shortDate } from "./labels";

type Add = (fd: FormData) => Promise<AddProposalResult>;

/** How many bids show before "Show all". */
const SHOWN = 5;

function Bid({ b, add, buyers }: { b: SentBid; add: Add | null; buyers: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-2 px-4 py-3 @md:flex-row @md:items-center @md:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-table font-semibold text-pretty">{b.buyer}</p>
        <p className="text-meta text-pretty text-muted-foreground">
          {b.rfp_name}, sent {shortDate(b.sent_on)}
          {b.lead && `, lead ${b.lead}`}.
          {b.maybe && ` Maybe added already: the proposal for ${b.maybe.buyer} on ${shortDate(b.maybe.sent_on)}.`}
        </p>
      </div>
      {add && (
        <>
          <Button size="sm" variant="outline" className="shrink-0 pointer-coarse:h-11" onClick={() => setOpen(true)}>
            Add the proposal
          </Button>
          <AddProposal add={add} buyers={buyers} open={open} onOpenChange={setOpen} initial={{ buyer: b.buyer, sent_on: b.sent_on }} />
        </>
      )}
    </li>
  );
}

/**
 * D-566. The bids TSI sent since the Library was seeded that it does not have yet. Each opens Add a submitted
 * proposal with the buyer and the day filled in; the answers it finds then wait in From RFPs. Nothing shows at 0.
 */
export function SentBidsToAdd({ bids, since, add, buyers }: { bids: SentBid[]; since: string; add: Add | null; buyers: readonly string[] }) {
  const [all, setAll] = useState(false);
  if (!bids.length) return null;
  const shown = all ? bids : bids.slice(0, SHOWN);
  return (
    <Card id="sent-bids-to-add" title="Sent bids to add" lead={`${countGrouped(bids.length, "bid")} sent since ${shortDate(since)} ${bids.length === 1 ? "is" : "are"} not in the Library yet.`}>
      <ul className="@container divide-y divide-divider">
        {shown.map((b) => (
          <Bid key={b.rfp_id} b={b} add={add} buyers={buyers} />
        ))}
      </ul>
      {bids.length > SHOWN && (
        <div className="border-t border-divider px-4 py-2">
          <Button size="sm" variant="link" className="h-auto px-0" onClick={() => setAll((a) => !a)} aria-expanded={all}>
            {all ? "Show fewer" : `Show all ${bids.length}`}
          </Button>
        </div>
      )}
    </Card>
  );
}
