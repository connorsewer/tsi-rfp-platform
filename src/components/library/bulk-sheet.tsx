"use client";

import { Optional } from "@/components/tsi/form-field";
import { Checkbox } from "@base-ui/react/checkbox";
import { Check, Copy, Minus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { bulkDecision, bulkOwner, bulkReviewDate, bulkSendForReview, bulkTags, undoBulk, type BulkActionResult } from "@/app/content/bulk-actions";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FIELD_LABEL, HELP, CHECKBOX, RecordsAs } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { usePolicy } from "@/components/policy/policy-provider";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, REVIEW_LINK_MAX, TAG_VALUES, isApproval, type BulkTrustChoice, type TagField } from "@/lib/library/bulk-choices";
import type { LibraryRow } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { fmt, lobLabel, topicLabel } from "./labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { TrustDecisionForm, trustMissing } from "./trust-decision-form";
import { ReviewRequestFields, reviewMissing } from "@/components/write/review-link-form";
import { useUndo } from "@/components/shell/undo";
import { FormError } from "@/components/tsi/form-error";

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
const SELECT = "h-8 rounded-sm border border-input bg-surface px-2 text-table font-normal focus-visible:focus-ring";
const entries = (n: number) => `${fmt(n)} ${n === 1 ? "entry" : "entries"}`;

/** Owner, topics, line of business and date come with Undo on the toast and ⌘Z, a reversing record (D-049, D-100). */
function announce(r: BulkActionResult, offer: ReturnType<typeof useUndo>["offer"]) {
  if (!r.undoable || !r.batch_id) return void toast(r.message);
  const batch = r.batch_id;
  offer({ message: r.message, undo: () => undoBulk(batch), duration: 12_000 });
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
            <label className="flex h-8 cursor-pointer items-center gap-2.5 rounded-sm px-1.5 text-table hover:bg-surface-hover">
              <Checkbox.Root
                checked={now === "all"}
                indeterminate={now === "some"}
                onCheckedChange={cycle}
                className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-border-strong bg-surface outline-none focus-visible:focus-ring data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary"
              >
                <Checkbox.Indicator className="text-primary-foreground">{now === "some" ? <Minus aria-hidden strokeWidth={3} className="size-3" /> : <Check aria-hidden strokeWidth={3} className="size-3" />}</Checkbox.Indicator>
              </Checkbox.Root>
              <span className="min-w-0 flex-1 truncate">{labelFor(v)}</span>
              <span className={cn("text-meta tabular-nums", v in value ? "text-foreground" : "text-tertiary")}>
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
    <div className="rounded-sm bg-surface-subtle px-2.5 py-2 text-table">
      <ul className={cn("flex flex-col gap-0.5", all && "max-h-48 overflow-y-auto")}>
        {shown.map((r) => (
          <li key={r.id} className="truncate" title={r.title}>
            {r.title}
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-meta text-link hover:underline outline-none focus-visible:focus-ring rounded-xs">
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
      <SheetContent side="right" className="gap-0">
        {mode && <Body key={mode} mode={mode} items={items} roster={roster} onClose={onClose} onDone={onDone} />}
      </SheetContent>
    </Sheet>
  );
}

function Body({ mode, items, roster, onClose, onDone }: { mode: BulkMode; items: LibraryRow[]; roster: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const router = useRouter();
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
  const [emailedTo, setEmailedTo] = useState<string | null>(null);
  const [held, setHeld] = useState<BulkActionResult["held"] | null>(null);
  const ids = items.map((r) => r.id);
  const n = items.length;
  const people = useMemo(() => Object.entries(roster).sort((a, b) => a[1].localeCompare(b[1])), [roster]);
  const approveMax = usePolicy("bulk_approve_max").value;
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
        return n > REVIEW_LINK_MAX ? `One link carries up to ${REVIEW_LINK_MAX} entries.` : reviewMissing(reviewer, note);
      case "decision":
        if (!spec) return "Pick a decision.";
        if (isApproval(choice!) && n > approveMax) return `Approve up to ${approveMax} at once.`;
        return trustMissing(spec, { conditions, note, noteNeeded: spec.needs === "note" });
    }
  })();

  const { offer } = useUndo();
  const finish = (r: BulkActionResult) => {
    if (!r.ok) return setError(r.message);
    router.refresh();
    if (mode === "review" && r.path) {
      toast(r.message);
      setLink(r.path);
      setEmailedTo(r.emailed_to ?? null);
      onDone();
      return;
    }
    announce(r, offer);
    // M21: owner, topics, LOB and date keep the picks so a second change needs no re-pick; a trust decision ends the batch.
    if (mode === "decision") onDone();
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
        return spec ? `${spec.act} · ${entries(n)}` : "Record trust decision";
    }
  })();

  if (link) {
    const url = typeof window === "undefined" ? link : `${window.location.origin}${link}`;
    return (
      <>
        <SheetHeader className="pr-12">
          <SheetTitle>Link made</SheetTitle>
          <SheetDescription>
            One link opens all the entries for {roster[reviewer] ?? "the reviewer"}.{" "}
            {emailedTo ? `It was emailed to ${emailedTo}. It\u2019s shown once here too.` : "Copy it into your own email. It\u2019s shown once, and nothing was sent."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex items-center gap-2 px-4">
          <code className="min-w-0 flex-1 truncate rounded-sm bg-surface-subtle px-2 py-1.5 text-meta">{url}</code>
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
        <ul className="flex flex-col gap-1 overflow-y-auto px-4 text-table">
          {held.map((h) => (
            <li key={h.id} className="flex items-baseline gap-2">
              <Link href={`/content/${h.id}`} className="min-w-0 flex-1 truncate text-link hover:underline outline-none focus-visible:focus-ring rounded-xs" title={h.title}>
                {h.title}
              </Link>
              <span className="shrink-0 text-meta text-muted-foreground">{h.why}</span>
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.requestSubmit();
    }
  };

  // B13: the trust decision is the one trust decision form, the same as the entry's sheet and the review queue.
  if (mode === "decision") {
    return (
      <form
        className="flex h-full flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={onKeyDown}
      >
        <SheetHeader className="pr-12">
          <SheetTitle>{TITLES.decision}</SheetTitle>
          <SheetDescription>{entries(n)} picked. Each entry gets its own decision on the record, under your name.</SheetDescription>
        </SheetHeader>
        <TrustDecisionForm
          choices={BULK_TRUST_CHOICES.filter((c) => !isApproval(c) || approveMax > 0).map((c) => ({
            value: c,
            spec: BULK_TRUST_SPEC[c],
            before: isApproval(c) && n > approveMax ? `Up to ${approveMax} at a time.` : undefined,
            after: isApproval(c) ? "Entries a check flagged are left for their own page." : undefined,
          }))}
          choice={choice}
          onChoice={setChoice}
          conditions={conditions}
          onConditions={setConditions}
          note={note}
          onNote={setNote}
          noteNeeded={spec?.needs === "note"}
          missing={missing}
          pending={pending}
          error={error}
          act={submitLabel}
          actorName={ACTOR}
          lead={<Picked items={items} />}
          bodyClassName="flex-1 overflow-y-auto px-4 pb-4"
          footerClassName="border-t border-border p-4"
        />
      </form>
    );
  }

  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={onKeyDown}
    >
      <SheetHeader className="pr-12">
        <SheetTitle>{TITLES[mode]}</SheetTitle>
        <SheetDescription>
          {entries(n)} picked.{" "}
          {mode === "review"
              ? "One link opens every entry for the reviewer, and you send it. Trust doesn't change until a person approves."
              : "Each entry's history shows the change. You can undo it right after."}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        <Picked items={items} />

        {mode === "owner" && (
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            Owner
            <ChoiceSelect
              value={owner}
              onValueChange={setOwner}
              placeholder="Choose a person"
              options={[{ value: "none", label: "No owner (clear it)" }, ...people.map(([pid, name]) => ({ value: pid, label: name }))]}
            />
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
            <label className="flex items-center gap-2 text-table">
              <input type="checkbox" checked={clearDate} onChange={(e) => setClearDate(e.target.checked)} className={CHECKBOX} />
              Clear the date instead
            </label>
            <p className={HELP}>The entry comes round for review on this date. Approving it later sets the next date from its subject area&rsquo;s cadence.</p>
          </div>
        )}

        {mode === "review" ? (
          // B13: the same send-for-review fields as one answer or entry.
          <ReviewRequestFields
            people={people.map(([pid, name]) => ({ id: pid, name, department: null }))}
            reviewer={reviewer}
            onReviewer={setReviewer}
            ask={note}
            onAsk={setNote}
            due={due}
            onDue={setDue}
            placeholder="Confirm these are still accurate and say who should own them."
          />
        ) : (
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            <span>
              Why (saved with your name) <Optional />
            </span>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} className="min-h-16 font-normal" />
          </label>
        )}

        {error && (
          <FormError>
            {error}
          </FormError>
        )}
      </div>

      <SheetFooter className="border-t border-border">
        <RecordsAs actorName={ACTOR} />
        <div className="flex items-center gap-3">
          <SubmitButton missing={missing} pending={pending} primary={false}>
            {submitLabel}
          </SubmitButton>
        </div>
      </SheetFooter>
    </form>
  );
}
