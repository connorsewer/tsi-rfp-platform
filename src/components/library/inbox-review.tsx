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
import { holdOf } from "@/lib/library/inbox-hold";
import { inboxBids } from "@/lib/library/inbox-bids";
import { BidDone, type BidRow } from "./inbox-bids";
import { entryTitle } from "@/lib/library/new-entry";
import { Checkbox } from "@/components/ui/checkbox";
import { HIT_AREA } from "@/components/ui/hit-area";
import { useUndo } from "@/components/shell/undo";
import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";
import type { AddTrust } from "@/lib/library/add-trust";
import { ApproveAsSent, useApproveAsSent } from "./approve-as-sent";

type Decide = (input: { candidate_id: string; as: "new" | "update" | "dismiss"; text?: string; title?: string; note?: string; trust?: AddTrust }) => Promise<{ ok: boolean; message: string; id?: string; demoted?: boolean; batch_id?: string }>;
/** D-566: many answers added or rejected as one batch, which one Undo takes back. */
export type DecideMany = (input: { ids: string[]; as: "add" | "reject"; note?: string; anyway?: boolean; trust?: AddTrust }) => Promise<{ ok: boolean; message: string; id?: string; changed?: number; held?: Array<{ id: string; why: string }> }>;
export type UndoDecision = (input: { batch_id: string }) => Promise<{ ok: boolean; message: string }>;

/** What a row needs to be picked for a batch, and to be added anyway when a batch left it for a look. */
interface Picking {
  picked: boolean;
  onPick: (id: string, range: boolean) => void;
  /** Why a bulk Add left it, once one did. */
  why: string | null;
  addAnyway: () => void;
  anywayPending: boolean;
}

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

function Candidate({ c, decide, undo, onDone, batched, picking, trust }: { c: InboxCandidate; decide: Decide; undo: UndoDecision; onDone: (id: string) => void; batched: boolean; picking: Picking; trust: AddTrust }) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entryTitle(c.question));
  const [text, setText] = useState(c.text);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  // D-621: a flagged answer is added like any other; the flags are a warning to read first. Its words sit in a
  // bounded block under the warning and open in place, so the warning stays in view.
  const held = c.flags.length > 0 && !editing;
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
      const r = await decide({ candidate_id: c.id, as, ...edited, ...(note ? { note } : {}), ...(as === "new" ? { trust } : {}) });
      if (r.ok) {
        // D-566: every decision is a batch, so its toast offers Undo; the entry it made is a link in To review.
        const batch_id = r.batch_id;
        if (batch_id) offer({ message: r.message, undo: () => undo({ batch_id }) });
        else decidedToast(r, (href) => router.push(href));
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
        ? `Sent to ${c.rfp_name}${c.at ? ` ${c.bid ? shortDate(c.at) : monthYear(c.at)}` : ""}${c.changed_in_word ? " · Changed in Word" : c.bid ? " · Added from an uploaded file" : ""}`
        : `Answered by ${c.by ?? "an expert"}${c.at ? ` ${shortDate(c.at)}` : ""}`;
  const where = !c.rfp_id ? null : c.requirement_id ? `/rfps/${c.rfp_id}/drafting?requirement=${c.requirement_id}` : `/rfps/${c.rfp_id}`;

  return (
    <li
      data-candidate={c.id}
      tabIndex={-1}
      // Space picks the row that has focus, as on Entries.
      onKeyDown={(e) => {
        if (e.key === " " && e.target === e.currentTarget) {
          e.preventDefault();
          picking.onPick(c.id, e.shiftKey);
        }
      }}
      className={cn("flex gap-3 py-4 pr-4 pl-2 outline-none focus-visible:focus-ring focus-visible:-outline-offset-2", picking.picked && "bg-selection/40")}
    >
      {/* A 44 px target on a phone around the 16 px box; Shift picks the range from the last one picked. */}
      <span
        className="grid size-11 shrink-0 cursor-pointer place-items-center self-start -my-3 sm:-my-2.5"
        onClick={(e) => e.target === e.currentTarget && picking.onPick(c.id, e.shiftKey)}
      >
        <Checkbox aria-label={`Select ${c.question}`} className={HIT_AREA} checked={picking.picked} onClick={(e) => picking.onPick(c.id, e.shiftKey)} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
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
          {/* Plain words, and one style for every claim a person should read before adding the answer. */}
          <p>
            Check {c.flags.length === 1 ? "this claim" : `these ${c.flags.length} claims`} before you add the answer. Change {c.flags.length === 1 ? "it" : "them"}{editing ? "" : " with Edit"} if {c.flags.length === 1 ? "it is" : "they are"} not true:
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
          {trust === "approve_as_sent" && c.sent && <p className="text-meta text-muted-foreground">Changed words go in unreviewed.</p>}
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
        {c.kind === "revise" && c.match ? (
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
        {!editing && (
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
      {picking.why && (
        // A held answer is never a dead end: why, in plain words, and one press that adds it as it stands.
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-table text-pretty">
          <span>Waits for a look. {picking.why}</span>
          <Button size="sm" variant="outline" disabled={pending || picking.anywayPending} pending={picking.anywayPending} onClick={picking.addAnyway}>
            Add anyway
          </Button>
        </p>
      )}
      </div>
    </li>
  );
}

/** Why something stays out, in one click, or in the person's own words. Shared by the Inbox's cards. */
export function DismissWhy({
  reasons,
  question = "Why?",
  pending,
  pendingOn = () => false,
  onDismiss,
  onCancel,
}: {
  reasons: readonly string[];
  /** What it asks, with the count when it applies to many: "Why reject 6?". */
  question?: string;
  pending: boolean;
  /** D-100: whether this reason's own dismiss is the one running, so its button alone shows it. */
  pendingOn?: (note: string) => boolean;
  onDismiss: (note: string) => void;
  onCancel: () => void;
}) {
  const [other, setOther] = useState<string | null>(null);
  return (
    <div role="group" aria-label="Why reject it" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-meta text-muted-foreground">
      <span>{question}</span>
      {reasons.map((r) => (
        <Button key={r} size="sm" variant="outline" className="pointer-coarse:h-11" disabled={pending && !pendingOn(r)} pending={pendingOn(r)} onClick={() => onDismiss(r)}>
          {r}
        </Button>
      ))}
      {other === null ? (
        <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={pending} onClick={() => setOther("")}>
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
            className="h-control w-56 rounded-sm border border-border-strong bg-surface px-2 text-table text-foreground focus-visible:focus-ring pointer-coarse:h-11"
          />
          <SubmitButton missing={other.trim() ? null : "Say why it is rejected."} pending={pendingOn(other.trim())} keys={null} primary={false} variant="outline" className="h-7 px-2.5 pointer-coarse:h-11">
            Reject
          </SubmitButton>
        </form>
      )}
      <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={pending} onClick={onCancel}>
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
const NONE: ReadonlySet<string> = new Set();
export function InboxReview({
  candidates,
  decide,
  decideMany,
  undo,
  lead,
  batched,
  done,
}: {
  candidates: InboxCandidate[];
  decide: Decide;
  decideMany: DecideMany;
  undo: UndoDecision;
  lead?: React.ReactNode;
  batched?: ReadonlySet<string>;
  /** D-627: one open bid. Once its answers are all decided it says so, named while this view still knows it, with the next bid. */
  done?: { name: string | null; next: BidRow | null };
}) {
  const router = useRouter();
  const { offer } = useUndo();
  // The answers decided here, hidden until the server's list catches up. A new list (after a refresh) starts empty,
  // so an Undo that brings an answer back shows it again.
  const [hidden, setHidden] = useState<{ of: InboxCandidate[]; ids: ReadonlySet<string> }>({ of: candidates, ids: new Set() });
  const gone = hidden.of === candidates ? hidden.ids : NONE;
  const setGone = (next: (was: ReadonlySet<string>) => ReadonlySet<string>) => setHidden((h) => ({ of: candidates, ids: next(h.of === candidates ? h.ids : NONE) }));
  const [shown, setShown] = useState(PAGE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const last = useRef<string | null>(null);
  // Why the last bulk Add left an answer, by id, as the server said it.
  const [heldWhy, setHeldWhy] = useState<ReadonlyMap<string, string>>(new Map());
  const [running, setRunning] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [asSent, setAsSent] = useApproveAsSent();
  const trust: AddTrust = asSent ? "approve_as_sent" : "unreviewed";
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
  // D-627: the page's grouping, so a card is the bid the list names (D-156, D-254 keys).
  const groups = inboxBids(candidates.filter((c) => !gone.has(c.id))).map((g) => ({
    ...g,
    rfp_name: g.sent_at && !g.rfp_id ? `Proposal sent to ${g.name}, ${shortDate(g.sent_at)}` : g.name,
  }));
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  // The order the rows are drawn in, for a Shift range.
  const order = groups.flatMap((g) => [...g.items.filter((c) => c.kind === "revise"), ...g.items.filter((c) => c.kind === "create")]);
  const live = new Map(order.map((c) => [c.id, c] as const));
  const chosen = [...picked].map((id) => live.get(id)).filter((c): c is InboxCandidate => !!c);
  const addable = chosen.filter((c) => !holdOf(c)).length;
  const onPick = (id: string, range: boolean) => {
    setPicked((was) => {
      const next = new Set(was);
      const on = !was.has(id);
      const from = range && last.current ? order.findIndex((c) => c.id === last.current) : -1;
      const to = order.findIndex((c) => c.id === id);
      if (from >= 0 && to >= 0) for (const c of order.slice(Math.min(from, to), Math.max(from, to) + 1)) {
        if (on) next.add(c.id);
        else next.delete(c.id);
      }
      else if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    last.current = id;
  };
  const pickGroup = (items: InboxCandidate[]) =>
    setPicked((was) => {
      const all = items.every((c) => was.has(c.id));
      const next = new Set(was);
      for (const c of items) {
        if (all) next.delete(c.id);
        else next.add(c.id);
      }
      return next;
    });
  const many = (key: string, input: Parameters<DecideMany>[0]) => {
    setRunning(key);
    start(async () => {
      const r = await decideMany(input.as === "add" ? { ...input, trust } : input);
      setRunning(null);
      if (!r.ok) return void toast.error(r.message);
      const held = new Map((r.held ?? []).map((h) => [h.id, h.why] as const));
      const went = input.ids.filter((id) => !held.has(id));
      setGone((g) => new Set([...g, ...went]));
      // What waits for a look stays on the page, still selected, each row saying why.
      setPicked((was) => new Set([...was].filter((id) => held.has(id))));
      setHeldWhy((was) => new Map([...was, ...held]));
      const batch_id = r.id;
      if (r.changed && batch_id) offer({ message: r.message, undo: () => undo({ batch_id }) });
      else toast(r.message);
      router.refresh();
    });
  };
  if (total === 0 && done) return <BidDone name={inboxBids(hidden.of)[0]?.name ?? done.name} next={done.next} />;
  const drawnGroups = drawUpTo(groups, shown);
  return (
    <div className="flex flex-col gap-card-gap">
      {drawnGroups.map(({ g, split, parts }, gi) => {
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
            actions={<PickAll items={g.items} picked={picked} name={g.rfp_id ? g.rfp_name : null} onPick={() => pickGroup(g.items)} />}
          >
            {gi === 0 && lead && <div className="flex flex-col gap-1 border-b border-divider px-4 py-3">{lead}</div>}
            <ApproveAsSent items={g.items} on={asSent} onChange={setAsSent} />
            {parts.map((p) => (
              <div key={p.key} className="border-b border-divider last:border-b-0">
                {split && (
                  <h3 className="border-b border-divider px-4 pt-3 pb-2 text-meta text-muted-foreground">
                    {p.title} <span className="tabular-nums">{p.count}</span>
                  </h3>
                )}
                <ul className="divide-y divide-divider">
                  {p.drawn.map((c) => (
                    <Candidate
                      key={c.id}
                      c={c}
                      decide={decide}
                      undo={undo}
                      onDone={onDone}
                      batched={!!batched?.has(c.id)}
                      trust={trust}
                      picking={{
                        picked: picked.has(c.id),
                        onPick,
                        // Before a press, the row's own lines (a flagged claim, the client's name) say it; after one, the server's why.
                        why: heldWhy.get(c.id) ?? null,
                        addAnyway: () => many(`anyway:${c.id}`, { ids: [c.id], as: "add", anyway: true }),
                        anywayPending: pending && running === `anyway:${c.id}`,
                      }}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </Card>
        );
      })}
      {total > shown && <MoreRows left={total - shown} more={() => setShown((n) => n + PAGE)} />}
      {chosen.length > 0 && (
        <PickedBar
          count={chosen.length}
          addable={addable}
          pending={pending}
          running={running}
          // When every selected answer waits for a look, the primary adds them anyway, as each row's press does.
          add={() => many("add", { ids: chosen.map((c) => c.id), as: "add", ...(addable ? {} : { anyway: true }) })}
          reject={(note) => many(`reject:${note}`, { ids: chosen.map((c) => c.id), as: "reject", note })}
          clear={() => setPicked(new Set())}
        />
      )}
    </div>
  );
}

/** The first `shown` answers, in order across the cards, each card split into updates and new answers. */
function drawUpTo<G extends { items: InboxCandidate[] }>(groups: G[], shown: number) {
  let left = shown;
  return groups.flatMap((g) => {
    if (left <= 0) return [];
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
    return [{ g, split, parts }];
  });
}

/** A card's head: every answer from this RFP picked at once, or none. */
function PickAll({ items, picked, name, onPick }: { items: InboxCandidate[]; picked: ReadonlySet<string>; name: string | null; onPick: () => void }) {
  const n = items.filter((c) => picked.has(c.id)).length;
  const all = n === items.length;
  const named = `Select all ${items.length.toLocaleString("en-US")}${name ? ` from ${name}` : ""}`;
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-meta text-muted-foreground sm:min-h-0">
      <Checkbox className={HIT_AREA} checked={all} indeterminate={n > 0 && !all} onCheckedChange={onPick} aria-label={all ? `Clear ${named.slice("Select all ".length)}` : named} />
      <span className="whitespace-nowrap">{all ? "Clear" : "Select all"}</span>
    </label>
  );
}

/**
 * D-566. What the selected answers can do, at the list's foot and in view while the list scrolls: Add (the one
 * primary, its count without the answers that wait for a look), Reject (asks why once for all of them) and Clear.
 */
function PickedBar({ count, addable, pending, running, add, reject, clear }: { count: number; addable: number; pending: boolean; running: string | null; add: () => void; reject: (note: string) => void; clear: () => void }) {
  const [why, setWhy] = useState(false);
  const n = (x: number) => x.toLocaleString("en-US");
  const look = count - addable;
  return (
    <div role="toolbar" aria-label="Change the selected answers" className="sticky bottom-0 z-[3] flex flex-col gap-2 border-t border-border bg-surface px-4 py-2">
      {why ? (
        <DismissWhy
          reasons={DISMISS_REASONS}
          question={`Why reject ${n(count)}?`}
          pending={pending}
          pendingOn={(note) => pending && running === `reject:${note}`}
          onDismiss={(note) => reject(note)}
          onCancel={() => setWhy(false)}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-table font-semibold tabular-nums">
            {n(count)} selected
            {look > 0 && <span className="font-normal text-muted-foreground"> · {n(look)} {look === 1 ? "waits" : "wait"} for a look</span>}
          </p>
          <div className="grid w-full grid-cols-[1.5fr_1fr_auto] gap-2 sm:ml-auto sm:flex sm:w-auto">
            <Button className="h-11 sm:h-control" disabled={pending} pending={pending && running === "add"} onClick={add}>
              {pending && running === "add" ? `Adding ${n(addable || count)}…` : addable ? `Add ${n(addable)} to library` : `Add ${n(count)} anyway`}
            </Button>
            <Button className="h-11 sm:h-control" variant="outline" disabled={pending} onClick={() => setWhy(true)}>
              Reject {n(count)}
            </Button>
            <Button className="h-11 sm:h-control" variant="ghost" disabled={pending} onClick={clear}>
              Clear
            </Button>
          </div>
        </div>
      )}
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
