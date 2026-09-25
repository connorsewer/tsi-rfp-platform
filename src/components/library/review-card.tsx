"use client";

import { Recorder } from "@/components/shell/signed-in";
import { Optional } from "@/components/tsi/form-field";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { CircleX } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { undoBulk } from "@/app/content/bulk-actions";
import { FIELD_LABEL } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { confirmLeave } from "@/components/tsi/unsaved-guard";
import { useKeys } from "@/components/shell/keymap";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, isApproval, type BulkTrustChoice } from "@/lib/library/bulk-choices";
import { cn } from "@/lib/utils";

type RecordFn = (content_item_id: string, input: { choice: string; note?: string; conditions?: string }) => Promise<{ ok: boolean; message: string; batch_id?: string }>;

/**
 * D-049 (audit L-02). The decision under the entry on the review page. 1 to 6 pick, ⌘↵ records
 * and opens the next entry. The toast offers Undo for ten seconds, which brings the entry back.
 */
export function ReviewCard({ id, title, nextHref, actorName, record, blocking = false }: { id: string; title: string; nextHref: string | null; actorName: string; record: RecordFn; /** Audit A-02: approving needs a note. */ blocking?: boolean }) {
  const router = useRouter();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [choice, setChoice] = useState<BulkTrustChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { offer } = useUndo();
  const spec = choice ? BULK_TRUST_SPEC[choice] : null;
  const noteNeeded = spec?.needs === "note" || (blocking && !!choice && isApproval(choice));

  const missing = !spec
    ? "Pick a decision."
    : spec.needs === "conditions" && !conditions.trim()
      ? "Write the conditions."
      : noteNeeded && !note.trim()
        ? "Write why."
        : null;

  useKeys(
    [
      {
        // ⌘↵ records from anywhere on the page, the note included.
        keys: "mod+enter",
        label: nextHref ? "Record and open the next entry" : "Record the decision",
        run: (e) => {
          // ⌘↵ inside another form (the entry's editor) saves that form, not the decision.
          const other = (e.target as HTMLElement | null)?.closest?.("form");
          if (other && other !== formRef.current) return false;
          formRef.current?.requestSubmit();
        },
      },
      ...BULK_TRUST_CHOICES.map((c, i) => ({
        keys: String(i + 1),
        label: i === 0 ? `Pick a decision (1 to ${BULK_TRUST_CHOICES.length})` : undefined,
        run: () => {
          setChoice(c);
          setError(null);
        },
      })),
    ],
    { layer: "page", within: formRef, group: "Review queue" },
  );

  const submit = async () => {
    if (pending) return;
    // Audit IX-05: the button stays live and says what's missing, instead of sitting disabled.
    if (missing || !choice) return setError(missing ?? "Pick a decision.");
    // Audit IX-25: an unsaved edit in the editor would be lost, and the decision would land on the saved words.
    if (!(await confirmLeave())) return;
    const here = `${window.location.pathname}${window.location.search}`;
    start(async () => {
      const r = await record(id, { choice, note, conditions });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const batch = r.batch_id;
      const message = `${r.message.replace(/\.$/, "")}: ${title}`;
      // D-049, D-100: written at once (it is a batch record), with a reversing Undo on the toast and ⌘Z.
      if (batch) offer({ message, undo: () => undoBulk(batch), back: here });
      else toast(message);
      if (nextHref) router.push(nextHref);
      else router.refresh();
    });
  };

  return (
    <form
      ref={formRef}
      aria-label="Decision"
      className="@container flex flex-col gap-3 rounded-md border border-border px-5 py-4"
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
        // Audit 2 LI-01: columns follow the card, not the screen, so "Approve as trusted" and "Approve with conditions" never both cut to "Approve …".
        className="grid grid-cols-1 gap-1.5 @sm:grid-cols-2 @2xl:grid-cols-3"
      >
        {BULK_TRUST_CHOICES.map((c, i) => (
          // Keys 1 to 6 pick a decision; the number shows on hover instead of on every tile (audit IX-42).
          <label key={c} title={`Key ${i + 1}`} className={cn("flex cursor-pointer items-center gap-2 rounded-sm border px-2.5 py-1.5 text-table transition-colors duration-(--dur-1) hover:bg-surface-hover", choice === c ? "border-foreground bg-surface" : "border-border")}>
            <Radio.Root
              value={c}
              className="grid size-3.5 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:focus-ring data-checked:border-primary"
            >
              <Radio.Indicator className="size-1.5 rounded-full bg-primary" />
            </Radio.Root>
            <span className="min-w-0 flex-1 text-pretty">{BULK_TRUST_SPEC[c].label}</span>
          </label>
        ))}
      </RadioGroup>
      {spec && <p className="-mt-1 text-meta text-muted-foreground">{spec.hint}</p>}

      {choice === "approve_conditions" && (
        <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
          <span>
            Conditions
          </span>
          <Textarea value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-14 font-normal" />
        </label>
      )}

      <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
        <span>
          Why {!noteNeeded && <Optional />}
        </span>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} className="min-h-14 font-normal" />
      </label>

      {error && (
        <p role="alert" className="flex items-start gap-1.5 text-table text-gov-contradicts">
          <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending} aria-describedby={missing ? `${formId}-why` : undefined}>
          {nextHref ? "Record and next" : "Record"}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
        {missing && (
          <span id={`${formId}-why`} className="text-meta text-muted-foreground">
            {missing}
          </span>
        )}
        <span className="ml-auto text-table text-muted-foreground">
          Records as <span className="text-foreground"><Recorder fallback={actorName} /></span>
        </span>
      </div>
    </form>
  );
}

/** J opens the next entry in the queue, K the one before. */
export function ReviewKeys({ prevHref, nextHref }: { prevHref: string | null; nextHref: string | null }) {
  const router = useRouter();
  const go = (to: string | null) => {
    if (!to) return false;
    void confirmLeave().then((leave) => leave && router.push(to));
  };
  useKeys(
    [
      { keys: "j", label: "Next entry", run: () => go(nextHref) },
      { keys: "k", label: "Previous entry", run: () => go(prevHref) },
    ],
    { group: "Review queue" },
  );
  return (
    <p className="sr-only" aria-live="off">
      J for the next entry, K for the one before.
    </p>
  );
}
