"use client";

import { monthDay } from "@/lib/format/date";
import { TrustChip } from "./trust-chip";
import { focusNeighbour, focusWhenReady } from "@/components/shell/focus";
import { usdFine } from "@/lib/format/money";
import { Building2 } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Diff } from "@/components/export/changes-review";
import { encodeFlag } from "@/components/tsi/governance-map";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { flagSentence } from "./before-approve";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FIX_MARKED_HEADING } from "@/lib/text/rich";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { RichBlocks } from "@/components/tsi/rich-text";
import type { InboxCandidate } from "@/lib/library/inbox";
import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";

type Decide = (input: { candidate_id: string; as: "new" | "update" | "dismiss"; text?: string; title?: string; note?: string }) => Promise<{ ok: boolean; message: string; id?: string; demoted?: boolean }>;

/**
 * The toast after a From RFPs decision. When an approved entry went back to review,
 * it says so and opens that entry in To review, the next step; otherwise it opens the entry.
 */
export function decidedToast(r: { message: string; id?: string; demoted?: boolean }, push: (href: string) => void) {
  if (r.demoted && r.id) return void toast(r.message, { action: { label: "Open in To review", onClick: () => push(`/content/review?id=${r.id}`) } });
  toast(r.message, r.id ? { action: { label: "Open", onClick: () => push(`/content/${r.id}`) } } : undefined);
}

/** Why an answer stays out, in one click. The reason is kept with the dismissal. */
const DISMISS_REASONS = ["Written for this client only", "Already in the library", "Not worth reusing"] as const;


// D-359 (X-19): a moment's day on the viewer's clock, as Activity says it, so one approval is never on two dates.
const shortDate = (iso: string | null) => (iso ? monthDay(iso) : null);
/** A shipped proposal's date is inferred from its files, so it reads to the month. */
const monthYear = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

function Candidate({ c, decide, onDone, batched }: { c: InboxCandidate; decide: Decide; onDone: (id: string) => void; batched: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(c.question);
  const [text, setText] = useState(c.text);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  // Once editing, the words are checked again when they're added; before that, the flags hold.
  const held = c.flags.length > 0 && !editing;
  // A held answer sits in a bounded block under its blockers; it opens in place.
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLDivElement>(null);
  const bounded = held && !whole;
  useLayoutEffect(() => {
    const el = words.current;
    if (!el || !held || whole) return;
    const check = () => setCut(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [held, whole, c.text]);

  const [dismissing, setDismissing] = useState(false);
  // Which act is running, so its button alone shows the Spinner.
  const on = (key: string) => pending && busy === key;
  const act = (as: "new" | "update" | "dismiss", note?: string) => {
    // D-425: edited words keep every heading, or nothing is added; the line under the heading says what to change.
    if (editing && as !== "dismiss" && headingProblem) return void toast.error(FIX_MARKED_HEADING);
    setBusy(note ? `${as}:${note}` : as);
    start(async () => {
      const edited = editing ? { text, title: as === "new" ? title : undefined } : {};
      const r = await decide({ candidate_id: c.id, as, ...edited, ...(note ? { note } : {}) });
      if (r.ok) {
        decidedToast(r, (href) => router.push(href));
        // The card leaves with the toast, not a beat later when the refreshed list lands.
        onDone(c.id);
      } else toast.error(r.message);
      setBusy(null);
      router.refresh();
    });
  };

  const from =
    c.source === "approved_answer"
      ? `Approved${c.by ? ` by ${c.by}` : ""}${c.at ? ` ${shortDate(c.at)}` : ""}`
      : c.source === "shipped_answer"
        ? `Sent to ${c.rfp_name}${c.at ? ` ${c.bid ? shortDate(c.at) : monthYear(c.at)}` : ""}${c.bid ? " · Added from a Word file" : ""}`
        : `Answered by ${c.by ?? "an expert"}${c.at ? ` ${shortDate(c.at)}` : ""}`;
  const where = !c.rfp_id ? null : c.requirement_id ? `/rfps/${c.rfp_id}/drafting?requirement=${c.requirement_id}` : `/rfps/${c.rfp_id}`;

  return (
    <li data-candidate={c.id} tabIndex={-1} className="flex flex-col gap-2 px-4 py-4 outline-none focus-visible:focus-ring focus-visible:-outline-offset-2">
      <div className="flex flex-col gap-0.5">
        <p className="text-table font-semibold text-pretty">{c.question}</p>
        <p className="text-meta text-muted-foreground">
          {from}
          {where ? (
            <>
              {" · "}
              <Link href={where} className="hover:underline focus-visible:focus-ring">
                {c.label ?? "Open the question"}
              </Link>
            </>
          ) : c.label ? (
            ` · ${c.label}`
          ) : null}
          {batched && (
            <>
              {" · Also in "}
              <Link href="#others-approvals" className="hover:underline focus-visible:focus-ring">
                Approved by others
              </Link>
            </>
          )}
        </p>
      </div>

      {c.flags.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-sm bg-surface-hover px-3 py-2 text-table">
          {/* Plain words, and one style for every claim that holds the answer back. */}
          <p>
            {c.flags.length === 1 ? "One claim" : `${c.flags.length} claims`} in this answer cannot go into the library. Take {c.flags.length === 1 ? "it" : "them"} out{editing ? "" : " with Edit"} first:
          </p>
          <ul className="@container flex flex-col gap-1.5">
            {c.flags.map((f, i) => (
              // The reviewer packet's chip and column, so a check reads the same everywhere and every sentence starts at one edge.
              <li key={i} className="grid items-baseline gap-x-3 gap-y-1 @md:grid-cols-[9.5rem_minmax(0,1fr)]">
                <span className="justify-self-start">
                  <GovernanceChip {...encodeFlag(f)} />
                </span>
                <span className="min-w-0 text-pretty">{flagSentence(f)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {c.kind === "revise" && c.match && !editing && (
        <div className="flex flex-col gap-1 rounded-sm bg-surface-hover px-3 py-2 text-meta text-muted-foreground">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Close to a library entry, version {c.match.version}</span>
            <TrustChip status={c.match.trust_status} />
          </p>
          <Link href={`/content/${c.match.content_item_id}`} className="line-clamp-2 font-semibold text-pretty text-foreground hover:underline focus-visible:focus-ring">
            {c.match.title}
          </Link>
          <p>Below, its words with this answer&rsquo;s changes marked.</p>
        </div>
      )}

      {c.kind === "create" && c.match && !editing && (
        <p className="text-meta text-pretty text-muted-foreground">
          Close in wording to{" "}
          <Link href={`/content/${c.match.content_item_id}`} className="text-foreground hover:underline focus-visible:focus-ring">
            {c.match.title}
          </Link>
          , but the fact checker reads it as a different answer, so it goes in as new.
        </p>
      )}

      {editing ? (
        <div className="flex flex-col gap-2">
          {c.kind === "create" && (
            <input
              aria-label="Question or heading"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-control rounded-sm border border-border-strong bg-surface px-2 text-table focus-visible:focus-ring"
            />
          )}
          <RichTextEditor
            ariaLabel="Answer"
            value={text}
            onChange={(md, problem) => {
              setText(md);
              setHeadingProblem(problem);
            }}
            contentClassName="min-h-40"
          />
        </div>
      ) : c.parts ? (
        <Diff parts={c.parts} />
      ) : (
        <div className="flex flex-col gap-1.5">
          <div ref={words} className={cn("max-w-measure font-reading text-reading text-pretty", bounded && "max-h-48 overflow-hidden")}>
            <RichBlocks text={c.text} blockClassName="mb-3 last:mb-0" />
          </div>
          {held && (cut || whole) && (
            <Button size="sm" variant="link" className="h-auto w-fit px-0" aria-expanded={whole} onClick={() => setWhole((w) => !w)}>
              {whole ? "Show less" : "Show the whole answer"}
            </Button>
          )}
        </div>
      )}

      {c.names_client && (
        <p className="flex items-start gap-1.5 text-table text-pretty text-muted-foreground">
          <Building2 aria-hidden className="mt-[0.2em] size-[1em] shrink-0" />
          Names {c.names_client}. Take the client out{editing ? "" : " with Edit"} if the library should reuse it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {/* The library refuses a flagged claim, so while one holds the first act is the edit. */}
        {held ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(true)}>
            Edit to add
          </Button>
        ) : c.kind === "revise" && c.match ? (
          <>
            <Button size="sm" variant="outline" disabled={pending && !on("update")} pending={on("update")} onClick={() => act("update")}>
              Update the entry
            </Button>
            <Button size="sm" variant="ghost" disabled={pending && !on("new")} pending={on("new")} onClick={() => act("new")}>
              Add as new
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" disabled={pending && !on("new")} pending={on("new")} onClick={() => act("new")}>
            Add to library
          </Button>
        )}
        {!editing && !held && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        {!dismissing && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDismissing(true)}>
            Reject
          </Button>
        )}
      </div>
      {dismissing && (
        <DismissWhy
          reasons={DISMISS_REASONS}
          pending={pending}
          pendingOn={(note) => on(`dismiss:${note}`)}
          onDismiss={(note) => act("dismiss", note)}
          onCancel={() => setDismissing(false)}
        />
      )}
    </li>
  );
}

/** Why something stays out, in one click, or in the person's own words. Shared by the Inbox's cards. */
export function DismissWhy({
  reasons,
  pending,
  pendingOn = () => false,
  onDismiss,
  onCancel,
}: {
  reasons: readonly string[];
  pending: boolean;
  /** D-100: whether this reason's own dismiss is the one running, so its button alone shows it. */
  pendingOn?: (note: string) => boolean;
  onDismiss: (note: string) => void;
  onCancel: () => void;
}) {
  const [other, setOther] = useState<string | null>(null);
  return (
    <div role="group" aria-label="Why reject it" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-meta text-muted-foreground">
      <span>Why?</span>
      {reasons.map((r) => (
        <Button key={r} size="sm" variant="outline" disabled={pending && !pendingOn(r)} pending={pendingOn(r)} onClick={() => onDismiss(r)}>
          {r}
        </Button>
      ))}
      {other === null ? (
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setOther("")}>
          Something else
        </Button>
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (other.trim()) onDismiss(other.trim());
          }}
        >
          <input
            aria-label="Why reject it"
            autoFocus
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="h-control w-56 rounded-sm border border-border-strong bg-surface px-2 text-table text-foreground focus-visible:focus-ring"
          />
          <SubmitButton missing={other.trim() ? null : "Say why it is rejected."} pending={pendingOn(other.trim())} keys={null} primary={false} variant="outline" className="h-7 px-2.5">
            Reject
          </SubmitButton>
        </form>
      )}
      <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/**
 * Answers offered to the library, each decided on its own (D-028). Grouped by RFP,
 * newest RFP first, and within each the updates to existing entries before the new answers.
 * D-206: each RFP is a card; `lead` (the fact checker's offer, when there is one) opens the first.
 */
/** `batched`: the candidate ids also in an "Approved by others" batch above (D-226 step 5), noted on their rows. */
/**
 * Only the first answers are drawn, and more as the list end comes into view: a long list drawn whole made every
 * change on the page slow. Each card's count is still its whole count.
 */
const PAGE = 50;
export function InboxReview({ candidates, decide, lead, batched }: { candidates: InboxCandidate[]; decide: Decide; lead?: React.ReactNode; batched?: ReadonlySet<string> }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const onDone = (id: string) => {
    // Focus rule 3: the card after it takes focus, else the one before, else the page heading.
    const rows = [...document.querySelectorAll<HTMLElement>("[data-candidate]")];
    const leaving = rows.find((r) => r.dataset.candidate === id);
    if (leaving?.contains(document.activeElement)) {
      const at = rows.indexOf(leaving);
      // The last drawn answer: the next one is drawn only after it leaves, so focus waits for it.
      if (at === rows.length - 1 && total > shown) focusWhenReady(() => document.querySelectorAll<HTMLElement>("[data-candidate]")[at], { ready: () => !document.querySelector(`[data-candidate="${CSS.escape(id)}"]`) });
      else focusNeighbour(rows, leaving, document.querySelector<HTMLElement>("main h1"));
    }
    setGone((g) => new Set(g).add(id));
  };
  // D-156: rewordings from shipped proposals sit together, since each comes from a different bid.
  // D-254: a proposal a person added is one bid, so its answers sit under it.
  const byRfp = new Map<string, { key: string; rfp_id: string | null; rfp_name: string; items: InboxCandidate[] }>();
  for (const c of candidates) {
    if (gone.has(c.id)) continue;
    const key = c.bid ? `bid:${c.bid}` : c.source === "shipped_answer" ? "shipped" : (c.rfp_id ?? c.id);
    const g =
      byRfp.get(key) ??
      (c.bid
        ? { key, rfp_id: c.rfp_id, rfp_name: `Proposal sent to ${c.rfp_name}${c.at ? `, ${shortDate(c.at)}` : ""}`, items: [] }
        : c.source === "shipped_answer"
          ? { key, rfp_id: null, rfp_name: "Reworded in proposals TSI sent", items: [] }
          : { key, rfp_id: c.rfp_id, rfp_name: c.rfp_name, items: [] });
    g.items.push(c);
    byRfp.set(key, g);
  }
  const groups = [...byRfp.values()];
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  let left = shown;
  return (
    <div className="flex flex-col gap-card-gap">
      {groups.map((g, gi) => {
        if (left <= 0) return null;
        // The part headings show when the card holds both kinds, drawn or not yet drawn.
        const split = g.items.some((c) => c.kind === "revise") && g.items.some((c) => c.kind === "create");
        const parts = [];
        for (const p of [
          { key: "revise", title: "Updates to library entries", items: g.items.filter((c) => c.kind === "revise") },
          { key: "create", title: "New answers", items: g.items.filter((c) => c.kind === "create") },
        ]) {
          const drawn = p.items.slice(0, Math.max(0, left));
          left -= drawn.length;
          if (drawn.length) parts.push({ key: p.key, title: p.title, count: p.items.length, drawn });
        }
        return (
          <Card
            key={g.key}
            id={`rfp-${g.key.replace(/[^\w-]+/g, "-")}`}
            title={
              g.rfp_id ? (
                <Link href={`/rfps/${g.rfp_id}`} className="hover:underline focus-visible:focus-ring">
                  {g.rfp_name}
                </Link>
              ) : (
                g.rfp_name
              )
            }
            meta={g.items.length}
            // A long RFP name wraps inside the band and the count stays at its inline end.
            className="[&>div:first-child]:flex-nowrap [&>div:first-child>div:first-child]:flex-1"
          >
            {gi === 0 && lead && <div className="flex flex-col gap-1 border-b border-divider px-4 py-3">{lead}</div>}
            {parts.map((p) => (
              <div key={p.key} className="border-b border-divider last:border-b-0">
                {split && (
                  <h3 className="border-b border-divider px-4 pt-3 pb-2 text-meta text-muted-foreground">
                    {p.title} <span className="tabular-nums">{p.count}</span>
                  </h3>
                )}
                <ul className="divide-y divide-divider">
                  {p.drawn.map((c) => (
                    <Candidate key={c.id} c={c} decide={decide} onDone={onDone} batched={!!batched?.has(c.id)} />
                  ))}
                </ul>
              </div>
            ))}
          </Card>
        );
      })}
      {total > shown && <MoreRows left={total - shown} more={() => setShown((n) => n + PAGE)} />}
    </div>
  );
}

/** The list's end: draws the next answers when it comes near the screen, or when pressed. */
function MoreRows({ left, more }: { left: number; more: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const watch = new IntersectionObserver((entries) => entries[entries.length - 1]?.isIntersecting && more(), { rootMargin: "800px 0px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [left, more]);
  return (
    <Button ref={ref} variant="outline" className="self-stretch sm:self-center" onClick={more}>
      {left > PAGE ? (
        <>
          Show {PAGE} more <span className="tabular-nums text-muted-foreground">· {left.toLocaleString("en-US")} left</span>
        </>
      ) : (
        `Show the last ${left}`
      )}
    </Button>
  );
}

/** Close matches only word overlap has read, with the one act that reads them (Jev only, capped). */
export function InboxRead({ unread, estimate, read }: { unread: number; estimate: { calls: number; usd: number } | null; read: () => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!unread) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
      <span>
        {unread === 1 ? "One close match is" : `${unread} close matches are`} marked as an update on shared words alone.
      </span>
      {/* An AI-spending press says what it reads and costs first. */}
      {estimate && estimate.calls > 0 && (
        <span className="text-tertiary">
          The fact checker reads {estimate.calls === unread ? (estimate.calls === 1 ? "it" : `all ${estimate.calls}`) : `the next ${estimate.calls}`}, {estimate.usd < 0.01 ? "under $0.01" : `about ${usdFine(estimate.usd)}`}.
        </span>
      )}
      <Button
        variant="link"
        pending={pending}
        className="h-auto gap-1 px-0 text-meta font-normal"
        onClick={() =>
          start(async () => {
            const r = await read();
            if (r.ok) toast(r.message);
            else toast.error(r.message);
            router.refresh();
          })
        }
      >
        Check which are the same answer
      </Button>
    </p>
  );
}
