"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { bulkDecision, undoBulk, type BulkActionResult } from "@/app/content/bulk-actions";
import { useUndo } from "@/components/shell/undo";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { CHECKBOX, RecordsAs } from "@/components/tsi/human-act";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { bidDay } from "@/lib/library/sent-before-words";
import { cn } from "@/lib/utils";
import { fmt } from "./labels";

/** One entry in the batch, as the server reads it (sent-before-batch.ts). */
export interface BatchItem {
  id: string;
  title: string;
  used: number | null;
  bids: Array<{ name: string; at: string; won: boolean }>;
  read_first: string | null;
}

const answers = (n: number) => `${fmt(n)} ${n === 1 ? "answer" : "answers"}`;
/** "Lisa Reese's", "your", "the unowned": whose batch it is, before a count. */
const whose = (owner: { name: string | null; mine: boolean; none: boolean }) => (owner.mine ? "your" : owner.none ? "the unowned" : owner.name ? `${owner.name}'s` : "all");

/**
 * D-378 PR 2. The band at the top of To review › Sent before: the owner select, the button that opens the
 * owner's batch, and Undo on the latest confirmed batch while it can still be undone. The sheet confirms many
 * entries at once through the bulk trust decision, under the person who presses, with the bids as the reason.
 * Entries that state a number, a certification, licenses or a contract term start cleared. Nothing waits on it (D-545).
 */
export function SentBeforeBand({
  owner,
  owners,
  ready,
  readFirst,
  max,
  note,
  viewer,
  last,
  canWrite,
}: {
  owner: { value: string; name: string | null; mine: boolean; none: boolean };
  owners: Array<{ value: string; label: string; href: string }>;
  ready: BatchItem[];
  readFirst: BatchItem[];
  max: number;
  note: string;
  viewer: string;
  last: { batch_id: string; who: string; entries: number; at: string } | null;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { offer } = useUndo();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const total = ready.length + readFirst.length;
  const undoLast = () =>
    last &&
    start(async () => {
      const r = await undoBulk(last.batch_id);
      toast(r.message);
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-2 border-t border-border bg-surface-subtle px-(--gutter) py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceSelect
          aria-label="Expert"
          value={owner.value}
          onValueChange={(v) => {
            const to = owners.find((o) => o.value === v);
            if (to) router.push(to.href);
          }}
          options={owners.map((o) => ({ value: o.value, label: o.label }))}
        />
      </div>
      {canWrite && total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-meta text-muted-foreground">
            {owner.value === "all" ? `${answers(total)} sent before.` : `${owner.mine ? "You are the expert on" : owner.none ? "No expert is set on" : `${owner.name} is the expert on`} ${fmt(total)} of these.`}
          </span>
          {ready.length > 0 ? (
            <Button type="button" size="sm" onClick={() => setOpen(true)}>
              Confirm {answers(Math.min(ready.length, max))}…
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
              Review {answers(total)}…
            </Button>
          )}
        </div>
      )}
      {canWrite && last && (
        <p className="text-meta text-muted-foreground">
          {last.who} approved {answers(last.entries)} on {bidDay(last.at.slice(0, 10), false)}.{" "}
          <button type="button" className={cn(LINK_ALONE, "disabled:opacity-60")} disabled={pending} onClick={undoLast}>
            Undo
          </button>
        </p>
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="gap-0">
          {open && (
            <BatchSheet
              owner={owner}
              ready={ready}
              readFirst={readFirst}
              max={max}
              note={note}
              viewer={viewer}
              onClose={() => setOpen(false)}
              onDone={(r, tried) => {
                setOpen(false);
                const batch = r.batch_id;
                const held = r.held?.length ?? 0;
                const message = `${answers(tried - held)} approved.${held ? ` ${fmt(held)} held back by a check.` : ""}`;
                if (batch) offer({ message, undo: () => undoBulk(batch), duration: 12_000 });
                else toast(r.message);
                router.refresh();
              }}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function BatchSheet({
  owner,
  ready,
  readFirst,
  max,
  note,
  viewer,
  onClose,
  onDone,
}: {
  owner: { name: string | null; mine: boolean; none: boolean };
  ready: BatchItem[];
  readFirst: BatchItem[];
  max: number;
  note: string;
  viewer: string;
  onClose: () => void;
  onDone: (r: BulkActionResult, tried: number) => void;
}) {
  const [picked, setPicked] = useState(() => new Set(ready.slice(0, max).map((i) => i.id)));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const order = useMemo(() => [...ready, ...readFirst].map((i) => i.id), [ready, readFirst]);
  const chosen = order.filter((id) => picked.has(id));
  const now = chosen.slice(0, max);
  const after = chosen.length - now.length;
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const setAll = (items: BatchItem[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const i of items) {
        if (on) next.add(i.id);
        else next.delete(i.id);
      }
      return next;
    });
  const confirm = () =>
    start(async () => {
      setError(null);
      const r = await bulkDecision({ ids: now, choice: "approve_trusted", note });
      if (!r.ok) return void setError(r.message);
      onDone(r, now.length);
    });

  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle className="text-balance">Confirm {whose(owner)} answers that TSI sent before</SheetTitle>
        <SheetDescription>Confirm approves the answers you select, each sent word for word in 2 or more bids this year, under your name.</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-2">
        {ready.length > 0 && <Group title="Ready to confirm" items={ready} picked={picked} toggle={toggle} setAll={setAll} />}
        {readFirst.length > 0 && <Group title="Read these first" hint="A number, a certification, licenses or a contract term" items={readFirst} picked={picked} toggle={toggle} setAll={setAll} />}
        <p className="text-meta text-pretty text-muted-foreground">If a check finds a problem with an entry when you confirm, that entry is held back and left for its own page.</p>
      </div>
      <SheetFooter className="sticky bottom-0 gap-2 border-t border-border bg-popover">
        <RecordsAs actorName={viewer} verb="Approves as" note=". The bids are recorded as the reason." />
        {error && <FormError>{error}</FormError>}
        <div className="flex flex-row flex-wrap items-center justify-end gap-2">
          {after > 0 && <span className="mr-auto text-meta text-muted-foreground">{fmt(after)} more after.</span>}
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!now.length || pending} onClick={confirm}>
            {after > 0 ? `Confirm the first ${fmt(now.length)}` : `Confirm ${fmt(now.length)}`}
          </Button>
        </div>
      </SheetFooter>
    </>
  );
}

function Group({
  title,
  hint,
  items,
  picked,
  toggle,
  setAll,
}: {
  title: string;
  hint?: string;
  items: BatchItem[];
  picked: Set<string>;
  toggle: (id: string) => void;
  setAll: (items: BatchItem[], on: boolean) => void;
}) {
  const on = items.filter((i) => picked.has(i.id)).length;
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-table font-semibold">
          {title} · {fmt(items.length)}
          {hint && <span className="ml-1.5 font-normal text-muted-foreground">{hint}</span>}
        </h3>
        <button type="button" className={cn(LINK_ALONE, "text-meta")} onClick={() => setAll(items, on === 0)}>
          {on === 0 ? "Select all" : "Clear all"}
        </button>
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
        {items.map((i) => (
          <li key={i.id}>
            <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2 pointer-coarse:min-h-11 hover:bg-surface-hover">
              <input type="checkbox" className={cn(CHECKBOX, "mt-0.5 pointer-coarse:size-5")} checked={picked.has(i.id)} onChange={() => toggle(i.id)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <TextLink href={`/content/${i.id}`} className="truncate text-table" title={i.title}>
                  {i.title}
                </TextLink>
                {i.read_first && <span className="text-meta text-foreground">{i.read_first}</span>}
                <span className="text-meta text-muted-foreground">
                  {[`${fmt(i.bids.length)} bids`, `latest ${bidDay(i.bids[0].at)}`, i.bids.some((b) => b.won) ? `${fmt(i.bids.filter((b) => b.won).length)} won` : null].filter(Boolean).join(" · ")}
                </span>
                <span className="line-clamp-1 text-meta text-tertiary" title={i.bids.map((b) => `${b.name} (${bidDay(b.at)})`).join(", ")}>
                  {i.bids.map((b) => b.name).join(", ")}
                </span>
              </span>
              {i.used ? <span className="shrink-0 text-meta text-tertiary tabular-nums">{fmt(i.used)} used</span> : null}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
