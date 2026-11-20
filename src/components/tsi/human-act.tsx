"use client";

import { HIT_Y } from "@/components/ui/hit-area";
import { useRecorder } from "@/components/shell/signed-in";
import { Avatar } from "@/components/tsi/avatar";
import { Optional } from "@/components/tsi/form-field";
import { Textarea } from "@/components/ui/textarea";
import { useRouter } from "next/navigation";
import { createContext, useContext, useMemo, useTransition } from "react";
import { useRestore, useUndo } from "@/components/shell/undo";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { cn } from "@/lib/utils";

/** Every act server action returns this shape. */
export interface ActResult {
  ok: boolean;
  message: string;
  /** A review link the act made, shown once. */
  path?: string;
  expires_at?: string;
  /** D-142: who a link went to by email, when it did. */
  emailed_to?: string | null;
}

export const LEGEND = "mb-1.5 text-table";
export const FIELD_LABEL = "text-table";
/** Every native checkbox and radio: one accent (the text ink) and one focus ring. */
export const CHOICE_INPUT = "shrink-0 accent-foreground focus-visible:focus-ring";
/**
 * P-13: drawn, not native. A native unchecked radio is a filled gray disc in dark, so no option reads as
 * empty. An empty ring (the field edge on the card), a primary ring with a dot when chosen, in either theme (`.choice-ring`, globals.css).
 */
export const RADIO_RING = "choice-ring shrink-0 focus-visible:focus-ring";
export const RADIO = `size-3.5 ${RADIO_RING}`;
/** On a touch screen a choice row is a 44 px press (D-373): the row grows, and its box reaches the row's height. */
export const TOUCH_ROW = "pointer-coarse:h-11";
export const TOUCH_BOX = `${RADIO} ${HIT_Y}`;
export const CHECKBOX = `size-4 ${CHOICE_INPUT}`;
export const HELP = "text-meta text-pretty text-muted-foreground";

export function choiceClass(on: boolean): string {
  return `flex h-8 cursor-pointer items-center gap-2 rounded-sm border px-2 text-table ${on ? "border-activity bg-selection" : "border-border hover:bg-surface-hover"}`;
}

/**
 * Where to go once an act is recorded, when the form is hosted somewhere other than its
 * own page. Today wraps a stage's form in this so recording it moves to the next act at
 * once, with the record held for Undo (D-100); on the stage page nothing provides it and
 * the page refreshes in place once the record is written.
 */
interface After {
  href: string;
  /** The Today act: its row hides while the record is held. */
  actId: string;
  /** What the act is about, for the Undo toast: "SGI". */
  object?: string;
  /** What recording did, in the past tense: "Tier assigned". */
  what?: string;
}

/** "Tier assigned · SGI", the Undo toast's line. */
const told = (after: After, what?: string) => [what ?? after.what ?? "Recorded", after.object].filter(Boolean).join(" · ");
const AfterActContext = createContext<After | null>(null);

/** When an act inside AfterAct last recorded, so the next act can settle in. */
let recordedAt = 0;
export const recordedJustNow = (): boolean => Date.now() - recordedAt < 3_000;
/** Call just before moving on to the next act after a record. */
export const markRecorded = (): void => {
  recordedAt = Date.now();
};

export function AfterAct({ href, actId, object, what, children }: After & { children: React.ReactNode }) {
  const value = useMemo(() => ({ href, actId, object, what }), [href, actId, object, what]);
  return <AfterActContext.Provider value={value}>{children}</AfterActContext.Provider>;
}

export interface ActSubmitOptions<D> {
  /** What the form holds, taken when it records and given back after Undo. */
  snapshot?: () => D;
  restore?: (data: D) => void;
  /** False for an act whose result the person must see at once (a review link): it's written straight away. */
  hold?: boolean;
  /** D-558: the act's way back, offered as Undo on the toast once it is written (a stage page, or Today after its hold). */
  undo?: (rfp_id: string) => Promise<ActResult>;
}

/**
 * Runs an act's server action. On a stage page: written at once, a toast on success, the guard's
 * message inline on failure. Inside AfterAct (Today): held for Undo and the queue moves on at once.
 */
export function useActSubmit<D = undefined>(
  rfpId: string,
  submit: (rfp_id: string, formData: FormData) => Promise<ActResult>,
  onDone?: (result: ActResult) => void,
  options: ActSubmitOptions<D> = {},
) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const after = useContext(AfterActContext);
  const { hold } = useUndo();
  const held = !!after && options.hold !== false;
  const key = after ? `act:${after.actId}` : null;
  useRestore<D>(held ? key : null, (d) => options.restore?.(d));

  const run = (formData: FormData, setError: (m: string | null) => void) => {
    setError(null);
    if (held && after && key) {
      hold({
        key,
        message: told(after),
        back: `${window.location.pathname}${window.location.search}`,
        data: options.snapshot?.(),
        commit: () => submit(rfpId, formData),
        onCommitted: (r) => onDone?.(r as ActResult),
      });
      markRecorded();
      router.replace(after.href, { scroll: false });
      return;
    }
    start(async () => {
      const r = await submit(rfpId, formData);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const undo = options.undo;
      toast(
        r.message,
        undo
          ? {
              action: {
                label: "Undo",
                onClick: async () => {
                  const back = await undo(rfpId);
                  if (back.ok) toast(back.message);
                  else toast.error(back.message);
                  router.refresh();
                },
              },
            }
          : undefined,
      );
      onDone?.(r);
      if (after) {
        markRecorded();
        router.replace(after.href, { scroll: false });
      } else router.refresh();
    });
  };
  return { pending, run };
}

/**
 * For a Today form that records outside `useActSubmit`: holds the record for Undo, moves the
 * queue on at once, and gives the form back what it held after Undo (D-100). Outside Today
 * (no AfterAct) it writes at once and returns the result.
 */
export function useMoveOn<D = undefined>(restore?: (data: D) => void) {
  const after = useContext(AfterActContext);
  const { hold } = useUndo();
  const router = useRouter();
  const key = after ? `act:${after.actId}` : null;
  useRestore<D>(key, (d) => restore?.(d));
  return {
    /** Held: false on a page without AfterAct, where the caller writes and moves on itself. */
    held: !!after,
    record(commit: () => Promise<{ ok: boolean; message: string }>, options: { what?: string; data?: D; onCommitted?: () => void } = {}) {
      if (!after || !key) return false;
      hold({
        key,
        message: told(after, options.what),
        back: `${window.location.pathname}${window.location.search}`,
        data: options.data,
        commit,
        onCommitted: options.onCommitted,
      });
      markRecorded();
      router.replace(after.href, { scroll: false });
      return true;
    },
  };
}

/**
 * DESIGN.md always-human act: the reason field every decision form shares. "Why" (or the act's own
 * required label, "Why it's ready"), the optional marker when the act lets it be blank, the field,
 * then one help line. The caller keeps its own `name`, so the server action reads the same key.
 */
export function ReasonField({
  id,
  name,
  label = "Why",
  optional = false,
  value,
  onChange,
  placeholder,
  rows = 2,
  className,
  textareaClassName,
  help,
}: {
  id: string;
  /** The form key the server action reads, where the form posts FormData. */
  name?: string;
  label?: React.ReactNode;
  optional?: boolean;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  className?: string;
  textareaClassName?: string;
  /** A helper line only where the act needs one (closing an intake item needs a reason). The footer's "Records as" already says the words are kept with the person's name (D-362). */
  help?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className={FIELD_LABEL}>
        {label} {optional && <Optional />}
      </label>
      <Textarea
        id={id}
        name={name}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-describedby={help ? `${id}-help` : undefined}
        className={cn("min-h-14", textareaClassName)}
      />
      {help && (
        <p id={`${id}-help`} className={HELP}>
          {help}
        </p>
      )}
    </div>
  );
}

/**
 * DESIGN.md always-human act: who an act records as, said in one place, on the line
 * above its button, in every form that records a person's act: the verb, the person's avatar, their name.
 */
export function RecordsAs({ actorName, note, className, verb = "Records as" }: { actorName: string; note?: React.ReactNode; className?: string; verb?: string }) {
  const name = useRecorder(actorName);
  return (
    <p className={cn("text-table text-muted-foreground", className)}>
      {verb}{" "}
      <span className="inline-flex items-center gap-1.5 align-bottom text-foreground">
        <Avatar name={name} size="xs" decorative />
        {name}
      </span>
      {note}
    </p>
  );
}

/**
 * The one order of an act's footer, top to bottom and left-aligned: "Records as", then the
 * act's button with anything that sits beside it (a counter, Skip, Cancel) after it.
 */
export function ActStack({ records, className, children }: { records: React.ReactNode; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cn("flex flex-col items-start gap-2.5", className)}>
      {records}
      {children && <div className="flex flex-wrap items-center gap-x-2 gap-y-1">{children}</div>}
    </div>
  );
}

/** HumanActForm footer: the error, who it records as, then one act-named button with ⌘↵ that says what's missing when pressed early. */
export function ActFooter({
  act,
  actorName,
  pending,
  missing,
  error,
  note,
  verb,
  primary = true,
  variant,
  cancel,
  className,
  form,
  tip,
}: {
  act: React.ReactNode;
  /** A rule about the act, on the button as its tooltip and description. */
  tip?: string;
  /** The form's id, when the footer is pinned outside it (`InBenchFoot`). */
  form?: string;
  /** The button's look when it is not the page's ink act (a blocked act stays pressable but outlined). */
  variant?: React.ComponentProps<typeof SubmitButton>["variant"];
  /** On the footer's stack: a sheet's pinned band ("border-t px-5 py-3.5"). */
  className?: string;
  /** A Cancel (or Close) that sits on the button's row, so it isn't a line of its own. */
  cancel?: React.ReactNode;
  /** Rule 11: false when another form on the screen is the one ⌘↵ presses; its button then shows no key. */
  primary?: boolean;
  actorName: string;
  /** "Records as" unless the act is a proposal ("Proposed as"). */
  verb?: string;
  pending: boolean;
  missing: string | null;
  error: string | null;
  note?: React.ReactNode;
}) {
  return (
    <>
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      <ActStack records={<RecordsAs actorName={actorName} note={note} verb={verb} />} className={className}>
        <SubmitButton missing={missing} pending={pending} primary={primary} variant={variant} form={form} tip={tip}>
          {act}
        </SubmitButton>
        {cancel}
      </ActStack>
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
