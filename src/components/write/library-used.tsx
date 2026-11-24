"use client";

import { Optional } from "@/components/tsi/form-field";
import { FindField } from "@/components/tsi/list-toolbar";
import { groupedNumber } from "@/lib/format/count";
import { monthDay } from "@/lib/format/date";
import { Copy, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryStates } from "nuqs";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useKeys } from "@/components/shell/keymap";
import { formatDateTime } from "@/components/rfp/dates";
import { usePolicy } from "@/components/policy/policy-provider";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { FIELD_LABEL, HELP, RecordsAs } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { StatePill } from "@/components/tsi/state-pill";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableNorm, TableRow, usualOf } from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { SendForReviewResult } from "@/app/rfps/[rfp_id]/drafting/library/actions";
import { APPROVED_TRUST, OUT_OF_CIRCULATION, needsReview, type LibraryUsedRow } from "@/lib/draft/library-used-rows";
import { cn } from "@/lib/utils";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { DatePicker } from "@/components/tsi/date-picker";
import { Tip } from "@/components/tsi/tip";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";
import { EntryTitle } from "@/components/library/entry-title";

const trustWord = (t: string) => encode("trust", t).label;

const OWNERS = "__owners";
const LEAVE_OUT = "__none";

/** "Cited in 4.01 and 4.03. Confirm it's still accurate, or edit it." from the selected entries' citing questions. */
function defaultNote(items: LibraryUsedRow[]): string {
  const labels = [...new Set(items.flatMap((i) => i.cited_by.map((c) => c.label)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!labels.length) return "";
  const shown = labels.length > 6 ? [...labels.slice(0, 5), `${labels.length - 5} more`] : labels;
  const list = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return `Cited in ${list} of this RFP. Confirm it is still accurate, or edit it.`;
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
          .catch(() => toast.error("The browser did not let Signet copy the text."));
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
  // By default each entry goes to its own owner, one link per owner, with a note from the citing questions.
  const [reviewer, setReviewer] = useState(OWNERS);
  const linkDays = usePolicy("review_link_expiry_days").value;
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
  const n = items.length;
  const toOwners = reviewer === OWNERS;
  const owners = new Set(items.map((i) => i.owner_id).filter(Boolean)).size;
  const ownerless = items.filter((i) => !i.owner_id).length;
  const missing = !n
    ? "Select entries to send."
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
      if (r.failed?.length) setError(`These did not send: ${r.failed.map((f) => titles.get(f.content_item_id) ?? f.content_item_id).join("; ")}.`);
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
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>Send for review</SheetTitle>
          <SheetDescription>Each reviewer gets a link to the entry, and you send it. Trust does not change until a person approves it in the library.</SheetDescription>
        </SheetHeader>
        {links ? (
          <>
            <div className="flex flex-col gap-2 px-4 text-table">
              <p>Copy each link and send it yourself. They are shown once.</p>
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
                          .catch(() => toast.error("The browser did not let Signet copy the text."));
                      }}
                    >
                      <Copy aria-hidden />
                      Copy link
                    </Button>
                  </li>
                ))}
              </ul>
              {error && (
                <FormError>
                  {error}
                </FormError>
              )}
            </div>
            <SheetFooter className="flex-row items-center gap-3">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </SheetFooter>
          </>
        ) : (
          <form
            className="flex min-h-0 flex-1 flex-col gap-4"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="flex flex-col gap-3 px-4">
              <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-sm bg-surface-subtle px-2 py-1.5 text-table">
                {items.map((i) => (
                  <li key={i.id} className="truncate" title={i.title}>
                    <EntryTitle title={i.title} />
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
                  aria-label="Who gets the entries with no expert"
                  value={fallback || LEAVE_OUT}
                  onValueChange={(v) => setFallback(v === LEAVE_OUT ? "" : v)}
                  options={[{ value: LEAVE_OUT, label: "Leave them out" }, ...people.map((p) => ({ value: p.id, label: `Send them to ${p.name}` }))]}
                />
              )}
              <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
                <span>
                  Due <Optional />
                </span>
                <DatePicker value={due} onChange={setDue} />
                <span className="text-meta font-normal text-muted-foreground">Links stop working after {linkDays} days.</span>
              </label>
              <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
                What should they check?
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} className="min-h-16 font-normal" placeholder="Cited in SGI 4.01. Confirm it is still accurate and who owns it." />
              </label>
              <RecordsAs actorName="Nikki Parker" className={HELP} note={<>. {toOwners ? "Each owner gets one link for all their entries." : "Each entry gets a review link to send the reviewer."} Nothing is emailed.</>} />
              {error && (
                <FormError>
                  {error}
                </FormError>
              )}
            </div>
            <SheetFooter className="flex-row items-center gap-3">
              <SubmitButton missing={missing} pending={pending} primary={false}>
                Send {n} for review
              </SubmitButton>
            </SheetFooter>
          </form>
        )}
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
  const zone = useZone();
  const [p, setP] = useQueryStates({ trust: parseAsString, topic: parseAsString, q: parseAsString, ev: parseAsString }, { history: "replace" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const [sheet, setSheetOpen] = useState(false);
  const [tried, setTried] = useState(false);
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
  // Archived, replaced or rejected entries can't be sent for review, but they aren't approved either.
  const retired = rows.filter((r) => OUT_OF_CIRCULATION.includes(r.trust_status as never)).length;
  const allApproved = rows.length > 0 && retired === 0 && rows.every((r) => !needsReview(r) && !r.review);
  const trusts = [...new Set(rows.map((r) => r.trust_status))];
  // Rule 7: the trust most entries share reads as a quiet word; only the ones that differ keep their chip.
  const usualTrust = usualOf(rows.map((r) => r.trust_status));
  // Not-approved entries by trust word, most first, so "6 unreviewed" says what "6 not approved" hid.
  const byTrust = [...rows.filter((r) => !APPROVED_TRUST.includes(r.trust_status as never)).reduce((m, r) => m.set(trustWord(r.trust_status).toLowerCase(), (m.get(trustWord(r.trust_status).toLowerCase()) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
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

  const move = (step: 1 | -1) => {
    const ids = shown.map((r) => r.id);
    const at = cursor ? ids.indexOf(cursor) : -1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + step))];
    if (!next) return;
    setCursor(next);
    document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };

  // The send sheet is a dialog, so the keymap stands these down while it is open.
  useKeys(
    [
      { keys: "j", moves: true, label: "Next entry", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous entry", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the selected entry",
        run: (e) => {
          if (!cursor || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          openItem(cursor);
        },
      },
      { keys: "x", moves: true, label: "Choose the selected entry", run: () => void (cursor && toggle(cursor)) },
      { keys: "shift+x", moves: true, label: "Pick every entry that needs review", run: () => selectAll() },
      { keys: "s", moves: true, label: "Send the picked entries for review", enabled: chosen.length > 0, run: () => setSheet(true) },
      { keys: "/", moves: true, label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Library used" },
  );

  if (rows.length === 0) {
    return (
      <p className="px-4 py-8 @xl:px-7 text-body text-muted-foreground">
        No answer cites a library item yet. Draft answers in{" "}
        <TextLink inline href={`/rfps/${rfpId}/drafting`}>
          Answers
        </TextLink>
        .
      </p>
    );
  }

  // A column that reads "None" or "Never" on every row says it once, above the table.
  const anyOwner = rows.some((r) => r.owner);
  const anyReviewed = rows.some((r) => r.last_reviewed_at);
  // D-357 (X-25): the trust most entries share is said once. Its rows draw blank (the count line names it with its count),
  // over the rows the norm line says it, and when every entry shares it and no row has more to say the column drops and
  // the count line says "all unreviewed".
  const trustEvery = rows.every((r) => r.trust_status === rows[0].trust_status);
  const showTrust = !trustEvery || rows.some((r) => r.changed_since_cited || r.losses_only || r.review);
  const usualTrustWord = usualTrust ? trustWord(usualTrust) : undefined;
  const cols = 3 + (showTrust ? 1 : 0) + (anyOwner ? 1 : 0) + (anyReviewed ? 1 : 0);

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-4 pb-3 @xl:px-7">
        <p className="text-table text-muted-foreground">
          {rows.length} cited by {answers} {answers === 1 ? "answer" : "answers"}
          {approved > 0 && ` · ${approved} approved`}
          {trustEvery && byTrust.length === 1 ? ` · all ${byTrust[0][0]}` : byTrust.map(([w, n]) => ` · ${n} ${w}`).join("")}
          {changed > 0 && ` · ${changed} changed since cited`}
          {lossesOnly > 0 && ` · ${lossesOnly} only ever in lost bids`}
          {retired > 0 && ` · ${retired} archived or replaced since cited, so the answers that cite them need a new draft`}
          {allApproved && ". Every cited entry is approved."}
          {!anyOwner && " · none has an expert"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Trust" value={p.trust} options={trusts} onChange={(v) => void setP({ trust: v })} labelFor={trustWord} />
          {topics.length > 0 && <FacetMenu name="Topic" value={p.topic} options={topics} onChange={(v) => void setP({ topic: v })} />}
          <FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label="Find an entry" />
          <div className="ml-auto flex items-center gap-2">
            {!allApproved && (
              <>
                {tried && !chosen.length && <FormError inline className="text-meta">Select entries to send.</FormError>}
                {/* Rule 9: never disabled; pressed with nothing picked, it says so and moves to the first box. */}
                <Tip text="Send for review · S">
                  <Button
                    type="button"
                    variant={chosen.length ? "default" : "outline"}
                    onClick={() => {
                      if (chosen.length) return setSheet(true);
                      setTried(true);
                      document.querySelector<HTMLElement>('[data-row] [role="checkbox"]')?.focus();
                    }}
                  >
                    {chosen.length ? `Send ${chosen.length} for review` : "Send for review"}
                  </Button>
                </Tip>
              </>
            )}
          </div>
        </div>
      </div>
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" aria-label="Library entries this RFP cites" norms={!trustEvery && usualTrustWord ? [{ column: "Trust", usual: usualTrustWord, say: `Trust is ${usualTrustWord.toLowerCase()} unless the row shows a different state` }] : undefined}>
        <TableHeader sticky>
          <TableRow>
            <TableHead className="w-[44px]">
              <Tip text="Select every entry that needs review · ⇧X">
                <Checkbox aria-label="Select every entry that needs review" checked={pickable.length > 0 && pickable.every((r) => selected.has(r.id))} onCheckedChange={selectAll} />
              </Tip>
            </TableHead>
            <TableHead className="w-auto">Entry</TableHead>
            {showTrust && (
              <TableHead hide="xl" className="w-[190px]" norm={trustEvery ? undefined : usualTrustWord}>
                Trust
              </TableHead>
            )}
            <TableHead className="w-[120px] @max-xl:w-[84px]">
              Cited by
            </TableHead>
            {anyOwner && (
              <TableHead hide="4xl" className="w-[140px]">
                Expert
              </TableHead>
            )}
            {anyReviewed && (
              <TableHead hide="5xl" className="w-[180px]">
                Last reviewed
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 && (
            <TableEmpty colSpan={cols}>
              Nothing matches.{" "}
              <button type="button" className={LINK_INLINE} onClick={() => void setP({ trust: null, topic: null, q: null })}>
                Clear filters
              </button>
            </TableEmpty>
          )}
          {shown.map((r) => {
            const on = r.id === cursor || p.ev === `item:${r.id}`;
            const canPick = needsReview(r);
            return (
              <TableRow key={r.id} data-row={r.id} selected={on} onOpen={() => openItem(r.id)}>
                <TableCell top>
                  {/* Only an entry that needs review can go out; the others show no box at all. */}
                  {canPick && <Checkbox aria-label={`Select ${r.title}`} checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} />}
                </TableCell>
                <TableCell top className="max-w-0">
                  {/* The row opens on click; its title is the keyboard and screen reader way in. */}
                  <button
                    type="button"
                    onClick={() => openItem(r.id)}
                    aria-pressed={on}
                    className="block max-w-full truncate rounded-xs text-left font-medium outline-none hover:underline focus-visible:focus-ring"
                    title={`${r.title}\n${r.id}`}
                  >
                    <EntryTitle title={r.title} />
                  </button>
                  <span className="block truncate text-meta text-muted-foreground">
                    {label(r.content_type)} · version {r.version}
                    {r.usage_count ? ` · ${groupedNumber(r.usage_count)} used` : ""}
                  </span>
                  {/* Below xl the Trust column is gone; the verdict reads under the title instead. */}
                  <span className="mt-0.5 block @xl:hidden">
                  <TableNorm quiet usual={r.trust_status === usualTrust} word={trustWord(r.trust_status)}>
                      <GovernanceChip {...encode("trust", r.trust_status)} />
                    </TableNorm>
                    {r.changed_since_cited && (
                      <span className="mt-0.5 flex items-center gap-1 text-meta text-gov-unverified">
                        <RotateCcw aria-hidden className="size-3" />
                        Changed since cited
                      </span>
                    )}
                    {r.losses_only && (
                      <Tip plain text={"Used by approved answers on lost bids, and never on a win or marked for reuse. Consider rewriting it."}><span className="mt-0.5 block text-meta text-attention">
                        In {r.losses_only} lost bids, no wins
                      </span></Tip>
                    )}
                    {r.review && (
                      <span className="mt-0.5 block">
                        <StatePill>{r.review.due_at ? `Review requested, due ${monthDay(r.review.due_at, zone)}` : "Review requested"}</StatePill>
                      </span>
                    )}
                                  </span>
                </TableCell>
                {showTrust && (
                <TableCell top hide="xl" className="max-w-0">
                  <TableNorm quiet usual={r.trust_status === usualTrust} word={trustWord(r.trust_status)}>
                    <GovernanceChip {...encode("trust", r.trust_status)} />
                  </TableNorm>
                  {r.changed_since_cited && (
                    <span className="mt-0.5 flex items-center gap-1 text-meta text-gov-unverified">
                      <RotateCcw aria-hidden className="size-3" />
                      Changed since cited
                    </span>
                  )}
                  {r.losses_only && (
                    <Tip plain text={"Used by approved answers on lost bids, and never on a win or marked for reuse. Consider rewriting it."}><span className="mt-0.5 block text-meta text-attention">
                      In {r.losses_only} lost bids, no wins
                    </span></Tip>
                  )}
                  {r.review && (
                    <span className="mt-0.5 block">
                      <StatePill>{r.review.due_at ? `Review requested, due ${monthDay(r.review.due_at, zone)}` : "Review requested"}</StatePill>
                    </span>
                  )}
                </TableCell>
                )}
                <TableCell top className="max-w-0">
                  <span className="flex flex-wrap gap-x-2 tabular-nums">
                    {r.cited_by.map((c) => (
                      <TextLink key={c.requirement_id} href={`/rfps/${rfpId}/drafting?requirement=${c.requirement_id}`}>
                        {c.label}
                      </TextLink>
                    ))}
                  </span>
                </TableCell>
                {anyOwner && (
                  <TableCell top hide="4xl" className={cn("max-w-0 truncate", !r.owner && "text-tertiary")}>
                    {r.owner ?? "Not set"}
                  </TableCell>
                )}
                {anyReviewed && (
                  <TableCell top hide="5xl" className={cn("tabular-nums", !r.last_reviewed_at && "text-tertiary")}>
                    {r.last_reviewed_at ? formatDateTime(r.last_reviewed_at, zone) : "Never"}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <SendSheet key={opened} rfpId={rfpId} open={sheet} onOpenChange={setSheet} items={chosen} people={people} send={send} sendOwners={sendOwners} onSent={() => setSelected(new Set())} />
    </div>
  );
}
