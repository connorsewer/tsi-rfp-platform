"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { costWords, type SheetMark } from "@/lib/export/sheet-mark-words";
import { toast } from "sonner";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";

type Said = { ok: boolean; message: string };
export type SheetMarkValue = SheetMark;

/** What the Draft row knows about its X marks; built on the server from `answer_slot.marks`, so no file is opened. */
export interface SheetMarksView {
  mark: SheetMarkValue | null;
  /** The marks the buyer's sheet has, in its column order and words (three on a partly / fully / no sheet, two on a Meets / Does Not Meet sheet; D-562). */
  choices: Array<{ value: SheetMarkValue; label: string }>;
  /** The cost column's header in the buyer's words; null when the sheet has no cost column. */
  cost_label: string | null;
  cost: boolean | null;
  /** "Neil chose this, Nov 10": the person and day of the latest choice, or null when nothing is chosen. */
  chose: string | null;
  /** D-593 PR C: Signet's suggested mark (`lib/write/suggested-mark.ts`); null when there is none. */
  suggested: { mark: SheetMarkValue | null; word: string | null; reason: string; current: boolean; hash: string; marked: boolean } | null;
}

const COSTS: Array<{ value: "yes" | "no"; label: string }> = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];
const PART =
  "flex min-h-9 items-center justify-center gap-1.5 border-r border-border bg-surface px-3 text-table font-medium py-1.5 text-center text-balance outline-none transition-colors duration-(--dur-1) last:border-r-0 hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 data-checked:bg-surface-selected data-checked:text-foreground data-checked:shadow-[inset_0_0_0_2px_var(--color-primary)] data-disabled:cursor-default pointer-coarse:min-h-11";
const GROUP = "grid w-full overflow-hidden rounded-md border border-border @md:w-auto";


/**
 * D-451. The X a person chooses for this question's row in the buyer's spreadsheet, and the buyer's
 * additional cost column when the sheet has one. Segmented radio groups (D-338's pattern): nothing is
 * chosen until a person chooses, arrow keys move between parts, 44 px on touch. Each press saves at
 * once with an Undo; Undo is the only way a mark comes off, and Ask never takes one off.
 */
export function SheetMarks({
  rfpId,
  requirementId,
  view,
  canWrite,
  mark,
  clear,
  cost,
  takeSuggested,
  suggest,
  hasAnswer,
  suggestCost,
}: {
  rfpId: string;
  requirementId: string;
  view: SheetMarksView;
  canWrite: boolean;
  mark: (rfpId: string, requirementId: string, mark: SheetMarkValue) => Promise<Said>;
  clear: (rfpId: string, requirementId: string) => Promise<Said>;
  cost: (rfpId: string, requirementId: string, cost: boolean | null) => Promise<Said>;
  takeSuggested: (rfpId: string, requirementId: string, hash: string) => Promise<Said>;
  suggest: (rfpId: string, requirementId: string) => Promise<Said>;
  /** The row has an answer to read, so Signet can suggest a mark. */
  hasAnswer: boolean;
  /** "(about $0.004)": what one suggestion costs, said beside Suggest a mark and Suggest again. */
  suggestCost: string | null;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState(view.mark);
  const [costNow, setCostNow] = useState(view.cost);
  // A choice saved elsewhere (another writer, Ask's card) arrives with the refresh and replaces what this row shows.
  const [seen, setSeen] = useState({ mark: view.mark, cost: view.cost });
  if (seen.mark !== view.mark || seen.cost !== view.cost) {
    setSeen({ mark: view.mark, cost: view.cost });
    setChosen(view.mark);
    setCostNow(view.cost);
  }
  // What the row holds now, for Undo and a failed save, read when they run rather than when the press was made.
  const now = useRef({ mark: view.mark, cost: view.cost });
  useEffect(() => {
    now.current = { mark: chosen, cost: costNow };
  }, [chosen, costNow]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const markId = useId();
  const word = (m: SheetMarkValue | null) => view.choices.find((c) => c.value === m)?.label ?? "Not marked yet";
  const costId = useId();
  const [asking, setAsking] = useState(false);

  if (!canWrite)
    return (
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-table">
        <span>
          <span className="text-muted-foreground">Mark in the buyer&apos;s spreadsheet: </span>
          {word(view.mark)}
        </span>
        {view.cost_label && (
          <span>
            <span className="text-muted-foreground">{view.cost_label}: </span>
            {costWords(view.cost)}
          </span>
        )}
      </p>
    );

  // Saves go one after another, so the last press is the last word. A save that throws is said, and the queue goes on.
  const run = (save: () => Promise<Said>, undo: (() => void) | null, back: () => void) => {
    queue.current = queue.current.then(async () => {
      const r = await save().catch((): Said => ({ ok: false, message: "That did not save. Reload the page and try again." }));
      if (!r.ok) {
        back();
        toast.error(r.message);
        return;
      }
      if (undo) toast(r.message, { action: { label: "Undo", onClick: undo } });
      router.refresh();
    });
  };

  // Undo takes back this press only while it is still the row's choice; a later press has replaced it otherwise.
  const pickMark = (next: SheetMarkValue | null, said = true) => {
    const before = now.current.mark;
    now.current = { ...now.current, mark: next };
    setChosen(next);
    run(
      () => (next ? mark(rfpId, requirementId, next) : clear(rfpId, requirementId)),
      said ? () => (now.current.mark === next ? pickMark(before, false) : toast("A later choice replaced this one, so there is nothing to undo.")) : null,
      () => now.current.mark === next && setChosen(before),
    );
  };
  // D-593 PR C: Use this is the person's press on Signet's suggestion. Undo takes the mark back off, as for any first mark.
  const useIt = (s: NonNullable<SheetMarksView["suggested"]>) => {
    if (!s.mark) return;
    const next = s.mark;
    now.current = { ...now.current, mark: next };
    setChosen(next);
    run(
      () => takeSuggested(rfpId, requirementId, s.hash),
      () => (now.current.mark === next ? pickMark(null, false) : toast("A later choice replaced this one, so there is nothing to undo.")),
      () => now.current.mark === next && setChosen(null),
    );
  };
  const askAgain = async () => {
    setAsking(true);
    const r = await suggest(rfpId, requirementId).catch((): Said => ({ ok: false, message: "Signet could not suggest a mark. Try again." }));
    setAsking(false);
    if (!r.ok) toast.error(r.message);
    router.refresh();
  };

  const pickCost = (next: boolean | null, said = true) => {
    const before = now.current.cost;
    now.current = { ...now.current, cost: next };
    setCostNow(next);
    run(
      () => cost(rfpId, requirementId, next),
      said ? () => (now.current.cost === next ? pickCost(before, false) : toast("A later choice replaced this one, so there is nothing to undo.")) : null,
      () => now.current.cost === next && setCostNow(before),
    );
  };

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-7 gap-y-2 border-y border-divider py-2.5 text-table">
      <div className="flex w-full flex-col gap-1.5 @md:w-auto @md:flex-row @md:items-center @md:gap-2.5">
        <span id={markId} className="text-muted-foreground">
          Mark in the buyer&apos;s spreadsheet
        </span>
        <RadioGroup aria-labelledby={markId} value={chosen} onValueChange={(v) => pickMark(v as SheetMarkValue)} className={`${GROUP} ${view.choices.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
          {view.choices.map((o) => (
            <Radio.Root key={o.value} value={o.value} className={PART}>
              <Radio.Indicator keepMounted={false}>
                <Check aria-hidden className="size-4" />
              </Radio.Indicator>
              <Unbroken words={o.label} />
            </Radio.Root>
          ))}
        </RadioGroup>
      </div>
      {view.cost_label && (
        <div className="flex w-full flex-col gap-1.5 @md:w-auto @md:flex-row @md:items-center @md:gap-2.5">
          {/* The buyer's own header words, in full: on a phone a long one wraps above its choice. */}
          <span id={costId} className="text-pretty text-muted-foreground">
            {view.cost_label}
          </span>
          <RadioGroup aria-labelledby={costId} value={costNow === null ? null : costNow ? "yes" : "no"} onValueChange={(v) => pickCost(v === "yes")} className={`${GROUP} grid-cols-2`}>
            {COSTS.map((o) => (
              <Radio.Root key={o.value} value={o.value} className={PART}>
                <Radio.Indicator keepMounted={false}>
                  <Check aria-hidden className="size-4" />
                </Radio.Indicator>
                {o.label}
              </Radio.Root>
            ))}
          </RadioGroup>
        </div>
      )}
      <span className="text-muted-foreground">{view.chose ?? "Not marked yet"}</span>
      <SuggestedLine suggested={view.suggested} chosen={chosen} hasAnswer={hasAnswer} asking={asking} cost={suggestCost} onUse={useIt} onAsk={() => void askAgain()} />
    </div>
  );
}

const LINK = `${LINK_ALONE} pointer-coarse:min-h-11 aria-busy:cursor-progress`;

/**
 * D-593 PR C. Signet's suggested mark under the mark, never chosen for the person. With no mark: the suggestion and Use this,
 * or Suggest again when the answer changed. With a mark that differs: one quiet line. Nothing when they agree.
 */
function SuggestedLine({
  suggested: s,
  chosen,
  hasAnswer,
  asking,
  cost,
  onUse,
  onAsk,
}: {
  suggested: SheetMarksView["suggested"];
  chosen: SheetMarkValue | null;
  hasAnswer: boolean;
  asking: boolean;
  cost: string | null;
  onUse: (s: NonNullable<SheetMarksView["suggested"]>) => void;
  onAsk: () => void;
}) {
  if (chosen) {
    if (!s?.mark || !s.current || s.mark === chosen) return null;
    return <p className="w-full text-pretty text-muted-foreground">Signet suggested {s.word}.</p>;
  }
  // A press that starts a model read says what it costs beside it, as Draft this answer does.
  const again = (label: string) => (
    <>
      <button type="button" className={LINK} aria-busy={asking} onClick={() => !asking && onAsk()}>
        {asking ? "Reading the answer…" : label}
      </button>
      {cost && <span className="text-muted-foreground">{cost}</span>}
    </>
  );
  if (!s) return hasAnswer ? <p className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">{again("Suggest a mark")}</p> : null;
  if (!s.current)
    return (
      <p className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-pretty text-muted-foreground">
        <span>{s.word ? `Signet suggested ${s.word} for an earlier answer.` : "Signet read an earlier answer."}</span>
        {again("Suggest again")}
      </p>
    );
  if (!s.mark) return <p className="w-full text-pretty text-muted-foreground">Signet cannot tell the mark from the answer.</p>;
  return (
    <p className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-pretty">
      <span>
        Signet suggests <span className="font-medium">{s.word}</span>.{s.reason ? ` ${s.reason.replace(/\.?$/, ".")}` : ""}
      </span>
      <Button type="button" variant="outline" size="sm" className="pointer-coarse:min-h-11" onClick={() => onUse(s)}>
        Use this mark
      </Button>
    </p>
  );
}

/** A buyer's word with a hyphen ("Non-Compliant") wraps whole on a phone, never as "Non-" over "Compliant"; the words read the same. */
function Unbroken({ words }: { words: string }) {
  return (
    <span>
      {words.split(/(\s+)/).map((w, i) => (w.includes("-") ? <span key={i} className="whitespace-nowrap">{w}</span> : w))}
    </span>
  );
}
