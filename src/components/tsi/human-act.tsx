"use client";

import { Recorder } from "@/components/shell/signed-in";
import { useRouter } from "next/navigation";
import { createContext, useContext, useTransition } from "react";
import { toast } from "sonner";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** Every act server action returns this shape. */
export interface ActResult {
  ok: boolean;
  message: string;
  /** A review link the act made, shown once (audit E-01). */
  path?: string;
  expires_at?: string;
}

export const LEGEND = "mb-1.5 text-table";
export const FIELD_LABEL = "text-table";
/** Every native checkbox and radio: one accent (the text ink) and one focus ring (design audit CS-16). */
export const CHOICE_INPUT = "shrink-0 accent-foreground focus-visible:focus-ring";
export const RADIO = `size-3.5 ${CHOICE_INPUT}`;
export const CHECKBOX = `size-4 ${CHOICE_INPUT}`;
export const HELP = "text-xs text-pretty text-muted-foreground";

/** A radio as a bordered row, the gate sheet's pattern. */
export function choiceClass(on: boolean): string {
  return `flex h-8 cursor-pointer items-center gap-2 rounded-sm border px-2 text-table ${on ? "border-activity bg-selection" : "border-border hover:bg-surface-hover"}`;
}

/**
 * Where to go once an act is recorded, when the form is hosted somewhere other than its
 * own page. Today wraps a stage's form in this so recording it moves to the next act;
 * on the stage page nothing provides it and the page refreshes in place.
 */
const AfterActContext = createContext<string | null>(null);

/** When an act inside AfterAct last recorded, so the next act can settle in (audit 2 P10). */
let recordedAt = 0;
export const recordedJustNow = (): boolean => Date.now() - recordedAt < 3_000;
/** Call just before moving on to the next act after a record. */
export const markRecorded = (): void => {
  recordedAt = Date.now();
};

export function AfterAct({ href, children }: { href: string; children: React.ReactNode }) {
  return <AfterActContext.Provider value={href}>{children}</AfterActContext.Provider>;
}

/** Runs an act's server action: a toast on success, the guard's message inline on failure. */
export function useActSubmit(rfpId: string, submit: (rfp_id: string, formData: FormData) => Promise<ActResult>, onDone?: (result: ActResult) => void) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const after = useContext(AfterActContext);
  const run = (formData: FormData, setError: (m: string | null) => void) => {
    setError(null);
    start(async () => {
      const r = await submit(rfpId, formData);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      onDone?.(r);
      if (after) {
        markRecorded();
        router.replace(after, { scroll: false });
      } else router.refresh();
    });
  };
  return { pending, run };
}

/** HumanActForm footer: the error, one act-named button with ⌘↵, and who it records as. */
export function ActFooter({
  act,
  actorName,
  pending,
  missing,
  error,
  note,
}: {
  act: string;
  actorName: string;
  pending: boolean;
  /** Why the button is disabled, in words. */
  missing: string | null;
  error: string | null;
  note?: React.ReactNode;
}) {
  return (
    <>
      {error && (
        <p role="alert" className="text-table text-pretty text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" data-primary-act disabled={!!missing || pending} aria-busy={pending}>
          {pending && <Spinner />}
          {act}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
        <span className="text-xs text-muted-foreground">
          Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
          {note}
          {missing ? ` · ${missing}` : ""}
        </span>
      </div>
    </>
  );
}

/** ⌘↵ submits from anywhere inside the form, text fields included. */
export function submitOnModEnter(e: React.KeyboardEvent<HTMLFormElement>): boolean {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    e.currentTarget.requestSubmit();
    return true;
  }
  return false;
}

export function typingInField(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  return !!t && (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) ? (t as HTMLInputElement).type !== "radio" && (t as HTMLInputElement).type !== "checkbox" : t.isContentEditable);
}
