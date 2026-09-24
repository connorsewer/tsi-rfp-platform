"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { CircleX } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { undoBulk } from "@/app/content/bulk-actions";
import { FIELD_LABEL } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { overlayOpen } from "@/components/tsi/unsaved-guard";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, isApproval, type BulkTrustChoice } from "@/lib/library/bulk-choices";
import { cn } from "@/lib/utils";

type RecordFn = (content_item_id: string, input: { choice: string; note?: string; conditions?: string }) => Promise<{ ok: boolean; message: string; batch_id?: string }>;

/** Keys stay out of the way while someone is typing. */
function typing(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
}
const plain = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;

/**
 * D-049 (audit L-02). The decision under the entry on the review page. 1 to 6 pick, N goes to
 * the note, ⌘↵ records and opens the next entry. The toast offers Undo for ten seconds, which
 * brings the entry back.
 */
export function ReviewCard({ id, title, nextHref, actorName, record, blocking = false }: { id: string; title: string; nextHref: string | null; actorName: string; record: RecordFn; /** Audit A-02: approving needs a note. */ blocking?: boolean }) {
  const router = useRouter();
  const formId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [choice, setChoice] = useState<BulkTrustChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const spec = choice ? BULK_TRUST_SPEC[choice] : null;
  const noteNeeded = spec?.needs === "note" || (blocking && !!choice && isApproval(choice));

  const missing = !spec
    ? "Pick a decision."
    : spec.needs === "conditions" && !conditions.trim()
      ? "Write the conditions."
      : noteNeeded && !note.trim()
        ? "Write why."
        : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Audit IX-09: keys typed in a sheet or the palette stay there.
      if (e.defaultPrevented || overlayOpen(formRef.current)) return;
      // ⌘↵ records from anywhere on the page, the note included.
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        // ⌘↵ inside another form (the entry's editor) saves that form, not the decision.
        const other = (e.target as HTMLElement | null)?.closest?.("form");
        if (other && other !== formRef.current) return;
        e.preventDefault();
        formRef.current?.requestSubmit();
        return;
      }
      if (typing(e) || !plain(e)) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= BULK_TRUST_CHOICES.length) {
        e.preventDefault();
        setChoice(BULK_TRUST_CHOICES[n - 1]);
        setError(null);
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        noteRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const submit = () => {
    if (missing || pending || !choice) return;
    const here = `${window.location.pathname}${window.location.search}`;
    start(async () => {
      const r = await record(id, { choice, note, conditions });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const batch = r.batch_id;
      toast(`${r.message.replace(/\.$/, "")}: ${title}`, {
        duration: 10_000,
        action: batch
          ? {
              label: "Undo",
              onClick: () =>
                void undoBulk(batch).then((u) => {
                  if (!u.ok) return toast.error(u.message);
                  toast(u.message);
                  router.push(here);
                  router.refresh();
                }),
            }
          : undefined,
      });
      if (nextHref) router.push(nextHref);
      else router.refresh();
    });
  };

  return (
    <form
      ref={formRef}
      aria-label="Decision"
      className="flex flex-col gap-3 rounded-md border border-border px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <RadioGroup
        aria-label="Decision"
        value={choice}
        onValueChange={(v) => {
          setChoice(v as BulkTrustChoice);
          setError(null);
        }}
        className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
      >
        {BULK_TRUST_CHOICES.map((c, i) => (
          <label key={c} className={cn("flex cursor-pointer items-center gap-2 rounded-sm border px-2.5 py-1.5 text-[13px] hover:bg-surface-hover", choice === c ? "border-foreground bg-surface" : "border-border")}>
            <Radio.Root
              value={c}
              className="grid size-3.5 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-primary"
            >
              <Radio.Indicator className="size-1.5 rounded-full bg-primary" />
            </Radio.Root>
            <span className="min-w-0 flex-1 truncate">{BULK_TRUST_SPEC[c].label}</span>
            <KbdHint>{i + 1}</KbdHint>
          </label>
        ))}
      </RadioGroup>
      {spec && <p className="-mt-1 text-xs text-muted-foreground">{spec.hint}</p>}

      {choice === "approve_conditions" && (
        <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
          <span>
            Conditions <span className="font-normal text-muted-foreground">(required)</span>
          </span>
          <Textarea value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-14 font-normal" />
        </label>
      )}

      <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
        <span className="flex items-center gap-1.5">
          Why (saved with your name) <span className="font-normal text-muted-foreground">{noteNeeded ? "(required)" : "(optional)"}</span>
          <KbdHint className="ml-auto">N</KbdHint>
        </span>
        <Textarea ref={noteRef} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-14 font-normal" />
      </label>

      {error && (
        <p role="alert" className="flex items-start gap-1.5 text-[13px] text-gov-contradicts">
          <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!!missing || pending} aria-describedby={missing ? `${formId}-why` : undefined}>
          {pending ? "Saving" : nextHref ? "Record and next" : "Record"}
          {!missing && !pending && <KbdHint onDark>⌘↵</KbdHint>}
        </Button>
        {missing && (
          <span id={`${formId}-why`} className="text-xs text-muted-foreground">
            {missing}
          </span>
        )}
        <span className="ml-auto text-[13px] text-muted-foreground">
          Records as <span className="text-foreground">{actorName}</span>
        </span>
      </div>
    </form>
  );
}

/** J opens the next entry in the queue, K the one before. */
export function ReviewKeys({ prevHref, nextHref }: { prevHref: string | null; nextHref: string | null }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || !plain(e) || overlayOpen()) return;
      const to = e.key === "j" ? nextHref : e.key === "k" ? prevHref : null;
      if (!to) return;
      e.preventDefault();
      router.push(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, prevHref, nextHref]);
  return (
    <p className="sr-only" aria-live="off">
      J for the next entry, K for the one before.
    </p>
  );
}
