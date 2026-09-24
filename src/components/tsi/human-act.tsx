"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useContext, useTransition } from "react";
import { toast } from "sonner";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";

/** Every act server action returns this shape. */
export interface ActResult {
  ok: boolean;
  message: string;
  /** A review link the act made, shown once (audit E-01). */
  path?: string;
  expires_at?: string;
}

export const LEGEND = "mb-1.5 text-[13px] font-medium";
export const FIELD_LABEL = "text-[13px] font-medium";
export const RADIO = "size-3.5 shrink-0 accent-[var(--activity)]";
export const HELP = "text-xs text-pretty text-muted-foreground";

/** A radio as a bordered row, the gate sheet's pattern. */
export function choiceClass(on: boolean): string {
  return `flex h-8 cursor-pointer items-center gap-2 rounded-sm border px-2 text-[13px] ${on ? "border-activity bg-selection" : "border-border hover:bg-surface-hover"}`;
}

/**
 * Where to go once an act is recorded, when the form is hosted somewhere other than its
 * own page. Today wraps a stage's form in this so recording it moves to the next act;
 * on the stage page nothing provides it and the page refreshes in place.
 */
const AfterActContext = createContext<string | null>(null);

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
      if (after) router.replace(after, { scroll: false });
      else router.refresh();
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
        <p role="alert" className="text-[13px] text-pretty text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" data-primary-act disabled={!!missing || pending} aria-busy={pending}>
          {pending && <LoaderCircle aria-hidden className="animate-spin" />}
          {act}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
        <span className="text-xs text-muted-foreground">
          Records as <b className="font-medium text-foreground">{actorName}</b>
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
