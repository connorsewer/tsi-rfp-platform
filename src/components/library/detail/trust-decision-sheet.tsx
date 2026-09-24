"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { CircleX } from "lucide-react";
import { useRouter } from "next/navigation";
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
}


/**
 * DESIGN.md "Always-human act" for content trust: no preselected choice, the note rules
 * from TRUST_CHOICE_SPEC, the actor line above the submit, and a button that names the act.
 * T opens it; ⌘↵ submits; Esc asks before throwing away text.
 */
export function TrustDecisionSheet({ contentItemId, title, trustStatus, actorName, historyCount, checks, action }: TrustDecisionSheetProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<TrustChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();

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
    setNote("");
    setConditions("");
    setError(null);
  };

  const onOpenChange = useCallback(
    (next: boolean) => {
      if (!next && (note.trim() || conditions.trim()) && !window.confirm("Close and discard what you wrote?")) return;
      setOpen(next);
      if (!next) reset();
    },
    [note, conditions],
  );

  const spec = choice ? TRUST_CHOICE_SPEC[choice] : null;
  // Approving over a blocked claim or a contradicted figure needs a reason (A-02).
  const noteNeeded = spec?.needs === "note" || (!!checks?.blocking && (choice === "approve_trusted" || choice === "approve_conditions"));
  const missing = !spec
    ? "Pick a decision to record."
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
      const result = await action(contentItemId, { choice, note, conditions });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(`${result.message} as ${actorName}`);
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  const current = encode("trust", trustStatus);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        Record trust decision <KbdHint onDark>T</KbdHint>
      </Button>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-[440px] gap-0 p-0 data-[side=right]:sm:max-w-[440px]">
          <form ref={formRef} onSubmit={submit} onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && submit()} className="flex h-full flex-col">
            <div className="border-b border-border px-5 pt-4 pb-3.5 pr-12">
              <SheetTitle className="text-base leading-[22px] font-semibold">Record trust decision</SheetTitle>
              <SheetDescription className="mt-1 line-clamp-2 text-[13px] text-muted-foreground" title={title}>
                {title}
              </SheetDescription>
              <div className="mt-3 flex items-center gap-2 text-[13px] text-muted-foreground">
                <span>Now</span>
                <GovernanceChip family={current.family} label={current.label} icon={current.icon} />
                <span>· {historyCount === 0 ? "no earlier decisions" : `${historyCount} earlier ${historyCount === 1 ? "decision" : "decisions"}`}</span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {checks && <BeforeApproveBlock checks={checks} className="mb-4 border-b border-border pb-4" />}
              <div id={`${id}-choice`} className="mb-2 text-[13px] text-muted-foreground">
                Decision
              </div>
              <RadioGroup aria-labelledby={`${id}-choice`} value={choice} onValueChange={(v) => setChoice(v as TrustChoice)} className="flex flex-col gap-1">
                {TRUST_CHOICES.map((c) => {
                  const s = TRUST_CHOICE_SPEC[c];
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
                        className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-border-strong bg-surface outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-checked:border-primary"
                      >
                        <Radio.Indicator className="size-2 rounded-full bg-primary" />
                      </Radio.Root>
                      <span className="min-w-0">
                        <span className="block text-sm">{s.label}</span>
                        <span className="block text-xs text-muted-foreground">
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
                  <label htmlFor={`${id}-conditions`} className="mb-1.5 block text-[13px]">
                    Conditions <span className="text-muted-foreground">(required)</span>
                  </label>
                  <Textarea id={`${id}-conditions`} value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Canada only. Not for healthcare RFPs." className="min-h-16" />
                </div>
              )}

              <div className="mt-4">
                <label htmlFor={`${id}-note`} className="mb-1.5 block text-[13px]">
                  Why (saved with your name) <span className="text-muted-foreground">{noteNeeded ? "(required)" : "(optional)"}</span>
                </label>
                <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-20" />
              </div>

              {error && (
                <p role="alert" className="mt-3 flex items-start gap-1.5 text-[13px] text-gov-contradicts">
                  <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {error}
                </p>
              )}
            </div>

            <div className="border-t border-border px-5 py-3.5">
              <p className="mb-2.5 text-[13px] text-muted-foreground">
                Records as <span className="text-foreground">{actorName}</span>
              </p>
              <div className="flex items-center gap-3">
                <Button type="submit" disabled={!!missing || pending} aria-describedby={missing ? `${id}-why` : undefined}>
                  {pending ? "Recording" : (spec?.act ?? "Record trust decision")}
                  {!missing && !pending && <KbdHint onDark>⌘↵</KbdHint>}
                </Button>
                {missing && (
                  <span id={`${id}-why`} className="text-xs text-muted-foreground">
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
