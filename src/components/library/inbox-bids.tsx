"use client";

import { useEffect, useState } from "react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { monthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { AddProposal, type AddProposalResult } from "./add-proposal";
import { bidHref } from "@/lib/library/inbox-bids";

/** A bid as the list shows it: the counts are the server's, the same ones that draw its cards. */
export interface BidRow {
  key: string;
  name: string;
  sent_at: string | null;
  count: number;
}


/**
 * D-627. The bids with answers to decide, one line each, newest sent first. The open bid is marked; picking a row
 * opens its answers below and the list stays on screen, as tabs do. Back goes to the bid picked before.
 */
export function BidList({ bids, open }: { bids: readonly BidRow[]; open: string | null }) {
  if (!bids.length) return null;
  return (
    <Card id="inbox-bids" title="Bids" as="div" attrs={{ role: "navigation" }}>
      <ul className="flex flex-col divide-y divide-divider">
        {bids.map((b) => {
          const on = b.key === open;
          return (
            <li key={b.key}>
              <Link
                href={bidHref(b.key)}
                aria-current={on ? "page" : undefined}
                className={cn("flex min-h-11 items-center gap-3 px-3 text-table hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2", on && "bg-selection/40 font-semibold")}
              >
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                {b.sent_at && <span className="hidden shrink-0 text-meta text-muted-foreground sm:inline">Sent {monthDay(b.sent_at)}</span>}
                <span className="w-10 shrink-0 text-right tabular-nums">{b.count.toLocaleString("en-US")}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * The page opened a bid it was not given (the newest): the address names it now, without a navigation (a redirect
 * from the streamed page lands late), so a revalidate after its last answer is decided keeps it open for Undo.
 */
export function NameOpenBid({ bidKey }: { bidKey: string }) {
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("bid")) window.history.replaceState(null, "", bidHref(bidKey, false) + window.location.hash);
  }, [bidKey]);
  return null;
}

/** The open bid after its last answer was decided: it stays, named, so Undo puts the answers back here. */
export function BidDone({ name, next }: { name: string | null; next: BidRow | null }) {
  return (
    <Card>
      <p className="flex flex-wrap items-baseline gap-x-2 px-4 py-3 text-table text-pretty">
        <span>{name ? `${name}: all answers are decided.` : "All answers here are decided."}</span>
        {next && <TextLink href={bidHref(next.key)}>Next bid: {next.name}</TextLink>}
      </p>
    </Card>
  );
}

/**
 * The decisions that are not one bid's (figures to update, repeated edits, batches approved by others), on one line
 * under the list. Only those with a count show; each opens in place.
 */
export function AlsoWaiting({ parts }: { parts: ReadonlyArray<{ key: string; line: string; body: React.ReactNode; hash?: string }> }) {
  const [open, setOpen] = useState<string | null>(null);
  // A link to a folded section (an answer's "Also in Approved by others") opens it.
  useEffect(() => {
    const follow = () => {
      const p = parts.find((x) => x.hash && `#${x.hash}` === window.location.hash);
      if (p) setOpen(p.key);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [parts]);
  if (!parts.length) return null;
  const shown = parts.find((p) => p.key === open);
  return (
    <div className="flex flex-col gap-card-gap">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-table">
        {parts.map((p) => (
          <Button key={p.key} size="sm" variant="link" className="h-auto px-0 pointer-coarse:h-11" aria-expanded={open === p.key} onClick={() => setOpen((o) => (o === p.key ? null : p.key))}>
            {p.line}
          </Button>
        ))}
      </p>
      {shown?.body}
    </div>
  );
}

/** D-625. The page's main act: any submitted proposal, not only a bid the list names. */
export function AddSubmittedProposal({ add, buyers }: { add: (fd: FormData) => Promise<AddProposalResult>; buyers: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Add a submitted proposal</Button>
      <AddProposal add={add} buyers={buyers} open={open} onOpenChange={setOpen} />
    </>
  );
}
