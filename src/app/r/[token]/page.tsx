import type { Metadata } from "next";
import type { ReactNode } from "react";
import { formatDeadline } from "@/components/rfp/dates";
import { getDb, type Db } from "@/lib/domain/db";
import { resolveReviewLink } from "@/lib/review/review-links";
import { reviewPacketFor } from "@/lib/review/review-packet";
import { RECHECK_ASK, packetEntries, packetEntryPath, type PacketEntry } from "@/lib/library/recheck-packets";
import { Frame, LockedBanner, Notice } from "./frame";
import { linkLocked } from "@/lib/review/link-guard";
import { Card } from "@/components/tsi/card";
import { ReviewEntry } from "./entry-view";
import { ExpertLinkPage, ExpertPageLink } from "./expert-link-view";
import { headers } from "next/headers";
import { isLinkPreview, markPageOpened, pageLapsed } from "@/lib/review/expert-page";
import { deskByToken, pageByToken } from "@/lib/review/review-links";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
// The token is the credential: keep it out of search indexes and out of Referer headers.
export const metadata: Metadata = { title: "Review request · TSI", description: "A review request from TSI.", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * D-018 review links and D-029/D-048 packets. `/r/<token>` is either one entry's own link, which
 * opens that entry and nothing else, or a packet's link. A packet's link lists its entries, and
 * `/r/<packet>?entry=<i>` opens entry i with the way back to the list and on to the next (D-125). D-212: an expert's
 * one link for an RFP lists their questions and answer reviews on it; `?entry=<id>` opens one. D-273: their one
 * link across RFPs lists the same, for every RFP.
 */
export default async function ReviewLinkPage({ params, searchParams }: PageProps<"/r/[token]">) {
  await showViewerTimes();
  const { token } = await params;
  const { entry, doc, file: fileParam, rfp: rfpParam } = await searchParams;
  // D-337: the file an expert sent on this page, and on a person's page the RFP card it was sent from.
  const file = typeof fileParam === "string" ? fileParam : null;
  const rfp = typeof rfpParam === "string" ? rfpParam : null;
  const db = getDb();
  // D-341: a browser signed in to Signet as someone else sees the page without its answer boxes.
  const locked = await linkLocked(db, token);
  const banner = locked && (
    <LockedBanner text={locked.text}>
      {deskByToken(db, token) || pageByToken(db, token) ? (
        <a href={`/people/${locked.person_id}/expert-page`} className={cn(LINK_ALONE, "text-table")}>
          See their page in Signet
        </a>
      ) : null}
    </LockedBanner>
  );
  const withBanner = (view: ReactNode) => (
    <>
      {banner}
      {view}
    </>
  );
  const link = resolveReviewLink(db, token);
  if (link.state !== "unknown") return withBanner(<ReviewEntry db={db} token={token} link={link} file={file} locked={locked?.text} />);

  // D-212: an expert's one link for an RFP lists everything routed to them on it.
  const desk = deskByToken(db, token);
  if (desk) return withBanner(<ExpertLinkPage db={db} desk={desk} token={token} entry={typeof entry === "string" ? entry : null} doc={typeof doc === "string" ? doc : null} file={file} locked={locked?.text} />);

  // D-273: an expert's one link across RFPs lists everything routed to them, RFP by RFP.
  const page = pageByToken(db, token);
  // D-341: People shows when the expert last opened it. A TSI person on someone else's link is not them,
  // and neither is a link preview.
  if (page && page.status === "open" && !pageLapsed(page) && !locked && !isLinkPreview((await headers()).get("user-agent"))) markPageOpened(db, page);
  if (page) return withBanner(<ExpertPageLink db={db} page={page} token={token} entry={typeof entry === "string" ? entry : null} doc={typeof doc === "string" ? doc : null} file={file} rfp={rfp} locked={locked?.text} />);

  const entries = packetEntries(db, token);
  if (!entries.length) {
    return (
      <Frame>
        <Notice title="This review link does not match an open request.">Ask the person who sent it.</Notice>
      </Frame>
    );
  }
  const index = typeof entry === "string" && /^\d{1,3}$/.test(entry) ? Number(entry) : null;
  const picked = index === null ? undefined : entries.find((e) => e.index === index);
  if (picked && picked.link.state !== "unknown") return withBanner(<ReviewEntry db={db} token={picked.token} link={picked.link} nav={{ packet: token, entries, index: picked.index }} locked={locked?.text} />);
  return withBanner(<PacketIndex db={db} packet={token} entries={entries} />);
}

/** D-029. The packet link: who it's for, and each entry with whether it's done. */
function PacketIndex({ db, packet, entries }: { db: Db; packet: string; entries: PacketEntry[] }) {
  const first = entries[0].link;
  const request = first.state === "unknown" ? null : first.request;
  const reviewer = request ? (reviewPacketFor(db, request).reviewer?.name ?? "the named reviewer") : "the named reviewer";
  const done = entries.filter((e) => e.link.state === "completed").length;
  const due = request?.due_at ? formatDeadline(request.due_at, null) : null;
  const state = (e: PacketEntry) =>
    e.link.state === "completed" ? "Done" : e.link.state === "expired" ? "Expired" : e.link.state === "revoked" ? "Withdrawn" : e.link.state === "closed" ? "Closed" : e.link.state !== "unknown" && e.link.superseded ? "Changed since" : "To review";
  // D-048: a packet sent from the Library in bulk carries the sender's ask instead of the recheck wording.
  const recheck = !request || request.requested_action?.startsWith(RECHECK_ASK);
  const ask = request?.requested_action?.replace(/\s*It is \d+ of \d+ in this review\.$/, "");
  return (
    <Frame>
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-semibold text-pretty">{recheck ? "Your library recheck" : "Your library review"}</h1>
        <p className="text-body text-muted-foreground">
          For {reviewer} · {done} of {entries.length} done{due ? ` · due ${due}` : ""}
        </p>
      </header>
      <p className="text-body text-pretty">
        {recheck
          ? "These library answers are due for their periodic recheck. Open each one: approve it if it is still correct, or edit it if something changed. Each takes a minute."
          : `${ask ? `${ask} ` : ""}Open each one: approve it if it holds, or edit it if something needs to change.`}
      </p>
      <Card id="entries-h" title="Entries" meta={`${done} of ${entries.length} done`}>
        <ol className="flex flex-col divide-y divide-divider">
          {entries.map((e) => (
            <li key={e.index} className="flex items-center gap-3 px-4 py-3 text-body">
              <span className="w-5 shrink-0 text-tertiary tabular-nums">{e.index}</span>
              <a href={packetEntryPath(packet, e.index)} className={cn(LINK_ALONE, "min-w-0 flex-1 truncate")}>
                {e.title}
              </a>
              <span className={state(e) === "Done" ? "text-foreground" : "text-muted-foreground"}>{state(e)}</span>
            </li>
          ))}
        </ol>
      </Card>
    </Frame>
  );
}
