"use client";

import { useQueryState } from "nuqs";
import { useKeys } from "@/components/shell/keymap";
import { usePaletteActs } from "@/components/shell/palette-context";
import { scrollBehavior } from "@/lib/shell/motion";

export interface SectionAct {
  /** One lowercase letter. */
  key: string;
  label: string;
  /** CSS selector. A form gets focus on its first field; anything else is clicked. */
  target: string;
}

function sections(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-section]")];
}

function runAct(act: SectionAct): boolean {
  const el = document.querySelector<HTMLElement>(act.target);
  if (!el) return false;
  if (el.tagName === "FORM") {
    el.closest("details")?.setAttribute("open", "");
    el.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    el.querySelector<HTMLElement>("input:not([type=hidden]),select,textarea,button")?.focus({ preventScroll: true });
  } else {
    (el.tagName === "BUTTON" ? el : (el.querySelector<HTMLElement>("button") ?? el)).click();
  }
  return true;
}

/**
 * J and K move between `[data-section]` blocks, ↵ on a focused section opens its `data-ev`
 * in the evidence panel, and each act's letter runs it. ⌘↵ belongs to the forms.
 */
export function SectionKeys({ acts = [] }: { acts?: SectionAct[] }) {
  const [, setEv] = useQueryState("ev");

  usePaletteActs(acts.map((a) => ({ id: `section.${a.key}`, label: a.label, shortcut: a.key.toUpperCase(), run: () => void runAct(a) })));

  const move = (step: 1 | -1) => {
    const list = sections();
    if (!list.length) return false;
    const at = list.findIndex((s) => s === document.activeElement || s.contains(document.activeElement));
    const next = at < 0 ? (step === 1 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + step));
    // A folded settings group takes focus on its <summary>, the control that opens it.
    const target = list[next] instanceof HTMLDetailsElement ? (list[next].querySelector<HTMLElement>(":scope > summary") ?? list[next]) : list[next];
    target.focus({ preventScroll: true });
    list[next].scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  };

  useKeys(
    [
      { keys: "j", moves: true, label: "Next section", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous section", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the section's source",
        run: (e) => {
          // D-100: E means edit everywhere; a focused section opens its evidence with Enter.
          const section = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-section]");
          if (!section || section !== e.target || !section.dataset.ev) return false;
          void setEv(section.dataset.ev);
        },
      },
      ...acts.map((a) => ({ keys: a.key, label: a.label, run: () => (runAct(a) ? undefined : false) })),
    ],
    { group: "This page" },
  );

  return null;
}
