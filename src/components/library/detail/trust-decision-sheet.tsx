"use client";

import { Recorder } from "@/components/shell/signed-in";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { CircleX } from "lucide-react";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { BeforeApprove } from "@/lib/library/before-approve";
import { TRUST_CHOICES, TRUST_CHOICE_SPEC, type TrustChoice } from "@/lib/library/trust-decision";
import { BeforeApproveBlock } from "../before-approve";
import { cn } from "@/lib/utils";
import { typingIn } from "../keys";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";

export interface TrustDecisionSheetProps {
  contentItemId: string;
  title: string;
  trustStatus: string;
  /** The person whose name the decision records ("Records as Nikki Parker"). */
  actorName: string;
  historyCount: number;
  /** Audit A-02: the checks on the current text, shown before the choices. */
  checks?: BeforeApprove | null;
  action: (id: string, input: { choice: string; note?: string; conditions?: string }) => Promise<{ ok: boolean; message: string }>;
  /** Audit L-17: retire this entry as replaced by a newer one, linked. */
  replace?: (input: { replacement_id: string; note?: string }) => Promise<{ ok: boolean; message: string }>;
  /** Entries to pick the replacement from. */
  find?: (query: string) => Promise<Array<{ id: string; title: string; trust_status: string }>>;
  /** D-071 (audit L-06): an expert's verdict through a review link, as the decision it suggests. */
  suggested?: { choice: TrustChoice; note: string; conditions: string | null; from: string } | null;
}

type Choice = TrustChoice | "replace";
const REPLACE_SPEC = { label: "Replaced by a newer entry", hint: "Retires this one and links the newer entry, so drafting uses that.", act: "Mark replaced", needs: "none" as const };


/**
 * DESIGN.md "Always-human act" for content trust: no preselected choice, the note rules
 * from TRUST_CHOICE_SPEC, the actor line above the submit, and a button that names the act.
 * T opens it; ⌘↵ submits; Esc asks before throwing away text.
 */
export function TrustDecisionSheet({ contentItemId, title, trustStatus, actorName, historyCount, checks, action, replace, find, suggested }: TrustDecisionSheetProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [replacement, setReplacement] = useState<{ id: string; title: string } | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  // `?decide=1` (the verdict notice's link) opens the sheet with the expert's verdict filled in.
  const [decide, setDecide] = useQueryState("decide");
  const applySuggestion = () => {
    if (!suggested) return;
    setChoice(suggested.choice);
    setNote(suggested.note);
    setConditions(suggested.conditions ?? "");
  };
  // Filled in once, during render, the first time the page opens with `?decide` (no effect needed).
  const [prefilled, setPrefilled] = useState(false);
  if (decide && suggested && !prefilled) {
    setPrefilled(true);
    applySuggestion();
  }
  const sheetOpen = open || !!decide;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "t" || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      e.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const reset = () => {
    setChoice(null);
    setReplacement(null);
    setNote("");
    setConditions("");
    setError(null);
  };

  const { ask, dialog } = useDiscardConfirm();
  const onOpenChange = useCallback(
    async (next: boolean) => {
      if (!next && (note.trim() || conditions.trim()) && !(await ask("Close and discard what you wrote?"))) return;
      setOpen(next);
      if (!next) {
        reset();
        void setDecide(null);
      }
    },
    [note, conditions, setDecide, ask],
  );

  const spec = choice === "replace" ? REPLACE_SPEC : choice ? TRUST_CHOICE_SPEC[choice] : null;
  const choices: Choice[] = replace && find ? [...TRUST_CHOICES, "replace"] : [...TRUST_CHOICES];
  // Approving over a blocked claim or a contradicted figure needs a reason (A-02).
  const noteNeeded = spec?.needs === "note" || (!!checks?.blocking && (choice === "approve_trusted" || choice === "approve_conditions"));
  const missing = !spec
    ? "Pick a decision to record."
    : choice === "replace" && !replacement
      ? "Pick the entry that replaces this one."
      : spec.needs === "conditions" && !conditions.trim()
      ? "Write the conditions to record this."
      : noteNeeded && !note.trim()
        ? "Write why to record this."
        : null;

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!choice || missing || pending) return;
    setError(null);
    start(async () => {
      const result = choice === "replace" ? await replace!({ replacement_id: replacement!.id, note }) : await action(contentItemId, { choice, note, conditions });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(`${result.message} as ${actorName}`);
      setOpen(false);
      reset();
      void setDecide(null);
      router.refresh();
    });
  }

  const current = encode("trust", trustStatus);

  return (
    <>
      {dialog}
      <Button onClick={() => setOpen(true)}>
        Record trust decision <KbdHint onDark>T</KbdHint>
      </Button>
      <Sheet open={sheetOpen} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="gap-0 p-0">
          <form ref={formRef} onSubmit={submit} onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && submit()} className="flex h-full flex-col">
            <div className="border-b border-border px-5 pt-4 pb-3.5 pr-12">
              <SheetTitle className="text-title-sm font-semibold">Record trust decision</SheetTitle>
              <SheetDescription className="mt-1 line-clamp-2 text-table text-muted-foreground" title={title}>
                {title}
              </SheetDescription>
              <div className="mt-3 flex items-center gap-2 text-table text-muted-foreground">
                <span>Now</span>
                <GovernanceChip family={current.family} label={current.label} icon={current.icon} />
                <span>· {historyCount === 0 ? "no earlier decisions" : `${historyCount} earlier ${historyCount === 1 ? "decision" : "decisions"}`}</span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {checks && <BeforeApproveBlock checks={checks} className="mb-4 border-b border-border pb-4" />}
              {suggested && (
                <p className="mb-4 flex flex-wrap items-baseline gap-x-2 border-b border-border pb-4 text-table text-muted-foreground">
                  <span>
                    {suggested.from} suggests <span className="text-foreground">{TRUST_CHOICE_SPEC[suggested.choice].label.toLowerCase()}</span>.
                  </span>
                  {choice !== suggested.choice && (
                    <button type="button" onClick={applySuggestion} className="text-link underline-offset-2 hover:underline focus-visible:focus-ring">
                      Use it
                    </button>
                  )}
                </p>
              )}
              <div id={`${id}-choice`} className="mb-2 text-table text-muted-foreground">
                Decision
              </div>
              <RadioGroup aria-labelledby={`${id}-choice`} value={choice} onValueChange={(v) => setChoice(v as Choice)} className="flex flex-col gap-1">
                {choices.map((c) => {
                  const s = c === "replace" ? REPLACE_SPEC : TRUST_CHOICE_SPEC[c];
                  return (
                    <label
                      key={c}
                      className={cn(
                        "flex cursor-pointer gap-2.5 rounded-sm border px-3 py-2 hover:bg-surface-hover",
                        choice === c ? "border-foreground bg-surface" : "border-border",
                      )}
                    >
                      <Radio.Root
                        value={c}
                        className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:focus-ring data-checked:border-primary"
                      >
                        <Radio.Indicator className="size-2 rounded-full bg-primary" />
                      </Radio.Root>
                      <span className="min-w-0">
                        <span className="block text-body">{s.label}</span>
                        <span className="block text-meta text-muted-foreground">
                          {s.hint}
                          {s.needs === "note" && " A note is required."}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>

              {choice === "approve_conditions" && (
                <div className="mt-4">
                  <label htmlFor={`${id}-conditions`} className="mb-1.5 block text-table">
                    Conditions <span className="text-muted-foreground">(required)</span>
                  </label>
                  <Textarea id={`${id}-conditions`} value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-16" />
                </div>
              )}

              {choice === "replace" && find && <ReplacementPicker find={find} picked={replacement} onPick={setReplacement} />}

              <div className="mt-4">
                <label htmlFor={`${id}-note`} className="mb-1.5 block text-table">
                  Why (saved with your name) <span className="text-muted-foreground">{noteNeeded ? "(required)" : "(optional)"}</span>
                </label>
                <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-20" />
              </div>

              {error && (
                <p role="alert" className="mt-3 flex items-start gap-1.5 text-table text-gov-contradicts">
                  <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {error}
                </p>
              )}
            </div>

            <div className="border-t border-border px-5 py-3.5">
              <p className="mb-2.5 text-table text-muted-foreground">
                Records as <span className="text-foreground"><Recorder fallback={actorName} /></span>
              </p>
              <div className="flex items-center gap-3">
                <Button type="submit" disabled={!!missing || pending} aria-describedby={missing ? `${id}-why` : undefined}>
                  {pending ? "Recording" : (spec?.act ?? "Record trust decision")}
                  {!missing && !pending && <KbdHint onDark>⌘↵</KbdHint>}
                </Button>
                {missing && (
                  <span id={`${id}-why`} className="text-meta text-muted-foreground">
                    {missing}
                  </span>
                )}
              </div>
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** Finds the newer entry by its words. Retired entries and this one aren't offered. */
function ReplacementPicker({
  find,
  picked,
  onPick,
}: {
  find: (query: string) => Promise<Array<{ id: string; title: string; trust_status: string }>>;
  picked: { id: string; title: string } | null;
  onPick: (p: { id: string; title: string } | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Array<{ id: string; title: string; trust_status: string }> | null>(null);
  const id = useId();
  useEffect(() => {
    if (query.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => void find(query).then((r) => live && setHits(r)), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, find]);

  if (picked) {
    return (
      <div className="mt-4 text-table">
        <div className="mb-1.5 text-muted-foreground">Replaced by</div>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 break-words">{picked.title}</span>
          <button type="button" onClick={() => onPick(null)} className="text-link underline-offset-2 hover:underline outline-none focus-visible:focus-ring">
            Change
          </button>
        </p>
      </div>
    );
  }
  return (
    <div className="mt-4 text-table">
      <label htmlFor={id} className="mb-1.5 block">
        Replaced by <span className="text-muted-foreground">(required)</span>
      </label>
      <input
        id={id}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search the library for the newer entry"
        autoComplete="off"
        className="h-(--control-h) w-full rounded-sm border border-border-strong bg-surface px-2 text-table outline-none focus-visible:focus-ring"
      />
      {query.trim().length >= 2 && hits && (
        <ul className="mt-1.5 flex max-h-56 flex-col overflow-y-auto rounded-sm border border-border">
          {hits.length === 0 && <li className="px-2.5 py-2 text-muted-foreground">No entry in use matches.</li>}
          {hits.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                onClick={() => onPick({ id: h.id, title: h.title })}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-surface-hover outline-none focus-visible:focus-ring focus-visible:-outline-offset-2"
              >
                <span className="min-w-0 flex-1 truncate">{h.title}</span>
                <GovernanceChip {...chip(h.trust_status)} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function chip(status: string) {
  const e = encode("trust", status);
  return { family: e.family, label: e.label, icon: e.icon };
}
