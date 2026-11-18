"use client";

import { useQueryState } from "nuqs";
import { useKeys } from "@/components/shell/keymap";
import { usePaletteActs } from "@/components/shell/palette-context";
import { scrollBehavior } from "@/lib/shell/motion";

function sections(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-section]")];
}

function jumpToForm(): boolean {
  const form = document.getElementById("pursue-form");
  if (!form) return false;
  form.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  form.querySelector<HTMLElement>("input:not([type=hidden]),select,textarea,button")?.focus({ preventScroll: true });
  return true;
}

/**
 * decide.md Keyboard. J and K move between the numbered sections, D jumps to the pursue
 * form, ↵ on a focused section opens its evidence. 1 to 5 and ⌘↵ belong to the form itself.
 */
export function DecideKeys({ hasForm }: { hasForm: boolean }) {
  const [, setEv] = useQueryState("ev");

  usePaletteActs(hasForm ? [{ id: "decide.form", label: "Record the bid decision", shortcut: "D", run: () => void jumpToForm() }] : []);

  const move = (step: 1 | -1) => {
    const list = sections();
    if (!list.length) return false;
    const at = list.findIndex((s) => s === document.activeElement || s.contains(document.activeElement));
    const next = at < 0 ? (step === 1 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + step));
    // The full package is folded while an act waits; walking into it opens it.
    const fold = list[next].closest("details");
    if (fold && !fold.open) fold.open = true;
    list[next].focus({ preventScroll: true });
    list[next].scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  };

  useKeys(
    [
      { keys: "d", moves: true, label: "Go to the pursue decision", enabled: hasForm, run: () => (jumpToForm() ? undefined : false) },
      { keys: "j", moves: true, label: "Next section", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous section", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the section's source",
        run: (e) => {
          // D-100: E means edit everywhere; a focused section opens its evidence with Enter.
          const section = e.target as HTMLElement | null;
          if (!section?.matches?.("[data-section]") || !section.dataset.ev) return false;
          void setEv(section.dataset.ev);
        },
      },
    ],
    { group: "Triage" },
  );

  return null;
}
