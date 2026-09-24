import type { Metadata } from "next";
import { formatDateTime, formatDeadline, formatDeadlineTime } from "@/components/rfp/dates";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichBlocks } from "@/components/tsi/rich-text";
import { countVerdicts, encode } from "@/components/tsi/governance-map";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { mapCitationMarkers, stripMarkers } from "@/components/write/citations";
import { ReviewLinkForm } from "@/components/review-link/review-form";
import { getDb } from "@/lib/domain/db";
import { plainText } from "@/lib/text/rich";
import { REVIEWER_ACTION_LABEL, resolveReviewLink, type ReviewerAction } from "@/lib/review/review-links";
import { reviewPacketFor } from "@/lib/review/review-packet";
import { RECHECK_ASK, packetEntries, parseChildToken, type PacketEntry } from "@/lib/library/recheck-packets";
import { recordReviewAction } from "./actions";

export const dynamic = "force-dynamic";
// The token is the credential: keep it out of search indexes and out of Referer headers.
export const metadata: Metadata = { title: "SME review · TSI RFX", robots: { index: false, follow: false }, referrer: "no-referrer" };

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-[68ch] flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 sm:pt-10">
      <p className="text-xs font-semibold tracking-wide text-tertiary">TSI RFX · SME review</p>
      {children}
      <footer className="border-t border-border pt-4 text-xs text-tertiary">TSI RFX. Nothing here is sent anywhere; your review stays on this record.</footer>
    </div>
  );
}

function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <section className="rounded-md border border-border bg-surface p-5">
      <h1 className="text-[17px] font-semibold">{title}</h1>
      {children && <div className="mt-1.5 text-[14px] text-muted-foreground">{children}</div>}
    </section>
  );
}

const isPast = (iso: string | null) => !!iso && new Date(iso).getTime() < Date.now();

const firstName = (name: string) => name.replace(/\s*\(.*?\)\s*/g, " ").trim().split(/\s+/)[0];

/**
 * docs/ui/pages/sme-packet.md and D-018. One reviewer, one item at one version. The link
 * is the credential; it can't browse anything else and it's spent once the review is recorded.
 */
export default async function ReviewLinkPage({ params }: PageProps<"/r/[token]">) {
  const { token } = await params;
  const db = getDb();
  const link = resolveReviewLink(db, token);

  if (link.state === "unknown") {
    // D-029: a recheck packet's own link lists its entries; each opens the usual review below.
    const entries = packetEntries(db, token);
    if (entries.length) return <PacketIndex db={db} entries={entries} />;
    return (
      <Frame>
        <Notice title="This review link doesn't match an open request.">Ask the person who sent it.</Notice>
      </Frame>
    );
  }

  const { request } = link;
  const packet = reviewPacketFor(db, request);
  const reviewer = packet.reviewer?.name ?? "the named reviewer";

  if (link.state === "revoked") {
    return (
      <Frame>
        <Notice title="This link was withdrawn.">Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }
  if (link.state === "expired") {
    return (
      <Frame>
        <Notice title="This link has expired.">It stopped working on {formatDateTime(request.expires_at)}. Ask the person who sent it for a new one.</Notice>
      </Frame>
    );
  }

  const answer = packet.answer;
  const counts = countVerdicts(answer?.flags ?? []);
  const due = request.due_at ? formatDeadline(request.due_at, null) : null;
  const overdue = request.status === "open" && isPast(request.due_at);

  const child = parseChildToken(token);
  const siblings = child ? packetEntries(db, child.packet) : [];

  return (
    <Frame>
      {siblings.length > 1 && (
        <a href={`/r/${child!.packet}`} className="text-[14px] text-link underline underline-offset-2">
          Back to your {request.requested_action?.startsWith(RECHECK_ASK) ? "recheck packet" : "review list"} ({siblings.filter((e) => e.link.state === "completed").length} of {siblings.length} done)
        </a>
      )}
      <header className="flex flex-col gap-1">
        <h1 className="text-[20px] leading-7 font-semibold text-pretty">{packet.rfp?.rfp_name ?? answer?.title ?? "Library item"}</h1>
        <p className="text-[14px] text-muted-foreground">
          {due ? `Your review is due ${due}` : "No due date set"}
          {packet.rfp?.submission_deadline ? ` · the RFP is due ${formatDeadlineTime(packet.rfp.submission_deadline, packet.rfp.submission_timezone)}` : ""}
        </p>
        <p className="text-[14px] text-muted-foreground">
          For {reviewer}
          {packet.reviewer?.department ? ` · ${packet.reviewer.department}` : ""}
        </p>
        {overdue && <p className="text-[14px] text-gov-contradicts">This is past due. The form stays open.</p>}
      </header>

      {request.requested_action && (
        <section aria-labelledby="ask-h" className="flex flex-col gap-1">
          <h2 id="ask-h" className="text-[15px] font-semibold">
            What we need from you
          </h2>
          <p className="text-[15px] leading-6 text-pretty">{request.requested_action}</p>
        </section>
      )}

      {packet.requirement && (
        <section aria-labelledby="q-h" className="flex flex-col gap-1">
          <h2 id="q-h" className="text-[15px] font-semibold">
            The question{packet.requirement.label ? ` · ${packet.requirement.label}` : ""}
          </h2>
          <p className="text-[15px] leading-6 text-pretty">{packet.requirement.text}</p>
        </section>
      )}

      {answer ? (
        <section aria-labelledby="a-h" className="flex flex-col gap-3">
          <h2 id="a-h" className="text-[15px] font-semibold">
            {request.target_type === "response_item" ? `Proposed answer · version ${answer.version}` : `Library answer${answer.version ? ` · version ${answer.version}` : ""}`}
          </h2>
          <div className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4 text-[15px] leading-6 text-pretty sm:p-5">
            {/* D-058: bold, italic and lists read as formatting; markers inside each run of words. */}
            <RichBlocks
              text={answer.text}
              blockClassName=""
              leaf={(words, key) =>
                mapCitationMarkers(words, packet.sources).map((s, j) =>
                  s.kind === "text" ? (
                    <span key={`${key}-${j}`}>{s.text}</span>
                  ) : (
                    <span key={`${key}-${j}`} className="whitespace-nowrap">
                      {s.targets.map((t) =>
                        t.rank !== null ? (
                          <a
                            key={t.content_item_id}
                            href={`#source-${t.rank}`}
                            aria-label={`Source ${t.rank}`}
                            className="mx-px inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs border border-border-strong px-1 align-middle text-[11px] text-muted-foreground no-underline"
                          >
                            {t.rank}
                          </a>
                        ) : (
                          <span key={t.content_item_id} className="mx-px text-[11px] text-tertiary italic">
                            source
                          </span>
                        ),
                      )}
                    </span>
                  ),
                )
              }
            />
          </div>
          <p className="text-[13px] text-muted-foreground">
            {packet.characterLimit ? `Character limit ${packet.characterLimit.toLocaleString()} · ` : ""}
            {stripMarkers(plainText(answer.text)).length.toLocaleString()} characters
          </p>
          {answer.flags.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="flex items-center gap-2 text-[13px] font-medium">
                Checks <VerdictRollup {...counts} />
              </p>
              <ul className="flex flex-col gap-1.5 text-[13px]">
                {answer.flags
                  .filter((f) => f.verdict === "blocked" || f.verdict === "red")
                  .map((f, i) => (
                    <li key={i} className="text-pretty text-muted-foreground">
                      &ldquo;{stripMarkers(f.claim_text)}&rdquo; {f.detail}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {packet.sources.length > 0 ? (
            <details className="rounded-md border border-border bg-surface">
              <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[14px] font-medium">Show sources ({packet.sources.length})</summary>
              <ol className="flex flex-col divide-y divide-border border-t border-border">
                {packet.sources.map((s) => {
                  const trust = encode("trust", s.trust_status);
                  return (
                    <li key={s.content_item_id} id={`source-${s.rank}`} className="flex flex-col gap-1.5 px-4 py-3 text-[13px]">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-tertiary tabular-nums">{s.rank}</span>
                        <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />
                      </span>
                      <span className="font-medium text-pretty">{s.title}</span>
                      <span className="text-pretty whitespace-pre-line text-muted-foreground">{s.excerpt}</span>
                    </li>
                  );
                })}
              </ol>
            </details>
          ) : (
            request.target_type === "response_item" && <p className="text-[13px] text-muted-foreground">No source was recorded for this answer.</p>
          )}
        </section>
      ) : (
        <Notice title="The item behind this link is gone.">Ask the person who sent it.</Notice>
      )}

      {link.state === "completed" ? (
        <Notice title={`${REVIEWER_ACTION_LABEL[request.action as ReviewerAction] ?? "Reviewed"} by ${reviewer}, ${formatDateTime(request.completed_at)}`}>
          {request.reason && <p>Reason: &ldquo;{request.reason}&rdquo;</p>}
          {request.conditions && <p>Conditions: {request.conditions}</p>}
          <p className="mt-1">This link is spent. A new review needs a new link.</p>
        </Notice>
      ) : link.superseded ? (
        <Notice title={`This link was for version ${request.version}. Version ${link.superseded.latest_version} changed the ${request.target_type === "response_item" ? "answer" : "entry"}.`}>
          Ask the person who sent it for a link to the new version.
        </Notice>
      ) : answer ? (
        <section className="rounded-md border border-border bg-surface p-4 sm:p-5">
          <p className="mb-3 text-[13px] text-muted-foreground">You&rsquo;re reviewing as {firstName(reviewer)}.</p>
          <ReviewLinkForm
            reviewerName={reviewer}
            answerText={answer.text}
            sources={packet.sources.map((x) => ({ content_item_id: x.content_item_id, rank: x.rank }))}
            domains={packet.domains}
            unsupportedFirst={packet.sources.length === 0 && request.target_type === "response_item"}
            isLibraryItem={request.target_type === "content_item"}
            record={recordReviewAction.bind(null, token)}
          />
        </section>
      ) : null}
    </Frame>
  );
}

/** D-029. The packet link: who it's for, and each entry with whether it's done. */
function PacketIndex({ db, entries }: { db: ReturnType<typeof getDb>; entries: PacketEntry[] }) {
  const first = entries[0].link;
  const request = first.state === "unknown" ? null : first.request;
  const reviewer = request ? (reviewPacketFor(db, request).reviewer?.name ?? "the named reviewer") : "the named reviewer";
  const done = entries.filter((e) => e.link.state === "completed").length;
  const due = request?.due_at ? formatDeadline(request.due_at, null) : null;
  const state = (e: PacketEntry) =>
    e.link.state === "completed" ? "Done" : e.link.state === "expired" ? "Expired" : e.link.state === "revoked" ? "Withdrawn" : e.link.state !== "unknown" && e.link.superseded ? "Changed since" : "To review";
  // D-048: a packet sent from the Library in bulk carries the sender's ask instead of the recheck wording.
  const recheck = !request || request.requested_action?.startsWith(RECHECK_ASK);
  const ask = request?.requested_action?.replace(/\s*It is \d+ of \d+ in this review\.$/, "");
  return (
    <Frame>
      <header className="flex flex-col gap-1">
        <h1 className="text-[20px] leading-7 font-semibold text-pretty">{recheck ? "Your library recheck" : "Your library review"}</h1>
        <p className="text-[14px] text-muted-foreground">
          For {reviewer} · {done} of {entries.length} done{due ? ` · due ${due}` : ""}
        </p>
      </header>
      <p className="text-[15px] leading-6 text-pretty">
        {recheck
          ? "These library answers are due for their periodic recheck. Open each one: approve it if it still holds, or edit it if something changed. Each takes a minute."
          : `${ask ? `${ask} ` : ""}Open each one: approve it if it holds, or edit it if something needs to change.`}
      </p>
      <ol className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
        {entries.map((e) => (
          <li key={e.index} className="flex items-center gap-3 px-4 py-3 text-[14px]">
            <span className="w-5 shrink-0 text-tertiary tabular-nums">{e.index}</span>
            <a href={`/r/${e.token}`} className="min-w-0 flex-1 truncate text-link underline-offset-2 hover:underline">
              {e.title}
            </a>
            <span className={state(e) === "Done" ? "text-gov-supports" : "text-muted-foreground"}>{state(e)}</span>
          </li>
        ))}
      </ol>
    </Frame>
  );
}
