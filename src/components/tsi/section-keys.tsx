"use client";

import { useQueryState } from "nuqs";
import { useEffect } from "react";
import { typingIn } from "@/components/library/keys";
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
 * J and K move between `[data-section]` blocks, E opens the focused section's `data-ev`
 * in the evidence panel, and each act's letter runs it. ⌘↵ belongs to the forms.
 */
export function SectionKeys({ acts = [] }: { acts?: SectionAct[] }) {
  const [, setEv] = useQueryState("ev");

  usePaletteActs(acts.map((a) => ({ id: `section.${a.key}`, label: a.label, shortcut: a.key.toUpperCase(), run: () => void runAct(a) })));

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("form")) return;
      const key = e.key.toLowerCase();
      const act = acts.find((a) => a.key === key);
      if (act) {
        if (runAct(act)) e.preventDefault();
        return;
      }
      const list = sections();
      if (!list.length) return;
      const at = list.findIndex((s) => s === document.activeElement || s.contains(document.activeElement));
      if (key === "j" || key === "k") {
        e.preventDefault();
        const next = at < 0 ? (key === "j" ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)));
        list[next].focus({ preventScroll: true });
        list[next].scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
      } else if (key === "e" && at >= 0) {
        const ev = list[at].dataset.ev;
        if (ev) {
          e.preventDefault();
          void setEv(ev);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [acts, setEv]);

  return null;
}
