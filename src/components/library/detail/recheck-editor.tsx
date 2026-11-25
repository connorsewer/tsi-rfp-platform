"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { DatePicker } from "@/components/tsi/date-picker";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { NEVER } from "@/lib/library/keeping-terms";
import { useUndo } from "@/components/shell/undo";
import { undoBulk } from "@/app/content/bulk-actions";

type Result = { ok: boolean; message: string; batch_id?: string };

/** Choice value for "follow the policy for the entry's topics". */
const POLICY = "policy";

/**
 * The entry's next recheck date and how often it comes round, changed in place. The date
 * is only offered on an approved entry, the only kind with one. Approving again sets the next
 * date from the cadence, so a date set here holds until the next recheck.
 */
export function RecheckEditor({
  due,
  cadence,
  cadences,
  policyWords,
  showDate,
  save,
}: {
  /** The stored next recheck date, `YYYY-MM-DD`, else empty. */
  due: string;
  cadence: string;
  cadences: Array<{ value: string; label: string }>;
  /** How often the policy rechecks entries on these topics, e.g. "Every 12 months". */
  policyWords: string;
  showDate: boolean;
  save: (input: { date?: string | null; cadence?: string | null }) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(due);
  const [every, setEvery] = useState(cadence || POLICY);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const did = useId();
  const cid = useId();

  const close = () => {
    setOpen(false);
    setDate(due);
    setEvery(cadence || POLICY);
    setError(null);
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cn(LINK_ALONE, "relative self-start text-meta after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']")}>
        Change recheck
      </button>
    );
  }

  // D-576: an entry on Never has no next date, so the date is not offered while Never is picked.
  const dated = showDate && every !== NEVER;
  const changed = (dated && date !== due) || every !== (cadence || POLICY);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const r = await save({
            ...(dated && date !== due ? { date: date || null } : {}),
            ...(every !== (cadence || POLICY) ? { cadence: every === POLICY ? null : every } : {}),
          });
          if (!r.ok) return setError(r.message);
          // The cycle and the date it moved are one change, and Undo takes both back.
          const batch = r.batch_id;
          if (batch)
            offer({
              message: r.message,
              undo: async () => {
                const u = await undoBulk(batch);
                router.refresh();
                return u;
              },
            });
          else toast(r.message);
          setOpen(false);
          setError(null);
          router.refresh();
        });
      }}
    >
      {dated && (
        <>
          {/* The row above already reads "Next recheck", so the field's label is for screen readers only. */}
          <label htmlFor={did} className="sr-only">
            Next recheck
          </label>
          <DatePicker id={did} value={date} onChange={setDate} className="w-full max-w-44" />
        </>
      )}
      <label htmlFor={cid} className="text-meta text-muted-foreground">
        How often
      </label>
      <ChoiceSelect id={cid} value={every} onValueChange={setEvery} options={[{ value: POLICY, label: `${policyWords}, by policy` }, ...cadences]} className="w-auto self-start" />
      {error && (
        <FormError className="text-meta">
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={changed ? null : "Change something to save."} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
      <p className="text-meta text-tertiary">{every === NEVER ? "It has no next recheck date." : showDate ? "Approving it again sets the next date from how often it is rechecked." : "Approving it sets the next date from this."}</p>
    </form>
  );
}
