"use client";

import { Copy, RotateCcw, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { typingIn } from "@/components/library/keys";
import { formatDateTime } from "@/components/rfp/dates";
import { policy } from "@/config/policy";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { FIELD_LABEL, HELP } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { StatePill } from "@/components/tsi/state-pill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { SendForReviewResult } from "@/app/rfps/[rfp_id]/drafting/library/actions";
import { APPROVED_TRUST, OUT_OF_CIRCULATION, needsReview, type LibraryUsedRow } from "@/lib/draft/library-used";
import { cn } from "@/lib/utils";
import { TSI_ZONE } from "@/lib/time/zone";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-medium whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TSI_ZONE });
const trustWord = (t: string) => encode("trust", t).label;

const OWNERS = "__owners";
const LEAVE_OUT = "__none";

/** "Cited in 4.01 and 4.03. Confirm it's still accurate, or edit it." from the selected entries' citing questions. */
function defaultNote(items: LibraryUsedRow[]): string {
  const labels = [...new Set(items.flatMap((i) => i.cited_by.map((c) => c.label)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!labels.length) return "";
  const shown = labels.length > 6 ? [...labels.slice(0, 5), `${labels.length - 5} more`] : labels;
  const list = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return `Cited in ${list} of this RFP. Confirm it's still accurate, or edit it.`;
}

function CopyLink({ path }: { path: string }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        void navigator.clipboard
          .writeText(`${window.location.origin}${path}`)
          .then(() => toast("Link copied."))
          .catch(() => toast.error("The browser blocked the copy."));
      }}
    >
      <Copy aria-hidden />
      Copy link
    </Button>
  );
}

function SendSheet({
  rfpId,
  open,
  onOpenChange,
  items,
  people,
  send,
  sendOwners,
  onSent,
}: {
  rfpId: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  items: LibraryUsedRow[];
  people: Array<{ id: string; name: string; title: string | null }>;
  send: (rfp_id: string, input: { content_item_ids: string[]; reviewer_person_id: string; due_at?: string; note: string }) => Promise<SendForReviewResult>;
  sendOwners: (rfp_id: string, input: { content_item_ids: string[]; fallback_person_id?: string; due_at?: string; note: string }) => Promise<SendForReviewResult>;
  onSent: () => void;
}) {
  // Audit W-15: by default each entry goes to its own owner, one link per owner, with a note from the citing questions.
  const [reviewer, setReviewer] = useState(OWNERS);
  const [fallback, setFallback] = useState("");
  const [due, setDue] = useState("");
  const [note, setNote] = useState(() => defaultNote(items));
  const [packets, setPackets] = useState<SendForReviewResult["packets"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<SendForReviewResult["links"] | null>(null);
  // The selection clears once sent; the link list keeps the titles it was sent with.
  const [sentTitles, setSentTitles] = useState<Map<string, string>>(new Map());
  const [pending, start] = useTransition();
  const router = useRouter();
  const ids = useId();
  const n = items.length;
  const toOwners = reviewer === OWNERS;
  const owners = new Set(items.map((i) => i.owner_id).filter(Boolean)).size;
  const ownerless = items.filter((i) => !i.owner_id).length;
  const missing = !n
    ? "Select items to send."
    : !reviewer
      ? "Choose a reviewer."
      : toOwners && owners === 0 && !fallback
        ? "None has an owner. Choose who gets them."
        : !note.trim()
          ? "Say what the reviewer should check."
          : null;
  const titles = new Map(items.map((i) => [i.id, i.title]));

  const submit = () => {
    if (missing || pending) return;
    setError(null);
    start(async () => {
      const r = toOwners
        ? await sendOwners(rfpId, { content_item_ids: items.map((i) => i.id), fallback_person_id: fallback || undefined, due_at: due || undefined, note })
        : await send(rfpId, { content_item_ids: items.map((i) => i.id), reviewer_person_id: reviewer, due_at: due || undefined, note });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      setSentTitles(new Map(titles));
      if (r.failed?.length) setError(`These didn't send: ${r.failed.map((f) => titles.get(f.content_item_id) ?? f.content_item_id).join("; ")}.`);
      setLinks(r.links ?? []);
      setPackets(r.packets ?? null);
      onSent();
      router.refresh();
    });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) {
          setLinks(null);
          setPackets(null);
          setError(null);
        }
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Send for review</SheetTitle>
          <SheetDescription>Reviewers get a link to the item. Nothing is emailed, and trust doesn&rsquo;t change until a person approves it in the library.</SheetDescription>
        </SheetHeader>
        {links ? (
          <div className="flex flex-col gap-2 px-4 text-table">
            <p className="font-medium">Copy each link and send it yourself. They&rsquo;re shown once.</p>
            <ul className="flex flex-col gap-1.5">
              {packets?.map((l) => (
                <li key={l.path} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    {l.reviewer} <span className="text-muted-foreground">· {l.count === 1 ? "1 entry" : `${l.count} entries`}</span>
                  </span>
                  <CopyLink path={l.path} />
                </li>
              ))}
              {links.map((l) => (
                <li key={l.content_item_id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={sentTitles.get(l.content_item_id)}>
                    {sentTitles.get(l.content_item_id)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(`${window.location.origin}${l.path}`)
                        .then(() => toast("Link copied."))
                        .catch(() => toast.error("The browser blocked the copy."));
                    }}
                  >
                    <Copy aria-hidden />
                    Copy link
                  </Button>
                </li>
              ))}
            </ul>
            {error && (
              <p role="alert" className="text-gov-contradicts">
                {error}
              </p>
            )}
          </div>
        ) : (
          <form
            id={`${ids}-form`}
            className="flex flex-col gap-3 px-4"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-sm bg-surface-subtle px-2 py-1.5 text-table">
              {items.map((i) => (
                <li key={i.id} className="truncate" title={i.title}>
                  {i.title}
                </li>
              ))}
            </ul>
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              Reviewer
              <ChoiceSelect
                value={reviewer}
                onValueChange={setReviewer}
                className="font-normal"
                options={[{ value: OWNERS, label: "Each entry’s owner" }, ...people.map((p) => ({ value: p.id, label: p.title ? `${p.name}, ${p.title}` : p.name }))]}
              />
            </label>
            {toOwners && (
              <p className={HELP}>
                {owners ? `${owners === 1 ? "One owner gets" : `${owners} owners each get`} one link for their entries.` : ""}
                {ownerless ? ` ${ownerless === 1 ? "One has" : `${ownerless} have`} no owner:` : ""}
              </p>
            )}
            {toOwners && ownerless > 0 && (
              <ChoiceSelect
                aria-label="Who gets the entries with no owner"
                value={fallback || LEAVE_OUT}
                onValueChange={(v) => setFallback(v === LEAVE_OUT ? "" : v)}
                options={[{ value: LEAVE_OUT, label: "Leave them out" }, ...people.map((p) => ({ value: p.id, label: `Send them to ${p.name}` }))]}
              />
            )}
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              <span>
                Due <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-control w-44 rounded-sm border border-input bg-surface px-2 text-table font-normal outline-none focus-visible:focus-ring focus-visible:outline-offset-0" />
              <span className="text-meta font-normal text-muted-foreground">Links stop working after {policy.sme.review_link_expiry_days.value} days.</span>
            </label>
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              What should they check?
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} className="min-h-16 font-normal" placeholder="Cited in SGI 4.01. Confirm it's still accurate and who owns it." />
            </label>
            <p className={HELP}>Records as Nikki Parker. {toOwners ? "Each owner gets one link for all their entries." : "Each entry gets a review link to send the reviewer."} Nothing is emailed.</p>
            {error && (
              <p role="alert" className="text-table text-gov-contradicts">
                {error}
              </p>
            )}
          </form>
        )}
        <SheetFooter className="flex-row items-center gap-3">
          {links ? (
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          ) : (
            <>
              <Button type="submit" form={`${ids}-form`} disabled={!!missing || pending} aria-busy={pending}>
                Send {n} for review
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
              {missing && <span className="text-meta text-muted-foreground">{missing}</span>}
            </>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/**
 * write-library-used.md (WO-UI-25). Every library item this RFP's answers cite, weakest
 * first, so unreviewed or changed sources go out for review before submission. A row
 * opens its item in the evidence panel. This page never changes trust.
 */
export function LibraryUsedView({
  rfpId,
  rows,
  answers,
  people,
  send,
  sendOwners,
}: {
  rfpId: string;
  rows: LibraryUsedRow[];
  answers: number;
  people: Array<{ id: string; name: string; title: string | null }>;
  send: (rfp_id: string, input: { content_item_ids: string[]; reviewer_person_id: string; due_at?: string; note: string }) => Promise<SendForReviewResult>;
  sendOwners: (rfp_id: string, input: { content_item_ids: string[]; fallback_person_id?: string; due_at?: string; note: string }) => Promise<SendForReviewResult>;
}) {
  const [p, setP] = useQueryStates({ trust: parseAsString, topic: parseAsString, q: parseAsString, ev: parseAsString }, { history: "replace" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const [sheet, setSheetOpen] = useState(false);
  // A fresh sheet each time it opens, so the note starts from the current selection.
  const [opened, setOpened] = useState(0);
  const setSheet = (v: boolean) => {
    if (v) setOpened((n) => n + 1);
    setSheetOpen(v);
  };
  const findRef = useRef<HTMLInputElement>(null);

  const q = (p.q ?? "").toLowerCase().trim();
  const shown = rows.filter(
    (r) => (!p.trust || r.trust_status === p.trust) && (!p.topic || r.domain_tags.includes(p.topic)) && (!q || r.title.toLowerCase().includes(q) || r.cited_by.some((c) => c.label.toLowerCase().includes(q))),
  );
  const approved = rows.filter((r) => APPROVED_TRUST.includes(r.trust_status as never)).length;
  const changed = rows.filter((r) => r.changed_since_cited).length;
  const lossesOnly = rows.filter((r) => r.losses_only).length;
  const pickable = shown.filter(needsReview);
  const chosen = rows.filter((r) => selected.has(r.id));
  // Archived, replaced or rejected entries can't be sent for review, but they aren't approved either (audit W-02).
  const retired = rows.filter((r) => OUT_OF_CIRCULATION.includes(r.trust_status as never)).length;
  const allApproved = rows.length > 0 && retired === 0 && rows.every((r) => !needsReview(r) && !r.review);
  const trusts = [...new Set(rows.map((r) => r.trust_status))];
  const topics = [...new Set(rows.flatMap((r) => r.domain_tags))].sort();

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectAll = () => setSelected((s) => (pickable.every((r) => s.has(r.id)) ? new Set() : new Set(pickable.map((r) => r.id))));
  const openItem = (id: string) => {
    setCursor(id);
    void setP({ ev: `item:${id}` });
  };

  usePaletteActs(chosen.length ? [{ id: "lib.send", label: `Send ${chosen.length} for review`, shortcut: "S", run: () => setSheet(true) }] : []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || sheet || typingIn(e.target)) return;
      const k = e.key.toLowerCase();
      const ids = shown.map((r) => r.id);
      const at = cursor ? ids.indexOf(cursor) : -1;
      if (k === "j" || k === "k") {
        e.preventDefault();
        const next = ids[Math.min(ids.length - 1, Math.max(0, at + (k === "j" ? 1 : -1)))];
        if (next) {
          setCursor(next);
          document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
        }
      } else if (k === "x") {
        e.preventDefault();
        if (e.shiftKey) selectAll();
        else if (cursor) toggle(cursor);
      } else if (k === "enter" && cursor && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
        e.preventDefault();
        openItem(cursor);
      } else if (k === "s" && chosen.length) {
        e.preventDefault();
        setSheet(true);
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (rows.length === 0) {
    return (
      <p className="px-6 py-8 text-body text-muted-foreground">
        No answer cites a library item yet. Draft answers in{" "}
        <Link href={`/rfps/${rfpId}/drafting`} className="rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring">
          Answers
        </Link>
        .
      </p>
    );
  }

  // Audit RF-40: a column that reads "None" or "Never" on every row says it once, above the table.
  const anyOwner = rows.some((r) => r.owner);
  const anyReviewed = rows.some((r) => r.last_reviewed_at);
  const cols = 4 + (anyOwner ? 1 : 0) + (anyReviewed ? 1 : 0);
  const nobody = [!anyOwner && "has an owner", !anyReviewed && "has been reviewed"].filter(Boolean).join(" or ");

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-6 pt-4 pb-3">
        <p className="text-table text-muted-foreground">
          {rows.length} {rows.length === 1 ? "item" : "items"} cited by {answers} {answers === 1 ? "answer" : "answers"} · {approved} approved · {rows.length - approved} not approved
          {changed > 0 && ` · ${changed} changed since cited`}
          {lossesOnly > 0 && ` · ${lossesOnly} only ever in lost bids`}
          {retired > 0 && ` · ${retired} archived or replaced since cited, so the answers that cite them need a new draft`}
          {allApproved && ". Every cited item is approved."}
          {nobody && `. None of them ${nobody} yet.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Trust" value={p.trust} options={trusts} onChange={(v) => void setP({ trust: v })} labelFor={trustWord} />
          {topics.length > 0 && <FacetMenu name="Topic" value={p.topic} options={topics} onChange={(v) => void setP({ topic: v })} />}
          <label className="relative">
            <span className="sr-only">Find an item</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={findRef}
              value={p.q ?? ""}
              onChange={(e) => void setP({ q: e.target.value || null })}
              placeholder="Find"
              className="h-7 w-48 rounded-sm border border-border-strong bg-surface pr-2 pl-7 text-table outline-none placeholder:text-tertiary focus-visible:focus-ring focus-visible:outline-offset-0"
            />
          </label>
          <div className="ml-auto">
            {!allApproved &&
              (chosen.length ? (
                <Button type="button" onClick={() => setSheet(true)}>
                  Send {chosen.length} for review <KbdHint onDark>S</KbdHint>
                </Button>
              ) : (
                <span className="text-meta text-tertiary" title="X picks the row, Shift+X picks every row that needs review">Select items to send</span>
              ))}
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className="w-full min-w-[900px] table-fixed border-separate border-spacing-0 text-table" aria-label="Library items this RFP cites">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[44px] pl-6")}>
                <Checkbox aria-label="Select every item that needs review" checked={pickable.length > 0 && pickable.every((r) => selected.has(r.id))} onCheckedChange={selectAll} />
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Item
              </th>
              <th scope="col" className={cn(TH, "w-[190px]")}>
                Trust
              </th>
              <th scope="col" className={cn(TH, "w-[120px]")}>
                Cited by
              </th>
              {anyOwner && (
                <th scope="col" className={cn(TH, "w-[140px]", !anyReviewed && "pr-6")}>
                  Owner
                </th>
              )}
              {anyReviewed && (
                <th scope="col" className={cn(TH, "w-[180px] pr-6")}>
                  Last reviewed
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={cols} className="px-6 py-6 text-muted-foreground">
                  Nothing matches.{" "}
                  <button type="button" className="rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring" onClick={() => void setP({ trust: null, topic: null, q: null })}>
                    Clear filters
                  </button>
                </td>
              </tr>
            )}
            {shown.map((r) => {
              const on = r.id === cursor || p.ev === `item:${r.id}`;
              const canPick = needsReview(r);
              return (
                <tr
                  key={r.id}
                  data-row={r.id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button,input,[role=checkbox]")) return;
                    openItem(r.id);
                  }}
                  className={cn("cursor-pointer hover:bg-surface-hover", on && "row-selected hover:bg-surface-selected")}
                >
                  <td className={cn(TD, "pl-6")}>
                    {/* Only an entry that needs review can go out; the others show no box at all. */}
                    {canPick && <Checkbox aria-label={`Select ${r.title}`} checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} />}
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    {/* Audit CS-13: the row opens on click; its title is the keyboard and screen reader way in. */}
                    <button
                      type="button"
                      onClick={() => openItem(r.id)}
                      aria-pressed={on}
                      className="block max-w-full truncate rounded-xs text-left font-medium outline-none hover:underline focus-visible:focus-ring"
                      title={`${r.title}\n${r.id}`}
                    >
                      {r.title}
                    </button>
                    <span className="block truncate text-meta text-muted-foreground">
                      {label(r.content_type)} · version {r.version}
                      {r.usage_count ? ` · used in ${r.usage_count} RFPs` : ""}
                    </span>
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    <GovernanceChip {...encode("trust", r.trust_status)} />
                    {r.changed_since_cited && (
                      <span className="mt-0.5 flex items-center gap-1 text-meta text-gov-unverified">
                        <RotateCcw aria-hidden className="size-3" />
                        Changed since cited
                      </span>
                    )}
                    {r.losses_only && (
                      <span className="mt-0.5 block text-meta text-gov-unverified" title="Cited by the approved answers of lost bids, and never by a win or a reuse mark. Worth a rework.">
                        In {r.losses_only} lost bids, no wins
                      </span>
                    )}
                    {r.review && (
                      <span className="mt-0.5 block">
                        <StatePill>{r.review.due_at ? `Review requested, due ${day(r.review.due_at)}` : "Review requested"}</StatePill>
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    <span className="flex flex-wrap gap-x-2 tabular-nums">
                      {r.cited_by.map((c) => (
                        <Link key={c.requirement_id} href={`/rfps/${rfpId}/drafting?requirement=${c.requirement_id}`} className="rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring">
                          {c.label}
                        </Link>
                      ))}
                    </span>
                  </td>
                  {anyOwner && <td className={cn(TD, "max-w-0 truncate", !r.owner && "text-tertiary", !anyReviewed && "pr-6")}>{r.owner ?? "No owner"}</td>}
                  {anyReviewed && <td className={cn(TD, "pr-6 tabular-nums", !r.last_reviewed_at && "text-tertiary")}>{r.last_reviewed_at ? formatDateTime(r.last_reviewed_at) : "Never"}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <SendSheet key={opened} rfpId={rfpId} open={sheet} onOpenChange={setSheet} items={chosen} people={people} send={send} sendOwners={sendOwners} onSent={() => setSelected(new Set())} />
    </div>
  );
}
