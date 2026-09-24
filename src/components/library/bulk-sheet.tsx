"use client";

import { Checkbox } from "@base-ui/react/checkbox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check, CircleX, Copy, Minus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { bulkDecision, bulkOwner, bulkReviewDate, bulkSendForReview, bulkTags, undoBulk, type BulkActionResult } from "@/app/content/bulk-actions";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { FIELD_LABEL, HELP } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { policy } from "@/config/policy";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, REVIEW_LINK_MAX, TAG_VALUES, isApproval, type BulkTrustChoice, type TagField } from "@/lib/library/bulk-choices";
import type { LibraryRow } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { fmt, lobLabel, topicLabel } from "./labels";

export type BulkMode = "owner" | "topic" | "lob" | "date" | "review" | "decision";

const TITLES: Record<BulkMode, string> = {
  owner: "Change owner",
  topic: "Change topics",
  lob: "Change line of business",
  date: "Set next review date",
  review: "Send for review",
  decision: "Record trust decision",
};

const ACTOR = "Nikki Parker";
const SELECT = "h-8 rounded-sm border border-input bg-surface px-2 text-[13px] font-normal outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";
const entries = (n: number) => `${fmt(n)} ${n === 1 ? "entry" : "entries"}`;

/** Owner, topics, line of business and date come with Undo on the toast, for as long as it shows. */
export function announce(r: BulkActionResult, refresh: () => void) {
  if (!r.undoable || !r.batch_id) return toast(r.message);
  const batch = r.batch_id;
  toast(r.message, {
    duration: 12_000,
    action: {
      label: "Undo",
      onClick: () =>
        void undoBulk(batch).then((u) => {
          if (u.ok) toast(u.message);
          else toast.error(u.message);
          refresh();
        }),
    },
  });
}

/**
 * Gmail's label pattern for topics and lines of business: each value shows whether all, some
 * or none of the picked entries carry it. A click sets it on all, then on none, then back to
 * how it was. Only the values a person touched change.
 */
function TagToggles({ field, items, value, onChange }: { field: TagField; items: LibraryRow[]; value: Record<string, boolean>; onChange: (next: Record<string, boolean>) => void }) {
  const key = field === "topic" ? "topic" : "lob";
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of items) for (const v of r[key]) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
  }, [items, key]);
  const options = [...TAG_VALUES[field]].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || (field === "topic" ? topicLabel(a).localeCompare(topicLabel(b)) : 0));
  const labelFor = field === "topic" ? topicLabel : lobLabel;
  return (
    <ul className="flex flex-col">
      {options.map((v) => {
        const have = counts.get(v) ?? 0;
        const was: "all" | "some" | "none" = have === 0 ? "none" : have === items.length ? "all" : "some";
        const now = v in value ? (value[v] ? "all" : "none") : was;
        const cycle = () => {
          const order = was === "some" ? ["some", "all", "none"] : was === "all" ? ["all", "none"] : ["none", "all"];
          const to = order[(order.indexOf(now) + 1) % order.length];
          const next = { ...value };
          if (to === was) delete next[v];
          else next[v] = to === "all";
          onChange(next);
        };
        return (
          <li key={v}>
            <label className="flex h-8 cursor-pointer items-center gap-2.5 rounded-sm px-1.5 text-[13px] hover:bg-surface-hover">
              <Checkbox.Root
                checked={now === "all"}
                indeterminate={now === "some"}
                onCheckedChange={cycle}
                className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-border-strong bg-surface outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary"
              >
                <Checkbox.Indicator className="text-primary-foreground">{now === "some" ? <Minus aria-hidden strokeWidth={3} className="size-3" /> : <Check aria-hidden strokeWidth={3} className="size-3" />}</Checkbox.Indicator>
              </Checkbox.Root>
              <span className="min-w-0 flex-1 truncate">{labelFor(v)}</span>
              <span className={cn("text-xs tabular-nums", v in value ? "text-foreground" : "text-tertiary")}>
                {v in value ? (value[v] ? `all ${fmt(items.length)}` : "none") : have ? `${fmt(have)} of ${fmt(items.length)}` : ""}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** The picked entries, the first few by title, so a person sees what they are about to change. */
function Picked({ items }: { items: LibraryRow[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 5);
  return (
    <div className="rounded-sm bg-surface-subtle px-2.5 py-2 text-[13px]">
      <ul className={cn("flex flex-col gap-0.5", all && "max-h-48 overflow-y-auto")}>
        {shown.map((r) => (
          <li key={r.id} className="truncate" title={r.title}>
            {r.title}
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-xs text-link hover:underline">
          {all ? "Show fewer" : `and ${fmt(items.length - 5)} more`}
        </button>
      )}
    </div>
  );
}

export function BulkSheet({
  mode,
  items,
  roster,
  onClose,
  onDone,
}: {
  mode: BulkMode | null;
  items: LibraryRow[];
  roster: Record<string, string>;
  onClose: () => void;
  /** Called after a change lands; the selection clears. */
  onDone: () => void;
}) {
  return (
    <Sheet open={!!mode} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-[440px]">
        {mode && <Body key={mode} mode={mode} items={items} roster={roster} onClose={onClose} onDone={onDone} />}
      </SheetContent>
    </Sheet>
  );
}

function Body({ mode, items, roster, onClose, onDone }: { mode: BulkMode; items: LibraryRow[]; roster: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [owner, setOwner] = useState("");
  const [tags, setTags] = useState<Record<string, boolean>>({});
  const [date, setDate] = useState("");
  const [clearDate, setClearDate] = useState(false);
  const [reviewer, setReviewer] = useState("");
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [choice, setChoice] = useState<BulkTrustChoice | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [held, setHeld] = useState<BulkActionResult["held"] | null>(null);
  const ids = items.map((r) => r.id);
  const n = items.length;
  const people = useMemo(() => Object.entries(roster).sort((a, b) => a[1].localeCompare(b[1])), [roster]);
  const approveMax = policy.library.bulk_approve_max.value;
  const spec = choice ? BULK_TRUST_SPEC[choice] : null;

  const missing = (() => {
    if (!n) return "Pick entries first.";
    switch (mode) {
      case "owner":
        return owner ? null : "Choose a person.";
      case "topic":
      case "lob":
        return Object.keys(tags).length ? null : "Tick or untick a value.";
      case "date":
        return clearDate || date ? null : "Pick a date.";
      case "review":
        return n > REVIEW_LINK_MAX ? `One link carries up to ${REVIEW_LINK_MAX} entries.` : !reviewer ? "Choose a reviewer." : !note.trim() ? "Say what the reviewer should check." : null;
      case "decision":
        if (!spec) return "Pick a decision.";
        if (isApproval(choice!) && n > approveMax) return `Approve up to ${approveMax} at once.`;
        if (spec.needs === "conditions" && !conditions.trim()) return "Write the conditions.";
        if (spec.needs === "note" && !note.trim()) return "Write why.";
        return null;
    }
  })();

  const finish = (r: BulkActionResult) => {
    if (!r.ok) return setError(r.message);
    router.refresh();
    if (mode === "review" && r.path) {
      toast(r.message);
      setLink(r.path);
      onDone();
      return;
    }
    announce(r, () => router.refresh());
    onDone();
    if (r.held?.length) return setHeld(r.held);
    onClose();
  };

  const submit = () => {
    if (missing || pending) return;
    setError(null);
    start(async () => {
      switch (mode) {
        case "owner":
          return finish(await bulkOwner({ ids, owner_id: owner === "none" ? null : owner, reason: note }));
        case "topic":
        case "lob":
          return finish(
            await bulkTags({
              ids,
              field: mode,
              add: Object.entries(tags)
                .filter(([, on]) => on)
                .map(([v]) => v),
              remove: Object.entries(tags)
                .filter(([, on]) => !on)
                .map(([v]) => v),
              reason: note,
            }),
          );
        case "date":
          return finish(await bulkReviewDate({ ids, date: clearDate ? null : date, reason: note }));
        case "review":
          return finish(await bulkSendForReview({ ids, reviewer_person_id: reviewer, note, due_at: due || undefined }));
        case "decision":
          return finish(await bulkDecision({ ids, choice: choice!, note, conditions }));
      }
    });
  };

  const submitLabel = (() => {
    switch (mode) {
      case "owner":
        return owner === "none" ? `Clear owner on ${entries(n)}` : `Assign ${entries(n)}`;
      case "topic":
      case "lob":
        return `Change ${entries(n)}`;
      case "date":
        return clearDate ? `Clear date on ${entries(n)}` : `Set date on ${entries(n)}`;
      case "review":
        return `Make one link for ${entries(n)}`;
      case "decision":
        return spec ? `${spec.act} · ${entries(n)}` : "Record decision";
    }
  })();

  if (link) {
    const url = typeof window === "undefined" ? link : `${window.location.origin}${link}`;
    return (
      <>
        <SheetHeader className="pr-12">
          <SheetTitle>Link made</SheetTitle>
          <SheetDescription>One link opens all the entries for {roster[reviewer] ?? "the reviewer"}. Copy it into your own email. It&rsquo;s shown once, and nothing was sent.</SheetDescription>
        </SheetHeader>
        <div className="flex items-center gap-2 px-4">
          <code className="min-w-0 flex-1 truncate rounded-sm bg-surface-subtle px-2 py-1.5 text-xs">{url}</code>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void navigator.clipboard.writeText(url).then(() => toast("Link copied."), () => toast.error("The browser blocked the copy."))}
          >
            <Copy aria-hidden />
            Copy
          </Button>
        </div>
        <SheetFooter className="flex-row">
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </SheetFooter>
      </>
    );
  }

  if (held) {
    return (
      <>
        <SheetHeader className="pr-12">
          <SheetTitle>{entries(held.length)} left for a closer look</SheetTitle>
          <SheetDescription>A check found something on each of these, so they weren&rsquo;t approved with the rest. Open each one and decide there.</SheetDescription>
        </SheetHeader>
        <ul className="flex flex-col gap-1 overflow-y-auto px-4 text-[13px]">
          {held.map((h) => (
            <li key={h.id} className="flex items-baseline gap-2">
              <Link href={`/content/${h.id}`} className="min-w-0 flex-1 truncate text-link hover:underline" title={h.title}>
                {h.title}
              </Link>
              <span className="shrink-0 text-xs text-muted-foreground">{h.why}</span>
            </li>
          ))}
        </ul>
        <SheetFooter className="flex-row">
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </SheetFooter>
      </>
    );
  }

  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          submit();
        }
      }}
    >
      <SheetHeader className="pr-12">
        <SheetTitle>{TITLES[mode]}</SheetTitle>
        <SheetDescription>
          {entries(n)} picked.{" "}
          {mode === "decision"
            ? "Each entry gets its own decision on the record, under your name."
            : mode === "review"
              ? "One link opens every entry for the reviewer. Nothing is emailed, and trust doesn't change until a person approves."
              : "Each entry's history shows the change. You can undo it right after."}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        <Picked items={items} />

        {mode === "owner" && (
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            Owner
            <select value={owner} onChange={(e) => setOwner(e.target.value)} className={SELECT}>
              <option value="" disabled>
                Choose a person
              </option>
              <option value="none">No owner (clear it)</option>
              {people.map(([pid, name]) => (
                <option key={pid} value={pid}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {(mode === "topic" || mode === "lob") && (
          <div className="flex flex-col gap-1.5">
            <p className={HELP}>Tick to add to every picked entry, untick to take it off all of them. Values you don&rsquo;t touch stay as they are.</p>
            <TagToggles field={mode} items={items} value={tags} onChange={setTags} />
          </div>
        )}

        {mode === "date" && (
          <div className="flex flex-col gap-2">
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              Next review
              <input type="date" value={date} disabled={clearDate} onChange={(e) => setDate(e.target.value)} className={cn(SELECT, "w-44 disabled:opacity-50")} />
            </label>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={clearDate} onChange={(e) => setClearDate(e.target.checked)} className="size-4 accent-(--primary)" />
              Clear the date instead
            </label>
            <p className={HELP}>The entry comes round for review on this date. Approving it later sets the next date from its subject area&rsquo;s cadence.</p>
          </div>
        )}

        {mode === "review" && (
          <>
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              Reviewer
              <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose a person
                </option>
                {people.map(([pid, name]) => (
                  <option key={pid} value={pid}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
              <span>
                Due <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={cn(SELECT, "w-44")} />
              <span className={HELP}>Links stop working after {policy.sme.review_link_expiry_days.value} days.</span>
            </label>
          </>
        )}

        {mode === "decision" && (
          <RadioGroup aria-label="Decision" value={choice} onValueChange={(v) => setChoice(v as BulkTrustChoice)} className="flex flex-col gap-1">
            {BULK_TRUST_CHOICES.filter((c) => !isApproval(c) || approveMax > 0).map((c) => {
              const s = BULK_TRUST_SPEC[c];
              const tooMany = isApproval(c) && n > approveMax;
              return (
                <label key={c} className={cn("flex cursor-pointer gap-2.5 rounded-sm border px-3 py-2 hover:bg-surface-hover", choice === c ? "border-foreground bg-surface" : "border-border")}>
                  <Radio.Root
                    value={c}
                    className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-primary"
                  >
                    <Radio.Indicator className="size-2 rounded-full bg-primary" />
                  </Radio.Root>
                  <span className="min-w-0">
                    <span className="block text-sm">{s.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {tooMany ? `Up to ${approveMax} at a time. ` : ""}
                      {s.hint}
                      {s.needs === "note" && " A note is required."}
                      {isApproval(c) && " Entries a check flagged are left for their own page."}
                    </span>
                  </span>
                </label>
              );
            })}
          </RadioGroup>
        )}

        {mode === "decision" && choice === "approve_conditions" && (
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            <span>
              Conditions <span className="font-normal text-muted-foreground">(required)</span>
            </span>
            <Textarea value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-16 font-normal" />
          </label>
        )}

        <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
          <span>
            {mode === "review" ? "What should they check?" : "Why (saved with your name)"}{" "}
            <span className="font-normal text-muted-foreground">{mode === "review" || (mode === "decision" && spec?.needs === "note") ? "(required)" : "(optional)"}</span>
          </span>
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-16 font-normal"
            placeholder={mode === "review" ? "Confirm these are still accurate and say who should own them." : undefined}
          />
        </label>

        {error && (
          <p role="alert" className="flex items-start gap-1.5 text-[13px] text-gov-contradicts">
            <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {error}
          </p>
        )}
      </div>

      <SheetFooter className="border-t border-border">
        <p className="text-[13px] text-muted-foreground">
          Records as <span className="text-foreground">{ACTOR}</span>
        </p>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!!missing || pending} aria-describedby={missing ? `${id}-why` : undefined}>
            {pending ? "Saving" : submitLabel}
            {!missing && !pending && <KbdHint onDark>⌘↵</KbdHint>}
          </Button>
          {missing && (
            <span id={`${id}-why`} className="text-xs text-muted-foreground">
              {missing}
            </span>
          )}
        </div>
      </SheetFooter>
    </form>
  );
}
