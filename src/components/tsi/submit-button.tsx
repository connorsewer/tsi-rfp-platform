"use client";

import { useEffect, useRef, useState } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";

/**
 * D-100, DESIGN rule 9 (D-198). A form's act button is never disabled for missing input,
 * and at rest it stands alone. Pressed early (a click or ⌘↵), the form isn't sent: one line beside it
 * says what's missing as an alert, and focus moves to the field that needs filling. Rule 11: only the
 * screen's primary act prints ⌘↵.
 */
export function SubmitButton({
  missing,
  pending,
  children,
  keys = "⌘↵",
  primary = true,
  variant,
  className,
  hintClassName,
  hint = true,
  hintBefore = false,
  form,
  tip,
}: {
  missing: string | null;
  pending?: boolean;
  children: React.ReactNode;
  /** The shortcut printed on the button when it is the primary act, or null for none. */
  keys?: string | null;
  /** Marks the page's one primary act, the one ⌘↵ presses from outside the form. */
  primary?: boolean;
  variant?: React.ComponentProps<typeof Button>["variant"];
  className?: string;
  hintClassName?: string;
  /** False when the form prints `missing` itself. */
  hint?: boolean;
  /** In a right-aligned act bar the line reads before the button. */
  hintBefore?: boolean;
  /** The form's id, when the button sits in a pinned footer outside it. */
  form?: string;
  /** A rule about the act, as the button's tooltip and its description (keyboard and screen reader get it too). */
  tip?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  // Pressed early: the line turns into an alert until nothing is missing.
  const [pressed, setPressed] = useState(false);
  const tried = pressed && !!missing;
  const missingRef = useRef(missing);
  useEffect(() => {
    missingRef.current = missing;
  }, [missing]);

  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    // A native listener on the form runs before React's delegated onSubmit, so the form's own handler never sees an early press.
    const onSubmit = (e: SubmitEvent) => {
      if (!missingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      setPressed(true);
      focusMissing(form);
    };
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, []);

  const line = hint && tried && (
    <FormError inline className={cn("text-meta", hintClassName)}>
      {missing}
    </FormError>
  );
  return (
    <>
      {hintBefore && line}
      <Tip describes text={tip}>
        <Button ref={ref} type="submit" form={form} variant={variant} data-primary-act={primary || undefined} pending={pending} className={className}>
          {children}
          {keys && primary && <KbdHint onDark={!variant || variant === "default"}>{keys}</KbdHint>}
        </Button>
      </Tip>
      {!hintBefore && line}
    </>
  );
}

/**
 * Focus rule 6 (docs/ui/interaction.md): the first thing the form still needs. A radio group
 * with nothing picked, then an empty required or visible text field, then a select or date picker with no value.
 * `form` may be any region that acts as one (a dialog whose act isn't a form submit).
 */
export function focusMissing(form: HTMLElement): boolean {
  const visible = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest("[hidden]");
  const invalid = form.querySelector<HTMLElement>("[aria-invalid=true]");
  if (invalid && visible(invalid)) return focus(invalid);
  const groups = [...form.querySelectorAll<HTMLElement>("fieldset, [role=radiogroup]")].filter(visible);
  for (const g of groups) {
    const radios = [...g.querySelectorAll<HTMLElement>("input[type=radio], [role=radio]")].filter(visible);
    if (radios.length && !radios.some((r) => (r as HTMLInputElement).checked || r.getAttribute("aria-checked") === "true")) return focus(radios[0]);
  }
  const fields = [...form.querySelectorAll<HTMLElement>("textarea, input:not([type=hidden]):not([type=radio]):not([type=checkbox]), [contenteditable=true], [role=combobox], [data-date]")].filter(visible);
  const empty = fields.find((f) => {
    if (f.isContentEditable) return !f.textContent?.trim();
    if (f.getAttribute("role") === "combobox") return !!f.querySelector("[data-placeholder]");
    if (f.dataset.date !== undefined) return !f.dataset.date;
    return !(f as HTMLInputElement).value.trim();
  });
  return empty ? focus(empty) : false;
}

function focus(el: HTMLElement): boolean {
  el.focus();
  el.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Puts a snapshot back into a form whose fields React doesn't control (they carry defaultValue),
 * after Undo. Text fields get their value; checkboxes and radios are checked when the snapshot has them.
 */
export function fillForm(form: HTMLFormElement | null, entries: Array<[string, string]>) {
  if (!form) return;
  for (const el of Array.from(form.elements) as HTMLInputElement[]) {
    if (!el.name || el.type === "hidden" || el.type === "submit") continue;
    const values = entries.filter(([k]) => k === el.name).map(([, v]) => v);
    if (el.type === "checkbox" || el.type === "radio") el.checked = values.includes(el.value || "on");
    else if ("value" in el) el.value = values[0] ?? "";
  }
}

/** The fields of a form as pairs, for `fillForm`. Files are left out. */
export function formEntries(data: FormData): Array<[string, string]> {
  return [...data.entries()].filter((e): e is [string, string] => typeof e[1] === "string");
}
