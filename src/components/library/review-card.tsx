"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { undoBulk } from "@/app/content/bulk-actions";
import { confirmLeave } from "@/components/tsi/unsaved-guard";
import { useKeys } from "@/components/shell/keymap";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, type BulkTrustChoice } from "@/lib/library/bulk-choices";
import { trustNoteNeeded } from "@/lib/library/trust-decision";
import { TrustDecisionForm, trustMissing } from "./trust-decision-form";

type RecordFn = (content_item_id: string, input: { choice: string; note?: string; conditions?: string }) => Promise<{ ok: boolean; message: string; batch_id?: string }>;

/**
 * D-049. The decision under the entry on the review page, through the one trust
 * decision form. 1 to 6 pick, ⌘↵ records and opens the next entry. The toast offers Undo for ten seconds, which brings the entry back.
 */
export function ReviewCard({ id, title, nextHref, actorName, record, blocking = false }: { id: string; title: string; nextHref: string | null; actorName: string; record: RecordFn; /** Approving needs a note. */ blocking?: boolean }) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [choice, setChoice] = useState<BulkTrustChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { offer } = useUndo();
  const spec = choice ? BULK_TRUST_SPEC[choice] : null;
  const noteNeeded = trustNoteNeeded(spec, choice, blocking);

  const missing = trustMissing(spec, { conditions, note, noteNeeded });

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
        label: i === 0 ? `Choose a decision (1 to ${BULK_TRUST_CHOICES.length})` : undefined,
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
    // The button stays live and says what's missing (SubmitButton), instead of sitting disabled.
    if (missing || !choice) return;
    // An unsaved edit in the editor would be lost, and the decision would land on the saved words.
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
      id="trust-decision"
      aria-label="Trust decision"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <TrustDecisionForm
        choices={BULK_TRUST_CHOICES.map((c) => ({ value: c, spec: BULK_TRUST_SPEC[c] }))}
        choice={choice}
        onChoice={(c) => {
          setChoice(c);
          setError(null);
        }}
        conditions={conditions}
        onConditions={setConditions}
        note={note}
        onNote={setNote}
        noteNeeded={noteNeeded}
        missing={missing}
        pending={pending}
        error={error}
        act={spec?.act ?? "Record trust decision"}
        actorName={actorName}
        keyHints
        primary
        recordsNote={nextHref ? ", then opens the next entry" : undefined}
        columns={2}
        pinned="trust-decision"
      />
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
      { keys: "j", moves: true, label: "Next entry", run: () => go(nextHref) },
      { keys: "k", moves: true, label: "Previous entry", run: () => go(prevHref) },
    ],
    { group: "Review queue" },
  );
  return (
    <p className="sr-only" aria-live="off">
      J for the next entry, K for the one before.
    </p>
  );
}
