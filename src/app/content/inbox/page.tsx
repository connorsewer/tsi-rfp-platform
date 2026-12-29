import { Inbox } from "lucide-react";
import { InboxRead, InboxReview } from "@/components/library/inbox-review";
import { CompareEditsItem, RepeatedEdits } from "@/components/library/repeated-edits";
import { FactEdits } from "@/components/library/fact-edits";
import { LoopHealthCard } from "@/components/library/loop-health";
import { OthersApprovals } from "@/components/library/others-approvals";
import { loopHealth } from "@/lib/library/loop-health";
import { lastSweep } from "@/lib/retrieve/sweep";
import { TakenFromRfps } from "@/components/library/taken-from-rfps";
import { assignOwner } from "@/app/content/[id]/actions";
import { batchSummary, othersApprovals, takenFromRfps } from "@/lib/library/carry";
import { actorId } from "@/lib/shell/me";
import { countGrouped } from "@/lib/format/count";
import { shortDate } from "@/components/library/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { editProposals } from "@/lib/library/edit-proposals";
import { factEdits } from "@/lib/facts/edits";
import { approvalsAwaitingReceipt, asShown, inboxReadEstimate, libraryInbox } from "@/lib/library/inbox";
import { FROM_RFPS_SENTENCE } from "@/lib/library/from-rfps";
import { countLocale } from "@/lib/format/count";
import { addProposal, compareEdits, confirmCarried, decideFactEditsAction, decideInboxCandidate, decideInboxCandidates, decideRepeatedEdit, readInboxWithJev, skipSentBid, undoCarried, undoInboxDecision } from "../actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { WhoCan } from "@/components/shell/who-can";
import { LibraryDownloadItems } from "@/components/library/library-downloads";
import { SentBidsToAdd } from "@/components/library/sent-bids-to-add";
import { knownBuyers, sentBidsToAdd } from "@/lib/library/sent-bids";
import { inboxBids, openBidKey } from "@/lib/library/inbox-bids";
import { bidName, bidRow } from "@/lib/library/inbox-bid-name";
import { AddSubmittedProposal, AlsoWaiting, BidList, NameOpenBid } from "@/components/library/inbox-bids";

export const metadata = { title: "From RFPs · Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-028. Answers approved on RFPs and answers SMEs sent, offered back to the library. A person
 * adds each one, updates the close entry with it, or dismisses it. Nothing enters on its own.
 * Above them, the edits people made to an entry's words on more than one RFP.
 * D-123: first, answers that state a registry fact differently, with the edit that fixes each.
 * D-226: last, the versions the library took on its own from owners' approvals on RFPs, with Take back.
 * Step 5: first, other people's approvals the viewer can confirm for the library, a batch per person and RFP.
 * D-566: an RFP's approved answers come here once its submission receipt names them, never while the bid is drafted.
 * D-566 PR B: first, the bids sent since the Library was seeded that it does not have, each with Add the proposal.
 * D-627: a list of bids, one open at a time (`?bid=`, else the newest, opened in place and named in the address by
 * NameOpenBid, since a redirect after content/loading.tsx streams lands late); the other decisions fold to one line
 * under the list. A bid whose answers are all decided stays open, so Undo puts them back in view.
 */
export default async function LibraryInboxPage({ searchParams }: PageProps<"/content/inbox">) {
  const asked = (await searchParams).bid;
  await showViewerTimes();
  // A viewer sees what is waiting; deciding it is a writer's.
  const canWrite = await seesWriterEdits();
  const db = getDb();
  const { open, unread, in_library } = libraryInbox(db);
  const { proposals, swept_at } = editProposals(db);
  const facts = factEdits(db);
  const factCount = facts.reduce((n, g) => n + g.edits.length, 0);
  const taken = takenFromRfps(db);
  const batches = canWrite ? othersApprovals(db, await actorId(), { fresh: false }) : [];
  const sweep = lastSweep(db);
  const sent = sentBidsToAdd(db);
  const buyers = canWrite ? knownBuyers(db) : [];
  const bids = inboxBids(open);
  const bidKey = openBidKey(bids, typeof asked === "string" ? bidRow(db, asked) : null);
  const picked = bids.find((b) => b.key === bidKey) ?? null;
  const rows = bids.map((b) => ({ key: b.key, name: b.name, sent_at: b.sent_at, count: b.items.length }));
  const lastRead = sweep?.report.contradictions ? { at: sweep.at, read: sweep.report.contradictions } : null;
  const waiting = open.length + proposals.length + factCount;
  const awaiting = approvalsAwaitingReceipt(db);
  // D-581: empty, the page names the bid whose receipt would fill it (latest due first); with none, it links nowhere.
  const [next, ...moreNext] = awaiting.filter((b) => b.receipt_next);
  const lists = waiting > 0 || taken.length > 0 || batches.length > 0 || sent.length > 0;
  const parts = [
    open.length ? `${countGrouped(open.length, "answer")} to decide${bids.length > 1 ? ` in ${countGrouped(bids.length, "bid")}` : ""}` : null,
    factCount ? countGrouped(factCount, "figure") + " to update" : null,
    proposals.length ? countGrouped(proposals.length, "repeated edit") : null,
  ].filter(Boolean);
  return (
    <PageFrame width="full">
      <PageHeader
        title="From RFPs"
        primary={canWrite ? <AddSubmittedProposal add={addProposal} buyers={buyers} /> : undefined}
        // D-618: one menu; the downloads only beside a list.
        more={
          canWrite || lists ? (
            <>
              {canWrite && <CompareEditsItem again={!!swept_at} compare={compareEdits} />}
              {lists && <LibraryDownloadItems tab="inbox" />}
            </>
          ) : undefined
        }
        meta={
          [
            waiting || in_library ? (parts.length ? parts.join(" · ") : "Nothing to decide") : null,
            in_library > 0 ? `${countGrouped(in_library, "approved answer")} already in the library word for word` : null,
            swept_at ? `Edits to drafted answers compared ${shortDate(swept_at)}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined
        }
      />
      <SentBidsToAdd bids={sent} acts={canWrite ? { add: addProposal, skip: skipSentBid } : null} buyers={buyers} />
      {waiting && !canWrite ? (
        <WhoCan action="app/content/actions.ts decideInboxCandidate" act="add these answers to the library, update entries with them or dismiss them" />
      ) : waiting || batches.length || bidKey ? (
        <>
          <BidList bids={rows} open={bidKey} />
          {bidKey && typeof asked !== "string" && <NameOpenBid bidKey={bidKey} />}
          <AlsoWaiting
            parts={[
              factCount ? { key: "facts", line: `${countGrouped(factCount, "figure")} to update`, body: <FactEdits groups={facts} decide={decideFactEditsAction} /> } : null,
              proposals.length ? { key: "edits", line: countGrouped(proposals.length, "repeated edit"), body: <RepeatedEdits proposals={proposals} decide={decideRepeatedEdit} /> } : null,
              batches.length
                ? { key: "others", hash: "others-approvals", line: `${countGrouped(batches.length, "batch", "batches")} approved by others`, body: <OthersApprovals batches={batches} summaries={batches.map((b) => batchSummary(b.items))} confirm={confirmCarried} /> }
                : null,
            ].filter((p) => p !== null)}
          />
          <div id="bid-answers" className="scroll-mt-4">
            {bidKey && (
              // Kept for a bid whose answers are all decided, so it can name the bid and its Undo puts them back here.
              <InboxReview
                key={bidKey}
                candidates={picked?.items.map(asShown) ?? []}
                decide={decideInboxCandidate}
                decideMany={decideInboxCandidates}
                undo={undoInboxDecision}
                batched={new Set(batches.flatMap((b) => b.items.map((i) => `response_item:${i.response_item_id}`)))}
                lead={
                  unread > 0 && <InboxRead unread={unread} estimate={inboxReadEstimate(db)} read={readInboxWithJev} />
                }
                done={{ name: picked ? picked.name : bidName(db, bidKey), next: rows.find((r) => r.key !== bidKey) ?? null }}
              />
            )}
          </div>
        </>
      ) : taken.length || batches.length || sent.length ? null : (
        <EmptyState icon={Inbox} hue="orchid"
          variant="panel"
          title="Nothing waiting"
          // With a bid to name, its line and link are the useful part; the sentence of who reaches the page stays in Help.
          body={
            next ? (
              <>
                {next.name} has {countLocale(next.approved, "approved answer")} that {next.approved === 1 ? "joins" : "join"} when its receipt is recorded
                {moreNext.length > 0 ? `, and ${countLocale(moreNext.length, "more bid")} ${moreNext.length === 1 ? "waits" : "wait"} the same way.` : "."}
              </>
            ) : (
              FROM_RFPS_SENTENCE
            )
          }
          action={next && canWrite ? <TextLink href={`/rfps/${next.rfp_id}/submission`}>Record the receipt</TextLink> : undefined}
        />
      )}
      <TakenFromRfps taken={taken} undo={undoCarried} setOwner={assignOwner} canWrite={canWrite} />
      <LoopHealthCard health={loopHealth(db)} lastRead={lastRead} />
    </PageFrame>
  );
}
